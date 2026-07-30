import { runBd } from './bd.js';

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// bd reports a missing workspace two different ways, verified against 1.0.5:
//
//   without -C  stdout  {error: "no_beads_directory", message, hint}
//   with -C     stderr  {error: "cannot use -C directory \"...\": no beads
//                        project found"}   (no message, no hint)
//
// The first puts a machine-readable code in `error`; the second puts a prose
// sentence there. Normalise both into one shape so callers see one thing.
function normaliseMissingWorkspace(err) {
  const parsed = safeParse(err.stdout) || safeParse(err.stderr);
  if (!parsed || !parsed.error) return null;
  const isCode = !/\s/.test(parsed.error);
  return {
    code: isCode ? parsed.error : 'no_beads_directory',
    message: parsed.message || (isCode ? 'No beads workspace found' : parsed.error),
    hint: parsed.hint || "run 'bd init' to create a database, or set BEADS_DIR",
  };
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
    // bd exits 1 but still prints structured JSON when there is no workspace.
    // Prefer bd's own message and hint over inventing one.
    const info = normaliseMissingWorkspace(err);
    if (info) {
      const missing = new Error(info.message);
      missing.code = info.code;
      missing.hint = info.hint;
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
