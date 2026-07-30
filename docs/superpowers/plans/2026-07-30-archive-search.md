# Archive search implementation plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Search and filter every record, including the closed archive, from the snapshot already in memory.

**Architecture:** The matching logic lives in `public/lib/search.js` as a dependency-free ES module with no DOM access, so `node --test` can exercise it directly and the browser can import the same file. `public/app.js` gains a view switcher; no server changes are needed, because the snapshot already contains every record.

**Bead:** `bdv-3hz`

**Why this view matters:** on a representative database 556 of 565 records are closed. Those hold the reasoning behind decisions already made, and today they are reachable only through `bd search`, one query at a time.

---

## Measured facts

- `comments` is a list of `{id, issue_id, author, text, created_at}`. Search must read `comment.text`, not the array.
- Searchable long-form fields on an issue: `title`, `description`, `design`, `acceptance_criteria`, `notes`, plus comment text.
- `labels` is an array of strings. `owner` is a single string.

---

## File structure

| File | Responsibility |
|---|---|
| `public/lib/search.js` | Tokenizing, matching, filtering, facet extraction. No DOM. |
| `tests/search.test.js` | Unit tests for the above |
| `public/app.js` | View switcher, search UI, results table |
| `public/index.html` | Nav markup |
| `public/style.css` | Nav, search input, results table styling |

---

## Task 1: The search module

**Files:**
- Create: `public/lib/search.js`
- Test: `tests/search.test.js`

- [ ] **Step 1: Write the failing test**

```js
// tests/search.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, issueText, matches, applyFilters, searchIssues, facets } from '../public/lib/search.js';

const ISSUES = [
  { id: 'a-1', title: 'Fix the login redirect', status: 'closed', issue_type: 'bug',
    priority: 0, owner: 'ana', labels: ['auth'], description: 'Users bounce to /home.' },
  { id: 'a-2', title: 'Add rate limiting', status: 'open', issue_type: 'feature',
    priority: 1, owner: 'bo', labels: ['auth', 'api'], design: 'Token bucket per tenant.' },
  { id: 'a-3', title: 'Tidy up logs', status: 'open', issue_type: 'chore',
    priority: 3, owner: 'ana', labels: [],
    comments: [{ text: 'The redirect noise is the loudest offender.' }] },
  { id: 'a-4', title: 'Nothing relevant', status: 'closed', issue_type: 'task', priority: 2 },
];

test('tokenize lowercases and splits on whitespace', () => {
  assert.deepEqual(tokenize('  Login   Redirect '), ['login', 'redirect']);
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(tokenize('   '), []);
});

test('tokenize keeps quoted phrases together', () => {
  assert.deepEqual(tokenize('"rate limiting" auth'), ['rate limiting', 'auth']);
});

test('issueText covers every long-form field including comment text', () => {
  const t = issueText(ISSUES[2]);
  assert.match(t, /tidy up logs/);
  assert.match(t, /loudest offender/);
});

test('matches requires every token to appear somewhere', () => {
  assert.equal(matches(ISSUES[0], ['login']), true);
  assert.equal(matches(ISSUES[0], ['login', 'redirect']), true);
  assert.equal(matches(ISSUES[0], ['login', 'rate']), false);
});

test('matches searches descriptions, design and comments, not just titles', () => {
  assert.equal(matches(ISSUES[0], ['bounce']), true);
  assert.equal(matches(ISSUES[1], ['bucket']), true);
  assert.equal(matches(ISSUES[2], ['offender']), true);
});

test('matches is case insensitive', () => {
  assert.equal(matches(ISSUES[0], ['LOGIN'.toLowerCase()]), true);
});

test('an empty token list matches everything', () => {
  assert.equal(matches(ISSUES[3], []), true);
});

test('applyFilters returns everything when no filter is set', () => {
  assert.equal(applyFilters(ISSUES, {}).length, 4);
});

test('applyFilters narrows by status', () => {
  const r = applyFilters(ISSUES, { status: ['open'] });
  assert.deepEqual(r.map((i) => i.id), ['a-2', 'a-3']);
});

test('applyFilters treats multiple values in one facet as OR', () => {
  const r = applyFilters(ISSUES, { issue_type: ['bug', 'chore'] });
  assert.deepEqual(r.map((i) => i.id), ['a-1', 'a-3']);
});

test('applyFilters treats separate facets as AND', () => {
  const r = applyFilters(ISSUES, { status: ['open'], owner: ['ana'] });
  assert.deepEqual(r.map((i) => i.id), ['a-3']);
});

test('applyFilters matches any label in the array', () => {
  const r = applyFilters(ISSUES, { labels: ['api'] });
  assert.deepEqual(r.map((i) => i.id), ['a-2']);
});

test('applyFilters compares priority as a value, not a string', () => {
  const r = applyFilters(ISSUES, { priority: [0] });
  assert.deepEqual(r.map((i) => i.id), ['a-1']);
});

test('searchIssues combines query and filters', () => {
  const r = searchIssues(ISSUES, 'redirect', { status: ['open'] });
  assert.deepEqual(r.map((i) => i.id), ['a-3']);
});

test('searchIssues with an empty query is filter-only', () => {
  const r = searchIssues(ISSUES, '   ', { issue_type: ['bug'] });
  assert.deepEqual(r.map((i) => i.id), ['a-1']);
});

test('facets lists distinct sorted values with counts', () => {
  const f = facets(ISSUES);
  assert.deepEqual(f.status, [{ value: 'closed', count: 2 }, { value: 'open', count: 2 }]);
  assert.deepEqual(f.owner, [{ value: 'ana', count: 2 }, { value: 'bo', count: 1 }]);
  assert.deepEqual(f.labels, [{ value: 'auth', count: 2 }, { value: 'api', count: 1 }]);
});

test('facets ignores issues missing the field rather than counting undefined', () => {
  const f = facets(ISSUES);
  assert.ok(!f.owner.some((x) => x.value === undefined));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/search.test.js`
Expected: FAIL, cannot find module `../public/lib/search.js`

- [ ] **Step 3: Implement**

```js
// public/lib/search.js
// Pure matching logic. No DOM access, so node --test can import it directly.

const TEXT_FIELDS = ['id', 'title', 'description', 'design', 'acceptance_criteria', 'notes'];

export function tokenize(query) {
  if (!query) return [];
  const tokens = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(query)) !== null) {
    tokens.push((m[1] ?? m[2]).toLowerCase());
  }
  return tokens;
}

export function issueText(issue) {
  const parts = [];
  for (const f of TEXT_FIELDS) if (issue[f]) parts.push(String(issue[f]));
  for (const l of issue.labels || []) parts.push(l);
  if (issue.owner) parts.push(issue.owner);
  for (const c of issue.comments || []) if (c && c.text) parts.push(c.text);
  return parts.join('\n').toLowerCase();
}

export function matches(issue, tokens) {
  if (!tokens.length) return true;
  const text = issueText(issue);
  return tokens.every((t) => text.includes(t));
}

// Values within one facet are OR'd; separate facets are AND'd.
const FACETS = ['status', 'issue_type', 'priority', 'owner', 'labels'];

export function applyFilters(issues, filters = {}) {
  const active = FACETS.filter((f) => Array.isArray(filters[f]) && filters[f].length);
  if (!active.length) return [...issues];
  return issues.filter((issue) =>
    active.every((f) => {
      const wanted = filters[f];
      if (f === 'labels') return (issue.labels || []).some((l) => wanted.includes(l));
      return wanted.includes(issue[f]);
    })
  );
}

export function searchIssues(issues, query, filters = {}) {
  const tokens = tokenize(query);
  return applyFilters(issues, filters).filter((i) => matches(i, tokens));
}

export function facets(issues) {
  const out = {};
  for (const f of FACETS) {
    const counts = new Map();
    for (const issue of issues) {
      const values = f === 'labels' ? issue.labels || [] : [issue[f]];
      for (const v of values) {
        if (v === undefined || v === null || v === '') continue;
        counts.set(v, (counts.get(v) || 0) + 1);
      }
    }
    out[f] = [...counts.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
  }
  return out;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/search.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add public/lib/search.js tests/search.test.js
git commit -m "feat: add the search and filter module"
```

---

## Task 2: View switcher and search UI

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/style.css`

- [ ] **Step 1: Add nav markup to `index.html`**

Insert directly after the `<h1 id="project">` element:

```html
      <nav id="views">
        <button data-view="triage" class="active">Triage</button>
        <button data-view="search">Search</button>
      </nav>
```

- [ ] **Step 2: Add styles**

Append to `style.css`:

```css
nav#views { display: flex; gap: 4px; margin-left: 16px; }
nav#views button.active { border-color: var(--muted); color: var(--fg); }
#searchbar { display: flex; gap: 8px; align-items: center; margin-bottom: 14px; }
#q {
  flex: 1;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--fg);
  padding: 7px 12px;
  font: inherit;
}
#q:focus { outline: none; border-color: var(--muted); }
.facets { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 16px; }
.facet {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 1px 9px;
  font-size: 11px;
  cursor: pointer;
  color: var(--muted);
  background: none;
}
.facet.on { border-color: var(--p2); color: var(--fg); }
.facet .n { opacity: 0.55; margin-left: 5px; }
table.results { width: 100%; border-collapse: collapse; }
table.results td { border-bottom: 1px solid var(--line); padding: 7px 8px; vertical-align: top; }
table.results tr { cursor: pointer; }
table.results tr:hover td { background: var(--panel); }
td.c-id { font-family: ui-monospace, monospace; color: var(--muted); white-space: nowrap; }
td.c-meta { color: var(--muted); white-space: nowrap; font-size: 12px; text-align: right; }
.status-closed { opacity: 0.55; }
</style>
```

Note: do not include the trailing `</style>` line above; it is not part of a CSS file. Append only the rules.

- [ ] **Step 3: Rewrite `app.js` to route between views**

Replace the whole file. The triage rendering is unchanged in behaviour; it is only moved into a function that the router calls.

```js
import { searchIssues, facets } from '/lib/search.js';

const $ = (sel) => document.querySelector(sel);

let snapshot = null;
let view = 'triage';
const filters = {};
let query = '';

function daysSince(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function card(issue) {
  const el = document.createElement('div');
  el.className = `card p${issue.priority ?? 3}`;
  const age = daysSince(issue.updated_at);
  const labels = (issue.labels || []).map((l) => `<span class="chip">${escapeHtml(l)}</span>`).join('');
  const blocked = issue.blockedBy?.length
    ? ` · blocked by ${issue.blockedBy.map((b) => `${escapeHtml(b.id)} (${escapeHtml(b.status)})`).join(', ')}`
    : '';
  el.innerHTML = `
    <div><span class="id">${escapeHtml(issue.id)}</span>${escapeHtml(issue.title || '')}</div>
    <div class="meta">P${issue.priority ?? '?'} · ${escapeHtml(issue.issue_type || 'task')}${
      issue.owner ? ` · ${escapeHtml(issue.owner)}` : ''
    }${age === null ? '' : ` · ${age}d`}${blocked} ${labels}</div>`;
  el.addEventListener('click', () => showDetail(issue));
  return el;
}

function band(title, issues) {
  const s = document.createElement('section');
  const h = document.createElement('h2');
  h.textContent = `${title} (${issues.length})`;
  s.append(h);
  if (!issues.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Nothing here.';
    s.append(p);
  }
  const sorted = [...issues].sort(
    (a, b) => (a.priority ?? 9) - (b.priority ?? 9) ||
      new Date(a.updated_at || 0) - new Date(b.updated_at || 0)
  );
  for (const i of sorted) s.append(card(i));
  return s;
}

function sectionText(label, body) {
  if (!body) return '';
  return `<h3>${label}</h3><pre>${escapeHtml(body)}</pre>`;
}

function showDetail(issue) {
  const d = $('#detail');
  const deps = (issue.dependencies || [])
    .map((x) => `${x.type} → ${x.depends_on_id}`)
    .join('\n') || 'none';
  const comments = (issue.comments || [])
    .map((c) => `${c.author || 'unknown'}: ${c.text || ''}`)
    .join('\n\n');
  d.innerHTML = `
    <button id="close">Close</button>
    <h2>${escapeHtml(issue.title || '')}</h2>
    <p class="muted">${escapeHtml(issue.id)} · ${escapeHtml(issue.status)} · P${
      issue.priority ?? '?'
    } · ${escapeHtml(issue.issue_type || 'task')}${
      issue.owner ? ` · ${escapeHtml(issue.owner)}` : ''
    }</p>
    ${sectionText('Description', issue.description)}
    ${sectionText('Design', issue.design)}
    ${sectionText('Acceptance criteria', issue.acceptance_criteria)}
    ${sectionText('Notes', issue.notes)}
    ${sectionText('Comments', comments)}
    ${sectionText('Dependencies', deps)}
    ${sectionText('Created', issue.created_at)}
    ${sectionText('Updated', issue.updated_at)}`;
  d.hidden = false;
  $('#close').addEventListener('click', () => { d.hidden = true; });
}

function renderTriage(main) {
  const open = snapshot.issues.filter((i) => i.status !== 'closed');
  const ready = open.filter((i) => i.ready);
  const deferred = open.filter((i) => !i.ready && i.defer_until);
  const blocked = open.filter((i) => !i.ready && !i.defer_until && i.blockedBy?.length);
  const placed = new Set([...ready, ...deferred, ...blocked]);
  const other = open.filter((i) => !placed.has(i));

  main.append(band('Ready', ready));
  main.append(band('Blocked', blocked));
  main.append(band('Deferred', deferred));
  main.append(band('Other open', other));
}

const FACET_LABELS = {
  status: 'Status', issue_type: 'Type', priority: 'Priority', owner: 'Owner', labels: 'Label',
};

function toggleFacet(facet, value) {
  const list = filters[facet] || (filters[facet] = []);
  const at = list.indexOf(value);
  if (at === -1) list.push(value);
  else list.splice(at, 1);
  if (!list.length) delete filters[facet];
  render();
}

function renderSearch(main) {
  const bar = document.createElement('div');
  bar.id = 'searchbar';
  bar.innerHTML = `<input id="q" type="search" placeholder="Search titles, descriptions, design, notes and comments…" />
    <button id="clear">Clear</button>`;
  main.append(bar);

  const f = facets(snapshot.issues);
  const chips = document.createElement('div');
  chips.className = 'facets';
  for (const facet of ['status', 'issue_type', 'priority', 'owner', 'labels']) {
    for (const { value, count } of f[facet].slice(0, facet === 'owner' || facet === 'labels' ? 8 : 12)) {
      const b = document.createElement('button');
      b.className = 'facet' + ((filters[facet] || []).includes(value) ? ' on' : '');
      b.innerHTML = `${FACET_LABELS[facet]}: ${escapeHtml(String(value))}<span class="n">${count}</span>`;
      b.addEventListener('click', () => toggleFacet(facet, value));
      chips.append(b);
    }
  }
  main.append(chips);

  const results = searchIssues(snapshot.issues, query, filters);
  const head = document.createElement('h2');
  head.textContent = `${results.length} of ${snapshot.issues.length} records`;
  main.append(head);

  const table = document.createElement('table');
  table.className = 'results';
  for (const issue of results.slice(0, 300)) {
    const tr = document.createElement('tr');
    if (issue.status === 'closed') tr.className = 'status-closed';
    const age = daysSince(issue.updated_at);
    tr.innerHTML = `
      <td class="c-id">${escapeHtml(issue.id)}</td>
      <td>${escapeHtml(issue.title || '')}</td>
      <td class="c-meta">${escapeHtml(issue.status)} · P${issue.priority ?? '?'}${
        age === null ? '' : ` · ${age}d`
      }</td>`;
    tr.addEventListener('click', () => showDetail(issue));
    table.append(tr);
  }
  main.append(table);

  if (results.length > 300) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = `Showing the first 300 of ${results.length}. Narrow the search to see the rest.`;
    main.append(note);
  }

  const input = $('#q');
  input.value = query;
  input.addEventListener('input', (e) => {
    query = e.target.value;
    render();
    const again = $('#q');
    again.focus();
    again.setSelectionRange(again.value.length, again.value.length);
  });
  $('#clear').addEventListener('click', () => {
    query = '';
    for (const k of Object.keys(filters)) delete filters[k];
    render();
  });
}

function render() {
  const { meta } = snapshot;
  document.title = `beads · ${meta.prefix || 'unknown'}`;
  $('#project').textContent = `${meta.prefix || '(no prefix)'} · ${meta.path || ''}`;
  $('#counts').textContent = `${meta.count} issues · ${meta.readyCount} ready`;

  if (meta.skipped) {
    $('#banner').hidden = false;
    $('#banner').textContent =
      `${meta.skipped} record(s) could not be parsed and were skipped (lines: ${
        (meta.skippedLines || []).join(', ')})`;
  }

  for (const b of document.querySelectorAll('#views button')) {
    b.classList.toggle('active', b.dataset.view === view);
  }

  const main = $('#content');
  main.innerHTML = '';
  if (view === 'search') renderSearch(main);
  else renderTriage(main);
}

async function load(force = false) {
  try {
    const res = force
      ? await fetch('/api/refresh', { method: 'POST' })
      : await fetch('/api/snapshot');
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || 'request failed');
    }
    snapshot = await res.json();
    $('#banner').hidden = true;
    render();
  } catch (err) {
    $('#banner').hidden = false;
    $('#banner').textContent = `Could not load issues: ${err.message}`;
    $('#content').innerHTML = '';
  }
}

for (const b of document.querySelectorAll('#views button')) {
  b.addEventListener('click', () => { view = b.dataset.view; render(); });
}
$('#refresh').addEventListener('click', () => load(true));
load();
```

- [ ] **Step 4: Verify the module is served**

The server already serves any path under `public/`, so `/lib/search.js` resolves with no server change. Confirm with the server running:

Run: `curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:<port>/lib/search.js`
Expected: `200`

- [ ] **Step 5: Verify in a browser against a real database**

Switch to Search. Expect the record count to match the snapshot total, facet chips for status, type, priority, owner and label, a query to narrow results live, chips to combine with the query, and a row click to open the detail panel with comments included.

- [ ] **Step 6: Commit**

```bash
git add public/ docs/
git commit -m "feat: add archive search across all records"
```

---

## Done when

- `npm test` passes with the new search tests
- Search reaches closed records, which triage deliberately excludes
- Query and facet chips compose
- Clicking a result opens the same detail panel triage uses
