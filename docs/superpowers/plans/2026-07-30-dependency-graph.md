# Dependency graph implementation plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw the connected subgraph of a beads database as its components, with a hand-rolled force layout.

**Architecture:** Graph construction, component partitioning, and the force simulation live in `public/lib/graph.js` as pure functions with no DOM access, so `node --test` exercises the same module the browser imports. The view renders SVG directly. No third-party layout library.

**Bead:** `bdv-2jq`

**Spec:** `docs/superpowers/specs/2026-07-30-beads-viewer-design.md` (dependency graph section, revised after measurement)

---

## Why this differs from the original spec

Measured on a real 567-issue database: only 156 nodes have any edge, 411 are isolated, and 154 of
the 156 connected nodes are closed. The spec's approved default (open issues plus one hop) produced
8 nodes and 0 edges. The revised default is the connected subgraph, laid out by component.

Determinism matters here and shapes the design: the simulation uses index-derived seeding rather
than `Math.random()`, so the same database always lays out the same way and the tests can assert
on positions.

---

## File structure

| File | Responsibility |
|---|---|
| `public/lib/graph.js` | Graph build, components, seeding, force step. No DOM. |
| `tests/graph.test.js` | Unit tests for the above |
| `public/app.js` | Graph view: SVG render, edge-type toggles, component navigation |
| `public/style.css` | Graph styling |
| `public/index.html` | Nav button |

---

## Module contract

```
buildGraph(issues, edges, { types }) -> { nodes, links, dropped }
  nodes:   [{ id, issue, degree, x, y }]  only nodes with >= 1 kept edge
  links:   [{ source, target, type }]      source/target are node ids
  dropped: { danglingEdges, isolatedNodes }

components(nodes, links) -> [{ nodes, links }]   sorted by node count, descending
seedPositions(nodes, radius) -> nodes            deterministic, index-derived
step(nodes, links, opts) -> nodes                one simulation tick, mutates x/y
```

---

## Task 1: The graph module

**Files:**
- Create: `public/lib/graph.js`
- Test: `tests/graph.test.js`

- [ ] **Step 1: Write the failing test**

```js
// tests/graph.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraph, components, seedPositions, step } from '../public/lib/graph.js';

const ISSUES = [
  { id: 'n1', status: 'open' },
  { id: 'n2', status: 'closed' },
  { id: 'n3', status: 'closed' },
  { id: 'n4', status: 'closed' },
  { id: 'lonely', status: 'open' },
];
const EDGES = [
  { from: 'n1', to: 'n2', type: 'blocks' },
  { from: 'n2', to: 'n3', type: 'parent-child' },
  { from: 'n4', to: 'ghost', type: 'blocks' },
];

test('buildGraph keeps only nodes that have an edge', () => {
  const g = buildGraph(ISSUES, EDGES);
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ['n1', 'n2', 'n3']);
});

test('buildGraph drops edges pointing at issues not in the set', () => {
  const g = buildGraph(ISSUES, EDGES);
  assert.equal(g.links.length, 2);
  assert.equal(g.dropped.danglingEdges, 1);
});

test('buildGraph reports how many isolated nodes it dropped', () => {
  const g = buildGraph(ISSUES, EDGES);
  assert.equal(g.dropped.isolatedNodes, 2); // 'lonely' and 'n4'
});

test('buildGraph filters by edge type', () => {
  const g = buildGraph(ISSUES, EDGES, { types: ['blocks'] });
  assert.equal(g.links.length, 1);
  assert.deepEqual(g.nodes.map((n) => n.id).sort(), ['n1', 'n2']);
});

test('buildGraph computes degree', () => {
  const g = buildGraph(ISSUES, EDGES);
  assert.equal(g.nodes.find((n) => n.id === 'n2').degree, 2);
  assert.equal(g.nodes.find((n) => n.id === 'n1').degree, 1);
});

test('buildGraph attaches the issue record to each node', () => {
  const g = buildGraph(ISSUES, EDGES);
  assert.equal(g.nodes.find((n) => n.id === 'n1').issue.status, 'open');
});

test('components partitions disconnected groups', () => {
  const issues = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const edges = [
    { from: 'a', to: 'b', type: 'blocks' },
    { from: 'c', to: 'd', type: 'blocks' },
  ];
  const g = buildGraph(issues, edges);
  const comps = components(g.nodes, g.links);
  assert.equal(comps.length, 2);
  assert.deepEqual(comps.map((c) => c.nodes.length), [2, 2]);
});

test('components sorts largest first', () => {
  const issues = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const edges = [
    { from: 'a', to: 'b', type: 'blocks' },
    { from: 'c', to: 'd', type: 'blocks' },
    { from: 'd', to: 'e', type: 'blocks' },
  ];
  const g = buildGraph(issues, edges);
  const comps = components(g.nodes, g.links);
  assert.deepEqual(comps.map((c) => c.nodes.length), [3, 2]);
  assert.equal(comps[0].links.length, 2);
});

test('seedPositions is deterministic', () => {
  const a = seedPositions(buildGraph(ISSUES, EDGES).nodes, 100);
  const b = seedPositions(buildGraph(ISSUES, EDGES).nodes, 100);
  assert.deepEqual(a.map((n) => [n.x, n.y]), b.map((n) => [n.x, n.y]));
});

test('seedPositions does not stack nodes on one point', () => {
  const nodes = seedPositions(buildGraph(ISSUES, EDGES).nodes, 100);
  const unique = new Set(nodes.map((n) => `${n.x},${n.y}`));
  assert.equal(unique.size, nodes.length);
});

test('step pulls a linked pair toward the rest length', () => {
  const nodes = [{ id: 'a', x: -300, y: 0, degree: 1 }, { id: 'b', x: 300, y: 0, degree: 1 }];
  const links = [{ source: 'a', target: 'b', type: 'blocks' }];
  const before = Math.abs(nodes[1].x - nodes[0].x);
  for (let i = 0; i < 40; i += 1) step(nodes, links, { alpha: 0.5 });
  const after = Math.abs(nodes[1].x - nodes[0].x);
  assert.ok(after < before, `expected nodes to converge, got ${before} -> ${after}`);
});

test('step pushes unlinked nodes apart', () => {
  const nodes = [{ id: 'a', x: 5, y: 0, degree: 0 }, { id: 'b', x: -5, y: 0, degree: 0 }];
  const before = Math.abs(nodes[1].x - nodes[0].x);
  for (let i = 0; i < 20; i += 1) step(nodes, [], { alpha: 0.5 });
  assert.ok(Math.abs(nodes[1].x - nodes[0].x) > before);
});

test('step never produces NaN for coincident nodes', () => {
  const nodes = [{ id: 'a', x: 0, y: 0, degree: 0 }, { id: 'b', x: 0, y: 0, degree: 0 }];
  step(nodes, [], { alpha: 0.5 });
  for (const n of nodes) {
    assert.ok(Number.isFinite(n.x), `x is ${n.x}`);
    assert.ok(Number.isFinite(n.y), `y is ${n.y}`);
  }
});

test('step is deterministic', () => {
  const mk = () => [{ id: 'a', x: 10, y: 4, degree: 1 }, { id: 'b', x: -7, y: 3, degree: 1 }];
  const links = [{ source: 'a', target: 'b', type: 'blocks' }];
  const one = mk(); const two = mk();
  for (let i = 0; i < 10; i += 1) { step(one, links, {}); step(two, links, {}); }
  assert.deepEqual(one.map((n) => [n.x, n.y]), two.map((n) => [n.x, n.y]));
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/graph.test.js`
Expected: FAIL, cannot find module `../public/lib/graph.js`

- [ ] **Step 3: Implement**

```js
// public/lib/graph.js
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
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/graph.test.js`
Expected: PASS, 14 tests

- [ ] **Step 5: Commit**

```bash
git add public/lib/graph.js tests/graph.test.js
git commit -m "feat: add the graph module with a deterministic force layout"
```

---

## Task 2: The graph view

**Files:**
- Modify: `public/index.html` (nav button)
- Modify: `public/app.js` (view)
- Modify: `public/style.css`

- [ ] **Step 1: Add the nav button**

In `index.html`, inside `<nav id="views">`, after the search button:

```html
        <button data-view="graph">Graph</button>
```

- [ ] **Step 2: Add styles**

Append to `style.css`:

```css
#graphwrap { border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
#graphwrap svg { display: block; width: 100%; height: 68vh; cursor: grab; }
.gnode { cursor: pointer; }
.gnode:hover circle { stroke: var(--fg); stroke-width: 2; }
.glink { stroke-opacity: 0.5; }
.glabel { font-size: 9px; fill: var(--muted); pointer-events: none; }
.gcontrols { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 12px; }
.gcontrols select {
  background: var(--panel); color: var(--fg); border: 1px solid var(--line);
  border-radius: 6px; padding: 5px 8px; font: inherit;
}
.legend { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 10px; font-size: 11px; color: var(--muted); }
.legend span::before {
  content: ''; display: inline-block; width: 18px; height: 2px;
  margin-right: 5px; vertical-align: middle;
}
```

- [ ] **Step 3: Add the view to `app.js`**

Add the import at the top, alongside the search import:

```js
import { buildGraph, components, seedPositions, step, EDGE_TYPES } from '/lib/graph.js';
```

Add module state near the other view state:

```js
let graphTypes = [...EDGE_TYPES];
let graphComponent = 0;
let graphTimer = null;
```

Add the renderer and its helpers:

```js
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
    `<span style="--c:${EDGE_COLOR[t]}"><i style="display:inline-block;width:18px;height:2px;background:${EDGE_COLOR[t]};margin-right:5px;vertical-align:middle"></i>${t}</span>`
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
```

In `render()`, call `stopGraph()` before clearing `#content`, and route `view === 'graph'` to
`renderGraph(main)`.

- [ ] **Step 4: Verify against a real database**

Start the viewer, switch to Graph. Expect: the component selector listing components largest
first, a laid-out graph that settles rather than drifting, edge colours matching the legend, edge
type toggles changing both the graph and the component list, and a node click opening the detail
panel.

- [ ] **Step 5: Commit**

```bash
git add public/ docs/
git commit -m "feat: add the dependency graph view"
```

---

## Done when

- `npm test` passes with the graph tests
- The graph opens on the largest component rather than an empty open-issue scope
- Edge type toggles recompute the graph and the component list
- Clicking a node opens the same detail panel the other views use
- Leaving the graph view stops the simulation timer
