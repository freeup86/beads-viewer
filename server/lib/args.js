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
