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
