import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveProject } from '../server/lib/resolve.js';

const OK = JSON.stringify({
  path: '/proj/.beads',
  prefix: 'proj',
  database_path: '/proj/.beads/embeddeddolt',
  schema_version: 1,
});

function fakeRunner(record) {
  return async (args, opts) => {
    record.push({ args, opts });
    return OK;
  };
}

test('an explicit argument is passed as -C', async () => {
  const calls = [];
  const r = await resolveProject({ arg: '/proj', env: {}, cwd: '/elsewhere', runner: fakeRunner(calls) });
  assert.deepEqual(calls[0].args, ['where', '--json']);
  assert.equal(calls[0].opts.dir, '/proj');
  assert.equal(r.prefix, 'proj');
  assert.equal(r.path, '/proj/.beads');
});

test('BEADS_DIR is used without -C so bd applies its own convention', async () => {
  const calls = [];
  await resolveProject({ env: { BEADS_DIR: '/proj/.beads' }, cwd: '/elsewhere', runner: fakeRunner(calls) });
  assert.equal(calls[0].opts.dir, undefined);
  assert.equal(calls[0].opts.env.BEADS_DIR, '/proj/.beads');
});

test('an argument beats BEADS_DIR', async () => {
  const calls = [];
  await resolveProject({ arg: '/proj', env: { BEADS_DIR: '/other/.beads' }, cwd: '/elsewhere', runner: fakeRunner(calls) });
  assert.equal(calls[0].opts.dir, '/proj');
});

test('cwd is the fallback', async () => {
  const calls = [];
  await resolveProject({ env: {}, cwd: '/here', runner: fakeRunner(calls) });
  assert.equal(calls[0].opts.dir, '/here');
});

test('a missing workspace surfaces bd own message and hint', async () => {
  const runner = async () => {
    const err = new Error('bd failed');
    err.stdout = JSON.stringify({
      error: 'no_beads_directory',
      hint: "run 'bd init' to create a new database",
      message: 'No active beads workspace found.',
    });
    err.stderr = '';
    err.exitCode = 1;
    throw err;
  };
  await assert.rejects(
    () => resolveProject({ arg: '/nope', env: {}, cwd: '/x', runner }),
    (err) => {
      assert.equal(err.code, 'no_beads_directory');
      assert.equal(err.message, 'No active beads workspace found.');
      assert.match(err.hint, /bd init/);
      assert.equal(err.searchedFrom, '/nope');
      return true;
    }
  );
});

// Verified against bd 1.0.5: passing -C at a directory with no beads project
// produces a different shape on a different stream than the no--C case above.
test('the -C error shape on stderr is normalised, with a hint supplied', async () => {
  const runner = async () => {
    const err = new Error('bd failed');
    err.stdout = '';
    err.stderr = JSON.stringify({
      error: 'cannot use -C directory "/private/tmp": no beads project found',
      schema_version: 1,
    });
    err.exitCode = 1;
    throw err;
  };
  await assert.rejects(
    () => resolveProject({ arg: '/private/tmp', env: {}, cwd: '/x', runner }),
    (err) => {
      assert.equal(err.code, 'no_beads_directory');
      assert.match(err.message, /no beads project found/);
      assert.match(err.hint, /bd init/);
      assert.equal(err.searchedFrom, '/private/tmp');
      return true;
    }
  );
});

test('an unrecognised bd failure is rethrown as-is', async () => {
  const runner = async () => {
    const err = new Error('bd: command not found');
    err.stdout = '';
    err.stderr = 'not found';
    throw err;
  };
  await assert.rejects(
    () => resolveProject({ env: {}, cwd: '/x', runner }),
    /command not found/
  );
});
