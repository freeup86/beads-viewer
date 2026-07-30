---
name: beads-viewer
description: Open a read-only web view of a project's beads issues, or pull the whole issue graph in one call. Use when the user wants to see, browse, or visually review their beads issues ("show me my issues", "open the beads viewer", "what's ready to work on"), or when you need every issue plus its dependency edges at once instead of looping over `bd show`.
---

# Beads viewer

A read-only viewer for [beads](https://github.com/gastownhall/beads) databases. It resolves the
target workspace by asking `bd`, so it always shows the beads of whatever directory it is run from.

It never writes. All mutations stay in the `bd` CLI.

## Two ways to use it

### 1. Get the whole issue graph in one call

This is the one you want most of the time. It is a single subprocess call instead of an N+1 loop
over `bd show`, and it is the only way to get the full dependency edge list at once.

```bash
bdv --json [path]
```

Returns:

```
{
  "meta":   { prefix, path, databasePath, dir, count, skipped, readyCount, generatedAt },
  "issues": [ { ...bd fields, ready: bool, blockedBy: [{id, status}] } ],
  "edges":  [ { from, to, type } ]
}
```

Notes that matter when you consume this:

- `edges[].type` is one of `blocks`, `parent-child`, `discovered-from`, `relates-to`. Only
  `blocks` gates readiness.
- `ready` is precomputed and reproduces `bd ready` exactly: status `open`, no `defer_until`, and
  every `blocks` dependency closed.
- `blockedBy` lists the unclosed blockers, so you can explain *why* something is blocked without
  a second pass.
- Issues include `description`, `design`, `acceptance_criteria`, `notes`, and `comments`, so you
  rarely need `bd show` afterward.
- Closed issues are included. `bd list` excludes them by default and caps at 50; this does not.

### 2. Open the browser view for the user

```bash
bdv [path]              # picks a free port from 4400 and opens a browser
bdv --no-open [path]    # start it without opening a browser
bdv --port N [path]     # pin the port
```

Do this when the user wants to *look* at their issues. Do not do it to answer a question you
could answer from `--json`.

The server runs in the foreground. Start it only when the user has asked to see the viewer, tell
them the URL, and do not leave it running after they are done.

## Resolving which project

Precedence: an explicit path argument, then `BEADS_DIR`, then the current working directory.
Resolution is delegated to `bd -C <dir> where --json`, so it follows bd's own rules.

If there is no database, `bdv` exits 1 and prints bd's own message and hint. That is a real
answer, not a failure to work around: the directory has no beads workspace.

## When not to use this

- To create, update, or close an issue. Use `bd` directly.
- To answer a question about a single known issue. `bd show <id>` is cheaper.
- To find work by query. `bd ready`, `bd list`, and `bd search` are fine and faster to type.

Reach for `bdv --json` when you need breadth: the dependency graph, the closed archive, or the
full text of many issues at once.
