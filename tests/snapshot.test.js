import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonl, flattenEdges, buildSnapshot } from '../server/lib/snapshot.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = fs.readFileSync(path.join(DIR, 'fixtures', 'sample.jsonl'), 'utf8');

test('parseJsonl reads every record and ignores blank lines', () => {
  const { issues, skipped } = parseJsonl(SAMPLE + '\n\n');
  assert.equal(issues.length, 8);
  assert.deepEqual(skipped, []);
});

test('parseJsonl skips malformed lines and reports their line numbers', () => {
  const { issues, skipped } = parseJsonl('{"id":"a"}\nnot json\n{"id":"b"}\n');
  assert.equal(issues.length, 2);
  assert.deepEqual(skipped, [2]);
});

test('parseJsonl handles empty input', () => {
  const { issues, skipped } = parseJsonl('');
  assert.deepEqual(issues, []);
  assert.deepEqual(skipped, []);
});

test('flattenEdges produces one entry per dependency', () => {
  const { issues } = parseJsonl(SAMPLE);
  const edges = flattenEdges(issues);
  assert.equal(edges.length, 5);
  assert.deepEqual(
    edges.find((e) => e.from === 't-002'),
    { from: 't-002', to: 't-001', type: 'blocks' }
  );
  assert.equal(edges.filter((e) => e.type === 'parent-child').length, 1);
  assert.equal(edges.filter((e) => e.type === 'relates-to').length, 1);
});

test('readiness: open with no dependencies is ready', () => {
  const snap = buildSnapshot(SAMPLE);
  assert.equal(snap.issues.find((i) => i.id === 't-001').ready, true);
});

test('readiness: an open blocks-dependency blocks', () => {
  const snap = buildSnapshot(SAMPLE);
  const i = snap.issues.find((x) => x.id === 't-002');
  assert.equal(i.ready, false);
  assert.deepEqual(i.blockedBy, [{ id: 't-001', status: 'open' }]);
});

test('readiness: a closed blocks-dependency does not block', () => {
  const snap = buildSnapshot(SAMPLE);
  const i = snap.issues.find((x) => x.id === 't-003');
  assert.equal(i.ready, true);
  assert.deepEqual(i.blockedBy, []);
});

test('readiness: parent-child and relates-to never gate readiness', () => {
  const snap = buildSnapshot(SAMPLE);
  assert.equal(snap.issues.find((i) => i.id === 't-004').ready, true);
});

test('readiness: deferred is never ready', () => {
  const snap = buildSnapshot(SAMPLE);
  assert.equal(snap.issues.find((i) => i.id === 't-006').ready, false);
});

test('readiness: only status open can be ready', () => {
  const snap = buildSnapshot(SAMPLE);
  assert.equal(snap.issues.find((i) => i.id === 't-007').ready, false);
});

test('readiness: a dangling blocker reference does not block, matching bd', () => {
  const snap = buildSnapshot(SAMPLE);
  assert.equal(snap.issues.find((i) => i.id === 't-008').ready, true);
});

test('buildSnapshot reports counts and carries meta through', () => {
  const snap = buildSnapshot(SAMPLE, { prefix: 't', path: '/p/.beads' });
  assert.equal(snap.meta.prefix, 't');
  assert.equal(snap.meta.path, '/p/.beads');
  assert.equal(snap.meta.count, 8);
  assert.equal(snap.meta.skipped, 0);
  assert.equal(snap.meta.readyCount, 4);
  assert.ok(snap.meta.generatedAt);
});

test('buildSnapshot counts skipped records in meta', () => {
  const snap = buildSnapshot('{"id":"a","status":"open"}\ngarbage\n');
  assert.equal(snap.meta.count, 1);
  assert.equal(snap.meta.skipped, 1);
});
