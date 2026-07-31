# beads-viewer

A read-only web viewer for [beads](https://github.com/gastownhall/beads) issue databases.

It lives in its own repository but is launched from whatever project you want to look at, and it
shows *that* project's beads. No per-project install, no config file, no copy of the tool in every
repo.

```bash
cd ~/some/project && bdv
```

## Why

`bd` is a good tracker and an awkward reading surface. Two things are hard from a terminal:
seeing the dependency graph as a shape rather than a tree printout, and searching the closed
archive, which is where the reasoning behind past decisions actually lives.

Other web viewers for beads resolve their data source from `process.cwd()` and are started from
their own clone, so they show their own repo's issues rather than yours. Pointing one at a real
project means running its backend from that project's directory or forking it.

This one asks `bd` where it is instead of guessing.

## Install

Requires Node 20+ and `bd` on your `PATH`. Nothing else. No npm dependencies, no build step.

```bash
git clone https://github.com/freeup86/beads-viewer.git
cd beads-viewer
./install.sh
```

`install.sh` symlinks `bin/bdv` into `~/.local/bin` and the repository into `~/.claude/skills`.
It refuses to overwrite anything that isn't already a symlink.

## Usage

```
bdv [path]        view the beads for path (default: current directory)
bdv --port N      listen on N instead of finding a free port
bdv --no-open     start the server without opening a browser
bdv --json        print the snapshot to stdout and exit
bdv --help        show usage
```

Environment:

- `BEADS_DIR` — path to a `.beads` directory, used when no path argument is given
- `BD_BIN` — path to the `bd` binary, useful when more than one is on `PATH`

`bdv --json` prints every issue plus the full dependency edge list in one call, which is otherwise
an N+1 loop over `bd show`. That makes it a reasonable data source for agents and scripts.

## How it finds your issues

Resolution is delegated to `bd` rather than reimplemented, so it cannot drift as `bd` changes.
The viewer runs `bd -C <dir> where --json` and uses whatever it gets back. Precedence:

1. An explicit path argument
2. `BEADS_DIR`
3. The current working directory, with `bd`'s normal walk-up

Data comes from a single `bd export`, which returns every issue with its dependencies, labels, and
comments inline. That whole snapshot is served from one endpoint and filtered client-side, which is
why the server is under 200 lines. Refresh re-runs the export.

Memories from `bd remember` are excluded, since `bd export` omits them by default. They hold agent
context that doesn't belong in an issue viewer.

## What it shows

**Triage** (default): Ready, Blocked, Deferred, and Other open. Blocked rows name their blockers
and those blockers' status, so the view says what to clear rather than only marking a row red.
Clicking any card opens a panel with the full description, design, acceptance criteria, notes, and
dependency chain.

Ready is computed as: status `open`, no `defer_until`, and every `blocks`-type dependency resolved
to a `closed` issue. An opt-in integration test asserts this reproduces `bd ready` exactly against
a real database.

**Search**: full-text across every record including the closed archive, with facet chips for status,
type, priority, owner and label.

**Graph**: the connected subgraph laid out by component, largest first. Only nodes that actually
have a dependency are drawn. Edge-type toggles, since `blocks` and `parent-child` answer different
questions.

## Read-only, on purpose

The viewer never writes. Every mutation stays in the `bd` CLI. Beads databases are commonly written
by agents while you're looking at them, and a browser tab is a bad place to introduce write
conflicts with the tracker you run your work from.

The server binds to `127.0.0.1` only and rejects non-loopback `Host` headers, because it serves
full issue descriptions and comments.

## Tests

```bash
npm test                 # unit tests, no database required
npm run test:integration # opt-in, needs a real .beads database
```

The integration test recomputes the ready set from `bd export` and compares it against
`bd ready --json`. It's the test that catches `bd` changing its readiness semantics.

Point it at a specific project:

```bash
BDV_INTEGRATION=1 BDV_TEST_PROJECT=/path/to/project node --test tests/integration/
```

## Notes on bd

Measured against bd 1.0.5 with the embedded Dolt backend. Worth knowing if you build on `bd`
yourself:

- `bd export` writes complete JSONL to stdout, dependencies inline. It reads the database, not the
  `.beads/issues.jsonl` file.
- `.beads/issues.jsonl` lags the database and is not a reliable source.
- `bd export` output exceeds Node's default `execFile` `maxBuffer` of 1,048,576 bytes on any
  non-trivial database. Set it explicitly or your output is truncated.
- `bd sql` is unavailable in embedded Dolt mode.
- `bd where --json` reports a missing workspace two different ways. Without `-C` it prints
  `{error: <code>, message, hint}` to stdout; with `-C` it prints `{error: <prose sentence>}` to
  stderr with neither message nor hint. Both exit 1.

One thing about the shape of the data, which changed this tool's design: on a mature database,
dependency structure is overwhelmingly a record of *finished* work. On the 567-issue database used
to build this, only 156 nodes had any edge at all, and 154 of those 156 were closed. Scoping a
dependency graph to open work produced 8 nodes and 0 edges. If you are building a graph view, draw
the connected subgraph rather than the open one, and let triage answer "what's next".

`docs/superpowers/` holds the design spec and the implementation plans, including the reasoning
behind these choices and the measurement that overturned the original graph design.

## License

MIT. See [LICENSE](LICENSE).
