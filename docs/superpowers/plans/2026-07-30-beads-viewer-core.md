# Beads viewer core implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only beads viewer launchable from any project directory, serving that project's issues with a working triage view.

**Architecture:** A plain `node:http` server with no npm runtime dependencies. Project resolution is delegated to `bd where --json` so it cannot drift from bd's own discovery rules. `bd export` produces the entire dataset (issues, dependencies, comments) in one subprocess call, which is parsed into an in-memory snapshot and served whole from a single endpoint. All filtering and layout happens client-side.

**Tech Stack:** Node 20+, ESM, `node:test`, `node:assert/strict`. No build step. No npm dependencies.

**Scope:** This plan covers the core and the triage view. Search, board, and the dependency graph get their own plans once this lands.

**Spec:** `docs/superpowers/specs/2026-07-30-beads-viewer-design.md`

---

## Measured facts this plan depends on

Verified against bd 1.0.5 with the embedded Dolt backend on 2026-07-30. If any of these change, the affected task changes with them.

- `bd export` writes complete JSONL to stdout, 565 records in ~0.5s, dependencies inline.
- **`bd export` output is 1,329,062 bytes. Node's default `execFile` maxBuffer is 1,048,576.** The default truncates today. Task 3 pins the buffer explicitly.
- `bd where --json` on success returns `{path, prefix, database_path, schema_version}`.
- `bd where --json` with no workspace **exits 1** and prints `{error: "no_beads_directory", hint, message, schema_version}` **to stdout**. The error path must read stdout from the failed process.
- Readiness: status `open`, no `defer_until`, and every `blocks`-type dependency resolves to a `closed` issue. Reproduces `bd ready` exactly (4 of 4).
- `bd sql` is unavailable in embedded mode. Do not use it.

---

## File structure

| File | Responsibility |
|---|---|
| `server/lib/net.js` | Find a free TCP port |
| `server/lib/bd.js` | Run the bd binary, resolve `BD_BIN`, own the buffer size |
| `server/lib/resolve.js` | Turn arg/env/cwd into a resolved beads workspace |
| `server/lib/snapshot.js` | Parse JSONL, flatten edges, compute readiness |
| `server/server.js` | HTTP: `/api/snapshot`, `/api/refresh`, static files, Host guard |
| `bin/bdv` | CLI entry: parse args, resolve, listen, open browser |
| `public/index.html` | Shell markup |
| `public/app.js` | Fetch snapshot, render triage, detail panel |
| `public/style.css` | Styling |
| `install.sh` | Symlink into `~/.local/bin` and `~/.claude/skills` |

---

## Task 1: Repository scaffolding

**Files:**
- Create: `package.json`
- Create: `.gitignore`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "beads-viewer",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "description": "Read-only web viewer for beads issue databases, launchable from any project directory",
  "bin": { "bdv": "./bin/bdv" },
  "scripts": {
    "test": "node --test tests/",
    "test:integration": "BDV_INTEGRATION=1 node --test tests/integration/"
  },
  "engines": { "node": ">=20" }
}
```

- [ ] **Step 2: Create `.gitignore`**

```
node_modules/
.DS_Store
*.log
```

- [ ] **Step 3: Verify Node accepts the manifest**

Run: `node -e "console.log(require('./package.json').name)"`
Expected: `beads-viewer`

- [ ] **Step 4: Commit**

```bash
git add package.json .gitignore
git commit -m "chore: scaffold beads-viewer package"
```

---

## Task 2: Free port discovery

Lifted from a sibling launch-from-anywhere tool built in the same style, which solves this exact problem. Base port is 4400 rather than 4300 so the two tools can run at once.

**Files:**
- Create: `server/lib/net.js`
- Test: `tests/net.test.js`

- [ ] **Step 1: Write the failing test**

```js
// tests/net.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { findFreePort } from '../server/lib/net.js';

test('findFreePort returns a usable port >= start', async () => {
  const port = await findFreePort(4400);
  assert.ok(port >= 4400 && port < 65535);
});

test('findFreePort skips an occupied port', async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(4599, '127.0.0.1', r));
  try {
    const port = await findFreePort(4599);
    assert.ok(port > 4599);
  } finally {
    blocker.close();
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/net.test.js`
Expected: FAIL, cannot find module `../server/lib/net.js`

- [ ] **Step 3: Implement**

```js
// server/lib/net.js
import net from 'node:net';

export function findFreePort(start = 4400, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && start < 65535) {
        resolve(findFreePort(start + 1, host));
      } else {
        reject(err);
      }
    });
    server.listen(start, host, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/net.test.js`
Expected: PASS, 2 tests

- [ ] **Step 5: Commit**

```bash
git add server/lib/net.js tests/net.test.js
git commit -m "feat: add free port discovery"
```

---

## Task 3: The bd subprocess wrapper

This is where the maxBuffer landmine gets defused. It is also where error stdout is preserved, which Task 4 depends on.

**Files:**
- Create: `server/lib/bd.js`
- Create: `tests/fixtures/fake-bd`
- Test: `tests/bd.test.js`

- [ ] **Step 1: Create the fake bd binary used by tests**

This avoids tests depending on a real beads database. Make it executable in Step 2.

```bash
#!/usr/bin/env bash
# tests/fixtures/fake-bd
# Echoes canned responses so bd.js can be tested without a real database.
# FAKE_BD_MODE selects the behaviour.
case "${FAKE_BD_MODE:-ok}" in
  ok)
    echo "args:$*"
    ;;
  big)
    # 2MB of output, over Node's 1MB default execFile maxBuffer
    head -c 2097152 /dev/zero | tr '\0' 'x'
    ;;
  fail)
    echo '{"error":"no_beads_directory","hint":"run bd init","message":"No active beads workspace found."}'
    echo "stderr line" >&2
    exit 1
    ;;
esac
```

- [ ] **Step 2: Make it executable**

Run: `chmod +x tests/fixtures/fake-bd`
Expected: no output, exit 0

- [ ] **Step 3: Write the failing test**

```js
// tests/bd.test.js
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
```

- [ ] **Step 4: Run to verify it fails**

Run: `node --test tests/bd.test.js`
Expected: FAIL, cannot find module `../server/lib/bd.js`

- [ ] **Step 5: Implement**

`MAX_BUFFER` is 64MB. Measured `bd export` output on the reference database is 1,329,062 bytes, which already exceeds Node's 1,048,576 default. 64MB is roughly 48x current size and costs nothing until used.

```js
// server/lib/bd.js
import { execFile } from 'node:child_process';

const MAX_BUFFER = 64 * 1024 * 1024;

export function bdBin(env = process.env) {
  return env.BD_BIN || 'bd';
}

export function runBd(args, { dir, env = process.env } = {}) {
  const full = dir ? ['-C', dir, ...args] : args;
  return new Promise((resolve, reject) => {
    execFile(
      bdBin(env),
      full,
      { maxBuffer: MAX_BUFFER, env: { ...process.env, ...env } },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const wrapped = new Error(
          `bd ${full.join(' ')} failed: ${(stderr || '').trim() || err.message}`
        );
        wrapped.stdout = stdout || '';
        wrapped.stderr = stderr || '';
        wrapped.exitCode = typeof err.code === 'number' ? err.code : null;
        wrapped.cause = err;
        reject(wrapped);
      }
    );
  });
}
```

- [ ] **Step 6: Run to verify it passes**

Run: `node --test tests/bd.test.js`
Expected: PASS, 5 tests

- [ ] **Step 7: Commit**

```bash
git add server/lib/bd.js tests/bd.test.js tests/fixtures/fake-bd
git commit -m "feat: add bd subprocess wrapper with explicit output buffer"
```

---

## Task 4: Project resolution

Precedence is argument, then `BEADS_DIR`, then cwd. Note the asymmetry: an explicit argument is a project directory and is passed as `bd -C <dir>`, whereas `BEADS_DIR` points at a `.beads` directory and is bd's own environment convention, so it is passed through the environment with no `-C` flag.

**Files:**
- Create: `server/lib/resolve.js`
- Test: `tests/resolve.test.js`

- [ ] **Step 1: Write the failing test**

```js
// tests/resolve.test.js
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/resolve.test.js`
Expected: FAIL, cannot find module `../server/lib/resolve.js`

- [ ] **Step 3: Implement**

```js
// server/lib/resolve.js
import { runBd } from './bd.js';

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function resolveProject({
  arg,
  env = process.env,
  cwd = process.cwd(),
  runner = runBd,
} = {}) {
  // An argument names a project directory, so it goes through bd -C.
  // BEADS_DIR names a .beads directory and is bd's own env convention, so it
  // is passed through the environment instead.
  const useEnvDir = !arg && Boolean(env.BEADS_DIR);
  const dir = arg || (useEnvDir ? undefined : cwd);
  const childEnv = useEnvDir ? { BEADS_DIR: env.BEADS_DIR } : {};
  if (env.BD_BIN) childEnv.BD_BIN = env.BD_BIN;

  let raw;
  try {
    raw = await runner(['where', '--json'], { dir, env: childEnv });
  } catch (err) {
    // bd exits 1 but still prints structured JSON to stdout when there is no
    // workspace. Prefer bd's own message and hint over inventing one.
    const parsed = safeParse(err.stdout);
    if (parsed && parsed.error) {
      const missing = new Error(parsed.message || 'No beads workspace found');
      missing.code = parsed.error;
      missing.hint = parsed.hint || '';
      missing.searchedFrom = arg || env.BEADS_DIR || cwd;
      throw missing;
    }
    throw err;
  }

  const info = safeParse(raw);
  if (!info || !info.path) {
    throw new Error(`bd where returned unparseable output: ${raw.slice(0, 200)}`);
  }

  return {
    dir: arg || cwd,
    path: info.path,
    prefix: info.prefix || '',
    databasePath: info.database_path || '',
    schemaVersion: info.schema_version ?? null,
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/resolve.test.js`
Expected: PASS, 6 tests

- [ ] **Step 5: Commit**

```bash
git add server/lib/resolve.js tests/resolve.test.js
git commit -m "feat: resolve the target beads workspace through bd where"
```

---

## Task 5: Snapshot parsing and readiness

The only real logic in the tool. The readiness rule was verified against `bd ready --json` on 2026-07-30 and matched exactly, 4 of 4.

Note the deliberate choice in `blockersOf`: a dependency pointing at an issue that is not in the export is treated as **not blocking**. That reproduces bd's own behaviour. Changing it would make the viewer disagree with `bd ready`.

**Files:**
- Create: `server/lib/snapshot.js`
- Create: `tests/fixtures/sample.jsonl`
- Test: `tests/snapshot.test.js`

- [ ] **Step 1: Create the fixture**

```
{"id":"t-001","title":"Ready, no deps","status":"open","priority":1,"issue_type":"task","updated_at":"2026-07-01T00:00:00Z"}
{"id":"t-002","title":"Blocked by open work","status":"open","priority":0,"issue_type":"bug","updated_at":"2026-07-02T00:00:00Z","dependencies":[{"issue_id":"t-002","depends_on_id":"t-001","type":"blocks"}]}
{"id":"t-003","title":"Blocker already closed","status":"open","priority":2,"issue_type":"task","updated_at":"2026-07-03T00:00:00Z","dependencies":[{"issue_id":"t-003","depends_on_id":"t-005","type":"blocks"}]}
{"id":"t-004","title":"Parent-child does not gate readiness","status":"open","priority":2,"issue_type":"task","updated_at":"2026-07-04T00:00:00Z","dependencies":[{"issue_id":"t-004","depends_on_id":"t-001","type":"parent-child"},{"issue_id":"t-004","depends_on_id":"t-001","type":"relates-to"}]}
{"id":"t-005","title":"Closed work","status":"closed","priority":2,"issue_type":"chore","updated_at":"2026-06-01T00:00:00Z"}
{"id":"t-006","title":"Deferred","status":"open","priority":1,"issue_type":"task","defer_until":"2026-12-01T00:00:00Z","updated_at":"2026-07-06T00:00:00Z"}
{"id":"t-007","title":"In progress","status":"in_progress","priority":1,"issue_type":"task","updated_at":"2026-07-07T00:00:00Z"}
{"id":"t-008","title":"Dangling blocker reference","status":"open","priority":3,"issue_type":"task","updated_at":"2026-07-08T00:00:00Z","dependencies":[{"issue_id":"t-008","depends_on_id":"t-999","type":"blocks"}]}
```

- [ ] **Step 2: Write the failing test**

```js
// tests/snapshot.test.js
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
```

- [ ] **Step 3: Run to verify it fails**

Run: `node --test tests/snapshot.test.js`
Expected: FAIL, cannot find module `../server/lib/snapshot.js`

- [ ] **Step 4: Implement**

```js
// server/lib/snapshot.js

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
```

- [ ] **Step 5: Run to verify it passes**

Run: `node --test tests/snapshot.test.js`
Expected: PASS, 13 tests

- [ ] **Step 6: Commit**

```bash
git add server/lib/snapshot.js tests/snapshot.test.js tests/fixtures/sample.jsonl
git commit -m "feat: parse bd export into a snapshot with readiness"
```

---

## Task 6: The HTTP server

`createServer` takes a snapshot loader so tests never touch a real database. The Host guard matters because this serves full issue descriptions and comments.

**Files:**
- Create: `server/server.js`
- Test: `tests/server.test.js`

- [ ] **Step 1: Write the failing test**

```js
// tests/server.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../server/server.js';

function start(loader) {
  const server = createServer(loader);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

const SNAP = { meta: { prefix: 'demo', count: 1 }, issues: [{ id: 'demo-1' }], edges: [] };

test('GET /api/snapshot returns the snapshot', async () => {
  const { base, close } = await start(async () => SNAP);
  try {
    const res = await fetch(`${base}/api/snapshot`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.meta.prefix, 'demo');
    assert.equal(body.issues.length, 1);
  } finally {
    await close();
  }
});

test('the snapshot is loaded once and cached', async () => {
  let calls = 0;
  const { base, close } = await start(async () => {
    calls += 1;
    return SNAP;
  });
  try {
    await fetch(`${base}/api/snapshot`);
    await fetch(`${base}/api/snapshot`);
    assert.equal(calls, 1);
  } finally {
    await close();
  }
});

test('POST /api/refresh reloads the snapshot', async () => {
  let calls = 0;
  const { base, close } = await start(async () => {
    calls += 1;
    return SNAP;
  });
  try {
    await fetch(`${base}/api/snapshot`);
    const res = await fetch(`${base}/api/refresh`, { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
  } finally {
    await close();
  }
});

test('a loader failure returns 500 with the message, not an empty snapshot', async () => {
  const { base, close } = await start(async () => {
    throw new Error('bd export failed: database is locked');
  });
  try {
    const res = await fetch(`${base}/api/snapshot`);
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /database is locked/);
  } finally {
    await close();
  }
});

// Uses node:http rather than fetch: Host is a forbidden header name in the
// fetch spec, so undici will not send an override and the test would pass for
// the wrong reason.
test('a non-loopback Host header is rejected', async () => {
  const { server, close } = await start(async () => SNAP);
  try {
    const { port } = server.address();
    const status = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/snapshot', method: 'GET',
          headers: { Host: 'evil.example.com' } },
        (res) => { res.resume(); resolve(res.statusCode); }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  } finally {
    await close();
  }
});

test('unknown paths return 404', async () => {
  const { base, close } = await start(async () => SNAP);
  try {
    const res = await fetch(`${base}/nope.txt`);
    assert.equal(res.status, 404);
  } finally {
    await close();
  }
});

test('path traversal cannot escape the public directory', async () => {
  const { base, close } = await start(async () => SNAP);
  try {
    const res = await fetch(`${base}/../../package.json`);
    assert.ok(res.status === 404 || res.status === 400);
  } finally {
    await close();
  }
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/server.test.js`
Expected: FAIL, cannot find module `../server/server.js`

- [ ] **Step 3: Implement**

```js
// server/server.js
import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function isLoopbackHost(req) {
  const host = req.headers.host;
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), TYPES['.json']);
}

async function serveFile(res, filePath) {
  try {
    const data = await fs.readFile(filePath);
    send(res, 200, data, TYPES[path.extname(filePath)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found');
  }
}

export function createServer(loadSnapshot) {
  let cached = null;

  async function snapshot({ force = false } = {}) {
    if (force || !cached) cached = await loadSnapshot();
    return cached;
  }

  return http.createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req)) {
        return send(res, 403, 'Forbidden');
      }

      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname;

      if (p === '/api/snapshot' && req.method === 'GET') {
        return sendJson(res, 200, await snapshot());
      }

      if (p === '/api/refresh' && req.method === 'POST') {
        return sendJson(res, 200, await snapshot({ force: true }));
      }

      if (req.method === 'GET') {
        const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
        const target = path.resolve(PUBLIC_DIR, rel);
        if (!target.startsWith(PUBLIC_DIR + path.sep)) {
          return send(res, 404, 'Not found');
        }
        return serveFile(res, target);
      }

      send(res, 404, 'Not found');
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message });
    }
  });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/server.test.js`
Expected: PASS, 7 tests

- [ ] **Step 5: Commit**

```bash
git add server/server.js tests/server.test.js
git commit -m "feat: serve the snapshot over loopback-only http"
```

---

## Task 7: The CLI entry point

**Files:**
- Create: `bin/bdv`
- Create: `server/lib/args.js`
- Test: `tests/args.test.js`

- [ ] **Step 1: Write the failing test for argument parsing**

```js
// tests/args.test.js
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
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/args.test.js`
Expected: FAIL, cannot find module `../server/lib/args.js`

- [ ] **Step 3: Implement the parser**

```js
// server/lib/args.js
export function parseArgs(argv) {
  const out = { path: undefined, port: undefined, open: true, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      out.help = true;
    } else if (a === '--no-open') {
      out.open = false;
    } else if (a === '--json') {
      out.json = true;
      out.open = false;
    } else if (a === '--port') {
      const v = Number(argv[i + 1]);
      if (!argv[i + 1] || Number.isNaN(v)) throw new Error('--port requires a number');
      out.port = v;
      i += 1;
    } else if (a.startsWith('-')) {
      throw new Error(`unknown option: ${a}`);
    } else if (out.path === undefined) {
      out.path = a;
    } else {
      throw new Error(`unexpected argument: ${a}`);
    }
  }
  return out;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/args.test.js`
Expected: PASS, 8 tests

- [ ] **Step 5: Write the CLI entry**

```js
#!/usr/bin/env node
// bin/bdv
import { spawn } from 'node:child_process';
import { parseArgs } from '../server/lib/args.js';
import { resolveProject } from '../server/lib/resolve.js';
import { runBd } from '../server/lib/bd.js';
import { buildSnapshot } from '../server/lib/snapshot.js';
import { createServer } from '../server/server.js';
import { findFreePort } from '../server/lib/net.js';

const USAGE = `bdv - read-only viewer for beads issue databases

Usage:
  bdv [path]        view the beads for path (default: current directory)
  bdv --port N      listen on N instead of finding a free port
  bdv --no-open     do not open a browser
  bdv --json        print the snapshot to stdout and exit
  bdv --help        show this message

Environment:
  BEADS_DIR   path to a .beads directory, used when no path argument is given
  BD_BIN      path to the bd binary (default: the first bd on PATH)
`;

function fail(message, hint) {
  console.error(message);
  if (hint) console.error(`Hint: ${hint}`);
  process.exit(1);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    fail(err.message, 'run bdv --help');
  }

  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }

  let project;
  try {
    project = await resolveProject({ arg: args.path });
  } catch (err) {
    if (err.code === 'no_beads_directory') {
      fail(`${err.message}\nSearched from: ${err.searchedFrom}`, err.hint);
    }
    if (err.cause && err.cause.code === 'ENOENT') {
      fail('bd was not found on PATH.', 'install bd, or set BD_BIN to its full path');
    }
    fail(err.message);
  }

  const loadSnapshot = async () => {
    const jsonl = await runBd(['export'], { dir: project.dir });
    return buildSnapshot(jsonl, {
      prefix: project.prefix,
      path: project.path,
      databasePath: project.databasePath,
      dir: project.dir,
    });
  };

  if (args.json) {
    process.stdout.write(JSON.stringify(await loadSnapshot(), null, 2) + '\n');
    return;
  }

  const port = args.port || (await findFreePort(4400));
  const server = createServer(loadSnapshot);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      fail(`port ${port} is already in use`, 'omit --port to pick a free one automatically');
    }
    fail(`failed to listen: ${err.message}`);
  });

  server.listen(port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${port}`;
    console.log(`beads-viewer  ${project.prefix || '(no prefix)'}  ${project.path}`);
    console.log(`listening on ${url}`);
    if (args.open) {
      const opener =
        process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
      spawn(opener, [url], { stdio: 'ignore', detached: true }).unref();
    }
  });
}

main().catch((err) => fail(err.stack || err.message));
```

- [ ] **Step 6: Make it executable**

Run: `chmod +x bin/bdv`
Expected: no output, exit 0

- [ ] **Step 7: Verify the help path works with no database involved**

Run: `./bin/bdv --help`
Expected: the usage text, exit 0

- [ ] **Step 8: Verify the missing-database path**

Run: `cd /tmp && /path/to/beads-viewer/bin/bdv --json; echo "exit=$?"`
Expected: `cannot use -C directory "/private/tmp": no beads project found`, a
`Searched from: /private/tmp` line, a `Hint:` line, and `exit=1`

Corrected after implementation. bd reports a missing workspace two ways: without
`-C` it prints `{error: <code>, message, hint}` to **stdout**, and with `-C` it
prints `{error: <prose sentence>}` to **stderr** with neither message nor hint.
Task 4 originally handled only the first, so the raw JSON leaked to the terminal
on this route. `normaliseMissingWorkspace` in `resolve.js` now folds both shapes
into one and supplies a hint when bd omits it.

- [ ] **Step 9: Verify against a real database**

Run: `./bin/bdv --json /path/to/your/project | head -20`
Expected: JSON beginning with a `meta` object whose `prefix` matches your project and whose `count` is your issue count

- [ ] **Step 10: Commit**

```bash
git add bin/bdv server/lib/args.js tests/args.test.js
git commit -m "feat: add the bdv command line entry point"
```

---

## Task 8: The triage view

Three bands over one card component. No framework, no build.

**Files:**
- Create: `public/index.html`
- Create: `public/style.css`
- Create: `public/app.js`

- [ ] **Step 1: Create `public/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>beads</title>
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body>
    <header>
      <h1 id="project">beads</h1>
      <div class="spacer"></div>
      <span id="counts" class="muted"></span>
      <button id="refresh">Refresh</button>
    </header>
    <div id="banner" hidden></div>
    <main id="content"><p class="muted">Loading…</p></main>
    <aside id="detail" hidden></aside>
    <script type="module" src="/app.js"></script>
  </body>
</html>
```

- [ ] **Step 2: Create `public/style.css`**

```css
:root {
  --bg: #14161a;
  --panel: #1c2027;
  --line: #2c323c;
  --fg: #e6e8eb;
  --muted: #8b939f;
  --p0: #f2545b;
  --p1: #f2994a;
  --p2: #4a9df2;
  --ok: #4caf7d;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif;
}
header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
  position: sticky;
  top: 0;
  background: var(--bg);
}
h1 { font-size: 15px; margin: 0; font-weight: 600; }
.spacer { flex: 1; }
.muted { color: var(--muted); }
button {
  background: var(--panel);
  color: var(--fg);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 5px 12px;
  cursor: pointer;
  font: inherit;
}
button:hover { border-color: var(--muted); }
#banner {
  padding: 10px 20px;
  background: #3a2224;
  border-bottom: 1px solid var(--p0);
  white-space: pre-wrap;
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
main { padding: 20px; display: grid; gap: 28px; max-width: 1100px; }
section h2 {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  margin: 0 0 10px;
}
.card {
  border: 1px solid var(--line);
  border-left: 3px solid var(--line);
  border-radius: 6px;
  padding: 10px 14px;
  margin-bottom: 8px;
  background: var(--panel);
  cursor: pointer;
}
.card:hover { border-color: var(--muted); }
.card.p0 { border-left-color: var(--p0); }
.card.p1 { border-left-color: var(--p1); }
.card.p2 { border-left-color: var(--p2); }
.card .id { font-family: ui-monospace, monospace; color: var(--muted); margin-right: 8px; }
.card .meta { color: var(--muted); font-size: 12px; margin-top: 4px; }
.chip {
  display: inline-block;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 0 7px;
  margin-right: 4px;
  font-size: 11px;
}
#detail {
  position: fixed;
  top: 0;
  right: 0;
  width: min(560px, 92vw);
  height: 100vh;
  overflow: auto;
  background: var(--panel);
  border-left: 1px solid var(--line);
  padding: 20px;
}
#detail pre { white-space: pre-wrap; word-wrap: break-word; font-size: 12px; }
#detail h2 { margin-top: 0; font-size: 16px; }
```

- [ ] **Step 3: Create `public/app.js`**

```js
const $ = (sel) => document.querySelector(sel);

let snapshot = null;

function daysSince(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

function card(issue) {
  const el = document.createElement('div');
  el.className = `card p${issue.priority ?? 3}`;
  const age = daysSince(issue.updated_at);
  const labels = (issue.labels || []).map((l) => `<span class="chip">${l}</span>`).join('');
  const blocked = issue.blockedBy?.length
    ? ` · blocked by ${issue.blockedBy.map((b) => `${b.id} (${b.status})`).join(', ')}`
    : '';
  el.innerHTML = `
    <div><span class="id">${issue.id}</span>${escapeHtml(issue.title || '')}</div>
    <div class="meta">P${issue.priority ?? '?'} · ${issue.issue_type || 'task'}${
      issue.owner ? ` · ${escapeHtml(issue.owner)}` : ''
    }${age === null ? '' : ` · ${age}d`}${blocked} ${labels}</div>`;
  el.addEventListener('click', () => showDetail(issue));
  return el;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function section(title, issues) {
  const s = document.createElement('section');
  const h = document.createElement('h2');
  h.textContent = `${title} (${issues.length})`;
  s.append(h);
  if (!issues.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Nothing here.';
    s.append(p);
  }
  const byPriority = [...issues].sort(
    (a, b) => (a.priority ?? 9) - (b.priority ?? 9) ||
      new Date(a.updated_at || 0) - new Date(b.updated_at || 0)
  );
  for (const i of byPriority) s.append(card(i));
  return s;
}

function showDetail(issue) {
  const d = $('#detail');
  const deps = (issue.dependencies || [])
    .map((x) => `${x.type} → ${x.depends_on_id}`)
    .join('\n') || 'none';
  d.innerHTML = `
    <button id="close">Close</button>
    <h2>${escapeHtml(issue.title || '')}</h2>
    <p class="muted">${issue.id} · ${issue.status} · P${issue.priority ?? '?'} · ${
      issue.issue_type || 'task'
    }${issue.owner ? ` · ${escapeHtml(issue.owner)}` : ''}</p>
    ${sectionText('Description', issue.description)}
    ${sectionText('Design', issue.design)}
    ${sectionText('Acceptance criteria', issue.acceptance_criteria)}
    ${sectionText('Notes', issue.notes)}
    ${sectionText('Dependencies', deps)}
    ${sectionText('Created', issue.created_at)}
    ${sectionText('Updated', issue.updated_at)}`;
  d.hidden = false;
  $('#close').addEventListener('click', () => { d.hidden = true; });
}

function sectionText(label, body) {
  if (!body) return '';
  return `<h3>${label}</h3><pre>${escapeHtml(body)}</pre>`;
}

function render() {
  const { meta, issues } = snapshot;
  document.title = `beads · ${meta.prefix || 'unknown'}`;
  $('#project').textContent = `${meta.prefix || '(no prefix)'} · ${meta.path || ''}`;
  $('#counts').textContent = `${meta.count} issues · ${meta.readyCount} ready`;

  if (meta.skipped) {
    $('#banner').hidden = false;
    $('#banner').textContent =
      `${meta.skipped} record(s) could not be parsed and were skipped (lines: ${
        (meta.skippedLines || []).join(', ')})`;
  }

  // Bands are mutually exclusive and evaluated in this order, so a deferred
  // issue that also has blockers appears once, under Deferred.
  const open = issues.filter((i) => i.status !== 'closed');
  const ready = open.filter((i) => i.ready);
  const deferred = open.filter((i) => !i.ready && i.defer_until);
  const blocked = open.filter((i) => !i.ready && !i.defer_until && i.blockedBy?.length);
  const placed = new Set([...ready, ...deferred, ...blocked]);
  const other = open.filter((i) => !placed.has(i));

  const main = $('#content');
  main.innerHTML = '';
  main.append(section('Ready', ready));
  main.append(section('Blocked', blocked));
  main.append(section('Deferred', deferred));
  main.append(section('Other open', other));
}

async function load(force = false) {
  try {
    const res = force
      ? await fetch('/api/refresh', { method: 'POST' })
      : await fetch('/api/snapshot');
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || 'request failed');
    }
    snapshot = await res.json();
    $('#banner').hidden = true;
    render();
  } catch (err) {
    $('#banner').hidden = false;
    $('#banner').textContent = `Could not load issues: ${err.message}`;
    $('#content').innerHTML = '';
  }
}

$('#refresh').addEventListener('click', () => load(true));
load();
```

- [ ] **Step 4: Verify against the real database**

Run: `./bin/bdv --no-open /path/to/your/project`

Then in another terminal, with the port from the startup line:

Run: `curl -s http://127.0.0.1:<port>/api/snapshot | head -c 200`
Expected: JSON starting with `{"meta":{"prefix":"<your-prefix>"`

Open the URL in a browser. Expected: the header reads your project's prefix, the counts match `bd list`, the Ready band matches `bd ready`, and clicking a card opens the detail panel. Stop the server with Ctrl-C.

- [ ] **Step 5: Commit**

```bash
git add public/
git commit -m "feat: add the triage view"
```

---

## Task 9: Install script

**Files:**
- Create: `install.sh`

- [ ] **Step 1: Write it**

Mirrors that sibling tool's `install.sh`, including its refusal to clobber a non-symlink.

```bash
#!/usr/bin/env bash
set -euo pipefail
REPO="$(cd "$(dirname "$0")" && pwd)"

link() {
  local dest="$1"
  local src="$2"
  if [ -e "$dest" ] && [ ! -L "$dest" ]; then
    echo "Refusing to overwrite non-symlink at $dest" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$dest")"
  ln -sfn "$src" "$dest"
  echo "Linked $dest -> $src"
}

link "$HOME/.local/bin/bdv" "$REPO/bin/bdv"
link "$HOME/.claude/skills/beads-viewer" "$REPO"

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "Note: $HOME/.local/bin is not on your PATH." >&2 ;;
esac
```

- [ ] **Step 2: Make it executable**

Run: `chmod +x install.sh`
Expected: no output, exit 0

- [ ] **Step 3: Run it**

Run: `./install.sh`
Expected: two `Linked` lines, exit 0

- [ ] **Step 4: Verify it works from an unrelated directory**

Run: `cd /path/to/your/project && bdv --json | head -5`
Expected: JSON whose `meta.prefix` is your project's prefix, proving resolution from cwd works through the installed symlink

- [ ] **Step 5: Commit**

```bash
git add install.sh
git commit -m "feat: add install script"
```

---

## Task 10: Integration test against a real database

This is the test that catches bd changing its readiness semantics. It is opt-in because it needs a real database.

**Files:**
- Create: `tests/integration/ready.test.js`

- [ ] **Step 1: Write it**

```js
// tests/integration/ready.test.js
// Opt-in: BDV_INTEGRATION=1 node --test tests/integration/
// Set BDV_TEST_PROJECT to a directory containing a .beads database.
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
```

- [ ] **Step 2: Run it against the reference database**

Run:
```bash
BDV_INTEGRATION=1 BDV_TEST_PROJECT=/path/to/your/project node --test tests/integration/
```
Expected: PASS, 1 test

- [ ] **Step 3: Confirm it skips by default**

Run: `node --test tests/integration/`
Expected: 1 test skipped, exit 0

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: all tests pass across net, bd, resolve, snapshot, server, and args

- [ ] **Step 5: Commit**

```bash
git add tests/integration/ready.test.js
git commit -m "test: pin readiness semantics against a real bd database"
```

---

## Done when

- `npm test` passes
- `bdv` launched from any directory with a `.beads` database shows that project's issues
- `bdv` in a directory without one exits 1 with bd's own message and hint
- `bdv --json` prints the full snapshot including dependency edges
- The triage view renders Ready, Blocked, Deferred and Other open, and the detail panel opens

## Next plans

- Archive search across all records, with filter chips
- Dependency graph with vendored d3-force
- Status board

The board and search views read the snapshot that already exists after this plan, so neither needs server changes.
