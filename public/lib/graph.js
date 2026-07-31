// Pure graph construction and force layout. No DOM access, so node --test can
// import it directly. No Math.random anywhere: the same database must lay out
// the same way every time, and the tests assert on positions.

export const EDGE_TYPES = ['blocks', 'parent-child', 'discovered-from', 'relates-to'];

export function buildGraph(issues, edges, { types = EDGE_TYPES } = {}) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const links = [];
  let danglingEdges = 0;

  for (const e of edges) {
    if (!types.includes(e.type)) continue;
    if (!byId.has(e.from) || !byId.has(e.to)) {
      danglingEdges += 1;
      continue;
    }
    links.push({ source: e.from, target: e.to, type: e.type });
  }

  const degree = new Map();
  for (const l of links) {
    degree.set(l.source, (degree.get(l.source) || 0) + 1);
    degree.set(l.target, (degree.get(l.target) || 0) + 1);
  }

  const nodes = [...degree.keys()].map((id) => ({
    id,
    issue: byId.get(id),
    degree: degree.get(id),
    x: 0,
    y: 0,
  }));

  return {
    nodes,
    links,
    dropped: { danglingEdges, isolatedNodes: issues.length - nodes.length },
  };
}

export function components(nodes, links) {
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const l of links) {
    adj.get(l.source).push(l.target);
    adj.get(l.target).push(l.source);
  }

  const seen = new Set();
  const groups = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const ids = new Set();
    const stack = [n.id];
    seen.add(n.id);
    while (stack.length) {
      const cur = stack.pop();
      ids.add(cur);
      for (const next of adj.get(cur)) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    groups.push({
      nodes: nodes.filter((x) => ids.has(x.id)),
      links: links.filter((l) => ids.has(l.source)),
    });
  }

  groups.sort((a, b) => b.nodes.length - a.nodes.length);
  return groups;
}

// Golden-angle spiral: deterministic, and it spreads nodes instead of stacking
// them, which matters because coincident nodes make repulsion degenerate.
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function seedPositions(nodes, radius = 200) {
  const n = Math.max(nodes.length, 1);
  nodes.forEach((node, i) => {
    const r = radius * Math.sqrt((i + 0.5) / n);
    const a = i * GOLDEN_ANGLE;
    node.x = r * Math.cos(a);
    node.y = r * Math.sin(a);
  });
  return nodes;
}

const DEFAULTS = {
  alpha: 0.35,
  repulsion: 5200,
  springLength: 62,
  springStrength: 0.05,
  centering: 0.012,
  maxStep: 24,
};

export function step(nodes, links, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const fx = new Float64Array(nodes.length);
  const fy = new Float64Array(nodes.length);

  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      let dx = nodes[j].x - nodes[i].x;
      let dy = nodes[j].y - nodes[i].y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1e-6) {
        // Coincident. Separate along a deterministic axis derived from the
        // index pair rather than a random jitter, so runs stay reproducible.
        dx = ((i + 1) % 7) - 3 || 1;
        dy = ((j + 1) % 5) - 2 || 1;
        d2 = dx * dx + dy * dy;
      }
      const d = Math.sqrt(d2);
      const f = o.repulsion / d2;
      const ux = dx / d;
      const uy = dy / d;
      fx[i] -= ux * f; fy[i] -= uy * f;
      fx[j] += ux * f; fy[j] += uy * f;
    }
  }

  for (const l of links) {
    const a = index.get(l.source);
    const b = index.get(l.target);
    if (a === undefined || b === undefined) continue;
    let dx = nodes[b].x - nodes[a].x;
    let dy = nodes[b].y - nodes[a].y;
    let d = Math.sqrt(dx * dx + dy * dy);
    if (d < 1e-6) { dx = 1; dy = 0; d = 1; }
    const f = (d - o.springLength) * o.springStrength;
    const ux = dx / d;
    const uy = dy / d;
    fx[a] += ux * f; fy[a] += uy * f;
    fx[b] -= ux * f; fy[b] -= uy * f;
  }

  nodes.forEach((n, i) => {
    let vx = (fx[i] - n.x * o.centering) * o.alpha;
    let vy = (fy[i] - n.y * o.centering) * o.alpha;
    const mag = Math.hypot(vx, vy);
    if (mag > o.maxStep) { vx = (vx / mag) * o.maxStep; vy = (vy / mag) * o.maxStep; }
    n.x += vx;
    n.y += vy;
  });

  return nodes;
}
