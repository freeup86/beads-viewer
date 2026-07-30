export function parseJsonl(text) {
  const issues = [];
  const skipped = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      issues.push(JSON.parse(line));
    } catch {
      skipped.push(i + 1);
    }
  }
  return { issues, skipped };
}

export function flattenEdges(issues) {
  const edges = [];
  for (const issue of issues) {
    for (const dep of issue.dependencies || []) {
      edges.push({
        from: dep.issue_id || issue.id,
        to: dep.depends_on_id,
        type: dep.type,
      });
    }
  }
  return edges;
}

// A blocks-dependency pointing at an issue absent from the export is treated as
// not blocking. This reproduces bd's own behaviour; changing it would make the
// viewer disagree with `bd ready`.
export function blockersOf(issue, byId) {
  const blockers = [];
  for (const dep of issue.dependencies || []) {
    if (dep.type !== 'blocks') continue;
    const blocker = byId.get(dep.depends_on_id);
    if (blocker && blocker.status !== 'closed') {
      blockers.push({ id: blocker.id, status: blocker.status });
    }
  }
  return blockers;
}

export function isReady(issue, byId) {
  if (issue.status !== 'open') return false;
  if (issue.defer_until) return false;
  return blockersOf(issue, byId).length === 0;
}

export function buildSnapshot(jsonl, meta = {}) {
  const { issues, skipped } = parseJsonl(jsonl);
  const byId = new Map(issues.map((i) => [i.id, i]));
  const enriched = issues.map((issue) => ({
    ...issue,
    ready: isReady(issue, byId),
    blockedBy: blockersOf(issue, byId),
  }));
  return {
    meta: {
      ...meta,
      count: issues.length,
      skipped: skipped.length,
      skippedLines: skipped,
      readyCount: enriched.filter((i) => i.ready).length,
      generatedAt: new Date().toISOString(),
    },
    issues: enriched,
    edges: flattenEdges(issues),
  };
}
