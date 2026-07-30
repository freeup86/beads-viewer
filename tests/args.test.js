import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../server/lib/args.js';

test('bare invocation uses defaults', () => {
  assert.deepEqual(parseArgs([]), { path: undefined, port: undefined, open: true, json: false, help: false });
});

test('a positional argument becomes the path', () => {
  assert.equal(parseArgs(['/some/repo']).path, '/some/repo');
});

test('--port takes a number', () => {
  assert.equal(parseArgs(['--port', '4500']).port, 4500);
});

test('--no-open disables opening a browser', () => {
  assert.equal(parseArgs(['--no-open']).open, false);
});

test('--json implies no browser', () => {
  const a = parseArgs(['--json']);
  assert.equal(a.json, true);
  assert.equal(a.open, false);
});

test('--help is recognised', () => {
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
});

test('an unknown flag throws', () => {
  assert.throws(() => parseArgs(['--wat']), /unknown option: --wat/);
});

test('--port without a value throws', () => {
  assert.throws(() => parseArgs(['--port']), /--port requires a number/);
});
