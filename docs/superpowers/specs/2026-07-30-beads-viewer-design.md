# Beads viewer design

Date: 2026-07-30
Status: approved, ready for implementation planning

## Problem

`bd` is a good tracker and a bad reading surface. Two things are hard from the terminal:
seeing the dependency graph as a shape rather than a tree printout, and searching the closed
archive, which is where the reasoning behind past decisions lives.

Existing web viewers for beads resolve their data source from `process.cwd()` and are launched
from their own clone, so they show their own repo's beads rather than the project you care about.
Pointing one at a real project means either running its backend from that project's directory or
forking it.

This tool is read-only, lives in its own repository, and can be launched from any directory to
show that directory's beads.

## Goals

- Launchable from any project directory, showing that project's beads
- Read-only. Every write stays in the `bd` CLI and agent sessions
- No build step, no npm runtime dependencies, no install ritual beyond one symlink. The single
  exception is d3-force, vendored as one checked-in file rather than installed
- Four views: triage, dependency graph, archive search, status board

## Non-goals

- Any mutation of beads data
- An in-UI project switcher, multi-project aggregation, or auth
- Live file watching and push updates (see "Refresh" for why)
- Standalone HTML export. `bd graph --html` already covers the narrow version of this

## Verified facts about bd

Established by direct measurement against bd 1.0.5 (Homebrew, embedded Dolt backend) on
2026-07-30, using a real 565-issue database. Re-verify if bd's major version moves.

**`bd export` writes complete JSONL to stdout.** 565 records in about 0.5s. Each record carries
its dependencies, labels, and comments inline. It reads from the database, not from the
`.beads/issues.jsonl` export file. Memories from `bd remember` are excluded by default, which is
what we want, since those hold agent context that does not belong in an issue viewer.

**`.beads/issues.jsonl` is not a trustworthy source.** On the reference database it held 565
records against the database's 562, and its `export-state.json` was last written in June against
an issue count of 415. It is an export artifact that lags. Use `bd export` instead.

**`bd sql` is unavailable.** It refuses to run against an embedded Dolt backend, which is the
default. Any design that assumed direct SQL access is not viable.

**Dependency edges arrive with the export.** 144 edges on the reference database: 83 `blocks`,
45 `parent-child`, 10 `discovered-from`, 6 `relates-to`. Each edge is shaped
`{issue_id, depends_on_id, type, created_at, created_by, metadata}`. There is no need to call
`bd show` per issue to reconstruct the graph, which is what makes other viewers slow and edgeless.

**`bd -C <dir>` is a global flag** that changes directory before running, like `git -C`.
**`bd where --json`** returns `{path, prefix, database_path, schema_version}`. Together these mean
the viewer never has to reimplement or emulate bd's workspace discovery.

**`BEADS_DIR`** is bd's own environment variable for pointing at a `.beads` directory.

**Ready-work semantics**, confirmed by reproducing `bd ready --json` exactly (4 of 4, no
divergence in either direction): an issue is ready when its status is `open`, it has no
`defer_until`, and every dependency of type `blocks` points at an issue whose status is `closed`.
Edge types other than `blocks` do not gate readiness.

Reference database composition at time of writing: 565 records, of which 556 closed, 4 open,
2 in progress, 3 deferred. 4 ready, 0 blocked.

## Architecture

Plain Node, `node:http`, no runtime dependencies, no build step. This follows the structure of
a sibling tool built in the same style, which solves the same launch-from-anywhere problem
and is known to work.

### Project resolution

Resolution is delegated to bd so it cannot drift as bd changes. The viewer runs
`bd -C <dir> where --json` and uses the answer. Precedence:

1. Explicit argument: `bdv ~/some/other/repo`
2. `BEADS_DIR`
3. Current working directory, with bd's normal walk-up

The `prefix` from `bd where` becomes the page title, so the project being viewed is always
visible. If bd reports no database, the viewer exits before starting a server or opening a browser.

### Data layer

On boot, run `bd -C <dir> export`, parse the JSONL into an in-memory snapshot of
`{meta, issues, edges}`, and serve the whole snapshot from `GET /api/snapshot` in one response
(roughly 1.3MB on the reference database).

All filtering, searching, and layout happens client-side. There is no pagination, there are no
per-issue endpoints, and there are no query parameters. This is the simplification that read-only
buys, and it is what keeps the server near 200 lines.

### Refresh

A button that re-runs `bd export` and replaces the snapshot.

File watching is deliberately excluded. The only watchable file is `.beads/issues.jsonl`, which is
established above to lag the database, so watching it would be an unreliable trigger for an action
that takes one click.

### Binary resolution

`lib/bd.js` resolves the `bd` binary once at startup, logs which path it used, and honors a
`BD_BIN` override. This matters on machines with more than one bd on PATH, where the viewer could
otherwise silently disagree with the user's terminal.

### Layout

```
beads-viewer/
  bin/bdv                  CLI entry: args, resolve, launch, open browser
  install.sh               symlink to ~/.local/bin and ~/.claude/skills
  server/
    server.js              node:http, static files + /api/snapshot
    lib/resolve.js         project resolution via bd where
    lib/bd.js              subprocess wrapper, BD_BIN override
    lib/snapshot.js        JSONL parse, edge flattening, ready-work computation
    lib/net.js             findFreePort
  public/
    index.html
    app.js                 view router
    views/{triage,graph,search,board}.js
    vendor/d3-force.js     single vendored file, no build
  tests/
  SKILL.md
```

## Views

All four read the same snapshot and share one card component and one detail panel.

### Triage (default)

Three bands: Ready, Blocked, Deferred, using the readiness rule above. Blocked rows name their
blockers and those blockers' current status, so the view answers what to clear rather than only
marking a row red. Cards show id, title, priority, type, owner, days since update, and label
chips. Sorted by priority, then staleness.

On the reference database the Blocked band is currently empty. The logic still needs to be correct
and tested, because that is a property of today's data, not of the tool.

### Dependency graph

Vendored d3-force over SVG. Opens scoped to open issues plus one hop of neighbors, because the
full 565-node graph is unreadable and the scoped one is not. Per-edge-type toggles, since `blocks`
and `parent-child` answer different questions. Node color by status, size by dependent count.
Click opens the detail panel, double-click re-roots the graph on that node, and a control expands
the scope by one more hop.

### Archive search

One input doing client-side token matching across title, description, design, acceptance criteria,
notes, and comments. Filter chips for status, type, priority, label, and owner. Results render as
a table.

This is the view that makes the closed archive reachable. 556 of 565 records are closed, and they
are currently only accessible through `bd search` one query at a time.

### Board

Columns by status, same cards. The closed column caps at the 50 most recent with a show-all
toggle, otherwise it renders 556 cards.

This view is a rearrangement of triage rather than new information. It is the first candidate for
removal if it does not earn its place in use.

### Detail panel

Full body, design, acceptance criteria, notes, comments, labels, timestamps, and the dependency
chain in both directions, with a link to focus that node in the graph.

## Failure modes

Each failure has a distinct behavior. None of them render as an empty backlog.

| Condition | Behavior |
|---|---|
| `bd` not on PATH | Exit 1. Name the binary searched for, mention `BD_BIN` |
| No database at resolved path | Exit 1. Print the resolved path and the `bd init` / `BEADS_DIR` hint |
| `bd export` exits nonzero | Banner carrying the actual stderr |
| Malformed JSONL line | Skip it, count it, banner reports how many were skipped |
| Zero issues | Empty state, visually distinct from the error state above |
| Port busy | `findFreePort` from base 4400 |
| Non-loopback `Host` header | 403 |

The server binds to 127.0.0.1 only. Host header validation matters more here than in a UI tool,
because this serves full issue descriptions and comments, which in real databases contain
production incident detail.

## Testing

`node --test`, no test dependencies.

- `resolve.js`: precedence of argument over `BEADS_DIR` over cwd, the missing-database exit path,
  and that `bd` is actually invoked with `-C`
- `snapshot.js`: parsing, edge flattening, malformed-line skip, empty input
- Ready-work: table-driven across `blocks` vs `parent-child` vs `relates-to`, deferred issues, and
  closed blockers. Seeded with the case verified against `bd ready` on 2026-07-30
- `server.js`: `/api/snapshot` response shape, 403 on a bad Host header, 404 handling
- Fixture: a trimmed 20-issue JSONL checked into `tests/fixtures/`, not the 1.3MB real export

One opt-in integration test recomputes the ready set from `bd export` and compares it against
`bd ready --json` on whatever real database it is pointed at. This is the test that catches bd
changing its readiness semantics.

## Packaging

Requires Node 20 or later and `bd` on PATH. Nothing else.

`install.sh` symlinks `bin/bdv` into `~/.local/bin/bdv` and the repository into
`~/.claude/skills/beads-viewer`. It refuses to overwrite a non-symlink at either destination.

CLI surface:

```
bdv [path]        view the beads for path, defaulting to cwd
bdv --port N      pin the port instead of finding a free one
bdv --no-open     start the server without opening a browser
bdv --json        print the snapshot to stdout and exit
```

`--json` gives agents the full issue set and dependency graph in one call, which is otherwise an
N+1 loop over `bd show`.

## Home

Its own git repository, with its own `.beads` database.
