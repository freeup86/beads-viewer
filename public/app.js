const $ = (sel) => document.querySelector(sel);

let snapshot = null;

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

function section(title, issues) {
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
  const byPriority = [...issues].sort(
    (a, b) => (a.priority ?? 9) - (b.priority ?? 9) ||
      new Date(a.updated_at || 0) - new Date(b.updated_at || 0)
  );
  for (const i of byPriority) s.append(card(i));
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
    ${sectionText('Dependencies', deps)}
    ${sectionText('Created', issue.created_at)}
    ${sectionText('Updated', issue.updated_at)}`;
  d.hidden = false;
  $('#close').addEventListener('click', () => { d.hidden = true; });
}

function render() {
  const { meta, issues } = snapshot;
  document.title = `beads · ${meta.prefix || 'unknown'}`;
  $('#project').textContent = `${meta.prefix || '(no prefix)'} · ${meta.path || ''}`;
  $('#counts').textContent = `${meta.count} issues · ${meta.readyCount} ready`;

  if (meta.skipped) {
    $('#banner').hidden = false;
    $('#banner').textContent =
      `${meta.skipped} record(s) could not be parsed and were skipped (lines: ${
        (meta.skippedLines || []).join(', ')})`;
  }

  // Bands are mutually exclusive and evaluated in this order, so a deferred
  // issue that also has blockers appears once, under Deferred.
  const open = issues.filter((i) => i.status !== 'closed');
  const ready = open.filter((i) => i.ready);
  const deferred = open.filter((i) => !i.ready && i.defer_until);
  const blocked = open.filter((i) => !i.ready && !i.defer_until && i.blockedBy?.length);
  const placed = new Set([...ready, ...deferred, ...blocked]);
  const other = open.filter((i) => !placed.has(i));

  const main = $('#content');
  main.innerHTML = '';
  main.append(section('Ready', ready));
  main.append(section('Blocked', blocked));
  main.append(section('Deferred', deferred));
  main.append(section('Other open', other));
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

$('#refresh').addEventListener('click', () => load(true));
load();
