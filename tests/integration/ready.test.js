// Opt-in: BDV_INTEGRATION=1 node --test tests/integration/
// Set BDV_TEST_PROJECT to a directory containing a .beads database.
//
// This is the test that catches bd changing its readiness semantics under us.
// The unit tests pin the rule against a fixture; this pins it against bd itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBd } from '../../server/lib/bd.js';
import { buildSnapshot } from '../../server/lib/snapshot.js';

const enabled = process.env.BDV_INTEGRATION === '1';
const project = process.env.BDV_TEST_PROJECT || process.cwd();

test('computed readiness matches bd ready exactly', { skip: !enabled }, async () => {
  const jsonl = await runBd(['export'], { dir: project });
  const snap = buildSnapshot(jsonl);
  const mine = new Set(snap.issues.filter((i) => i.ready).map((i) => i.id));

  const theirs = new Set(
    JSON.parse(await runBd(['ready', '--json'], { dir: project })).map((i) => i.id)
  );

  const onlyMine = [...mine].filter((id) => !theirs.has(id));
  const onlyTheirs = [...theirs].filter((id) => !mine.has(id));

  assert.deepEqual(onlyMine, [], `computed ready but bd did not: ${onlyMine.join(', ')}`);
  assert.deepEqual(onlyTheirs, [], `bd ready but we did not: ${onlyTheirs.join(', ')}`);
});
