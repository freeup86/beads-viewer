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
