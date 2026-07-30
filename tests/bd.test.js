import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBd, bdBin } from '../server/lib/bd.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-bd');

test('bdBin honours BD_BIN', () => {
  assert.equal(bdBin({ BD_BIN: '/custom/bd' }), '/custom/bd');
  assert.equal(bdBin({}), 'bd');
});

test('runBd passes -C when a dir is given', async () => {
  const out = await runBd(['where', '--json'], { dir: '/tmp/x', env: { BD_BIN: FAKE } });
  assert.equal(out.trim(), 'args:-C /tmp/x where --json');
});

test('runBd omits -C when no dir is given', async () => {
  const out = await runBd(['where', '--json'], { env: { BD_BIN: FAKE } });
  assert.equal(out.trim(), 'args:where --json');
});

test('runBd handles output larger than the default 1MB maxBuffer', async () => {
  const out = await runBd(['export'], { env: { BD_BIN: FAKE, FAKE_BD_MODE: 'big' } });
  assert.equal(out.length, 2097152);
});

test('runBd preserves stdout and stderr on failure', async () => {
  await assert.rejects(
    () => runBd(['where', '--json'], { env: { BD_BIN: FAKE, FAKE_BD_MODE: 'fail' } }),
    (err) => {
      assert.match(err.stdout, /no_beads_directory/);
      assert.match(err.stderr, /stderr line/);
      assert.equal(err.exitCode, 1);
      return true;
    }
  );
});
