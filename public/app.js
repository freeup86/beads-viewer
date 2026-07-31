import { searchIssues, facets } from '/lib/search.js';
import { buildGraph, components, seedPositions, step, EDGE_TYPES } from '/lib/graph.js';

const $ = (sel) => document.querySelector(sel);

let snapshot = null;
let view = 'triage';
const filters = {};
let query = '';
let graphTypes = [...EDGE_TYPES];
let graphComponent = 0;
let graphTimer = null;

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
  // Bands are mutually exclusive and evaluated in this order, so a deferred
  // issue that also has blockers appears once, under Deferred.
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
const FACET_ORDER = ['status', 'issue_type', 'priority', 'owner', 'labels'];

function toggleFacet(facet, value) {
  const list = filters[facet] || (filters[facet] = []);
  const at = list.indexOf(value);
  if (at === -1) list.push(value);
  else list.splice(at, 1);
  if (!list.length) delete filters[facet];
  renderResults();
  renderChips();
}

let chipsEl = null;
let resultsEl = null;

function renderChips() {
  const f = facets(snapshot.issues);
  chipsEl.innerHTML = '';
  for (const facet of FACET_ORDER) {
    const limit = facet === 'owner' || facet === 'labels' ? 8 : 12;
    for (const { value, count } of f[facet].slice(0, limit)) {
      const b = document.createElement('button');
      b.className = 'facet' + ((filters[facet] || []).includes(value) ? ' on' : '');
      // Owners are often full email addresses; the chip row is unreadable at
      // full width, so show a short form and keep the real value in the title.
      const shown = String(value).length > 22 ? `${String(value).slice(0, 20)}…` : String(value);
      b.title = `${FACET_LABELS[facet]}: ${value}`;
      b.innerHTML = `${FACET_LABELS[facet]}: ${escapeHtml(shown)}<span class="n">${count}</span>`;
      b.addEventListener('click', () => toggleFacet(facet, value));
      chipsEl.append(b);
    }
  }
}

function renderResults() {
  const results = searchIssues(snapshot.issues, query, filters);
  resultsEl.innerHTML = '';

  const head = document.createElement('h2');
  head.textContent = `${results.length} of ${snapshot.issues.length} records`;
  resultsEl.append(head);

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
  resultsEl.append(table);

  if (results.length > 300) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = `Showing the first 300 of ${results.length}. Narrow the search to see the rest.`;
    resultsEl.append(note);
  }
}

function renderSearch(main) {
  const bar = document.createElement('div');
  bar.id = 'searchbar';
  bar.innerHTML = `<input id="q" type="search" placeholder="Search titles, descriptions, design, notes and comments…" />
    <button id="clear">Clear</button>`;
  main.append(bar);

  chipsEl = document.createElement('div');
  chipsEl.className = 'facets';
  main.append(chipsEl);

  resultsEl = document.createElement('div');
  main.append(resultsEl);

  renderChips();
  renderResults();

  // Only the results and chips re-render as you type, so the input keeps focus
  // and its cursor position without any restore dance.
  const input = $('#q');
  input.value = query;
  input.addEventListener('input', (e) => {
    query = e.target.value;
    renderResults();
  });
  $('#clear').addEventListener('click', () => {
    query = '';
    for (const k of Object.keys(filters)) delete filters[k];
    input.value = '';
    renderChips();
    renderResults();
    input.focus();
  });
  input.focus();
}

const EDGE_COLOR = {
  blocks: '#f2545b',
  'parent-child': '#4a9df2',
  'discovered-from': '#f2994a',
  'relates-to': '#8b939f',
};
const STATUS_COLOR = {
  open: '#4a9df2', in_progress: '#eab308', blocked: '#f2545b',
  deferred: '#8b939f', closed: '#4caf7d',
};

function stopGraph() {
  if (graphTimer) { clearInterval(graphTimer); graphTimer = null; }
}

function renderGraph(main) {
  const g = buildGraph(snapshot.issues, snapshot.edges, { types: graphTypes });
  const comps = components(g.nodes, g.links);

  const controls = document.createElement('div');
  controls.className = 'gcontrols';
  const typeButtons = EDGE_TYPES.map((t) =>
    `<button class="facet${graphTypes.includes(t) ? ' on' : ''}" data-type="${t}">${t}</button>`
  ).join('');
  const options = comps.map((c, i) =>
    `<option value="${i}"${i === graphComponent ? ' selected' : ''}>Component ${i + 1} — ${c.nodes.length} nodes</option>`
  ).join('');
  controls.innerHTML = `${typeButtons}
    <select id="comp">${options || '<option>none</option>'}</select>
    <span class="muted">${g.nodes.length} connected of ${snapshot.issues.length}, ${comps.length} components</span>`;
  main.append(controls);

  for (const b of controls.querySelectorAll('button[data-type]')) {
    b.addEventListener('click', () => {
      const t = b.dataset.type;
      const at = graphTypes.indexOf(t);
      if (at === -1) graphTypes.push(t); else graphTypes.splice(at, 1);
      graphComponent = 0;
      render();
    });
  }
  controls.querySelector('#comp')?.addEventListener('change', (e) => {
    graphComponent = Number(e.target.value);
    render();
  });

  if (!comps.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No dependencies of the selected types.';
    main.append(p);
    return;
  }

  const comp = comps[Math.min(graphComponent, comps.length - 1)];
  const nodes = comp.nodes.map((n) => ({ ...n }));
  const links = comp.links;
  seedPositions(nodes, 40 + nodes.length * 9);

  const wrap = document.createElement('div');
  wrap.id = 'graphwrap';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wrap.append(svg);
  main.append(wrap);

  const legend = document.createElement('div');
  legend.className = 'legend';
  legend.innerHTML = EDGE_TYPES.map((t) =>
    `<span><i style="display:inline-block;width:18px;height:2px;background:${EDGE_COLOR[t]};margin-right:5px;vertical-align:middle"></i>${t}</span>`
  ).join('');
  main.append(legend);

  const draw = () => {
    const pad = 30;
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const minX = Math.min(...xs) - pad;
    const maxX = Math.max(...xs) + pad;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;
    svg.setAttribute('viewBox', `${minX} ${minY} ${Math.max(maxX - minX, 1)} ${Math.max(maxY - minY, 1)}`);

    const at = new Map(nodes.map((n) => [n.id, n]));
    const parts = [];
    for (const l of links) {
      const a = at.get(l.source);
      const b = at.get(l.target);
      if (!a || !b) continue;
      parts.push(`<line class="glink" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${EDGE_COLOR[l.type] || '#888'}" stroke-width="1.4" />`);
    }
    for (const n of nodes) {
      const r = 4 + Math.min(n.degree, 8) * 1.2;
      const color = STATUS_COLOR[n.issue?.status] || '#8b939f';
      parts.push(`<g class="gnode" data-id="${n.id}">
        <circle cx="${n.x}" cy="${n.y}" r="${r}" fill="${color}" fill-opacity="0.85" />
        <text class="glabel" x="${n.x + r + 3}" y="${n.y + 3}">${n.id}</text>
      </g>`);
    }
    svg.innerHTML = parts.join('');
    for (const el of svg.querySelectorAll('.gnode')) {
      el.addEventListener('click', () => {
        const issue = snapshot.issues.find((i) => i.id === el.dataset.id);
        if (issue) showDetail(issue);
      });
    }
  };

  stopGraph();
  let ticks = 0;
  graphTimer = setInterval(() => {
    for (let i = 0; i < 3; i += 1) step(nodes, links, { alpha: ticks < 60 ? 0.35 : 0.12 });
    ticks += 1;
    draw();
    if (ticks > 220) stopGraph();
  }, 16);
  draw();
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
  stopGraph();
  main.innerHTML = '';
  chipsEl = null;
  resultsEl = null;
  if (view === 'search') renderSearch(main);
  else if (view === 'graph') renderGraph(main);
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
