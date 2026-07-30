import { execFile } from 'node:child_process';

// Measured: `bd export` on a 565-issue database is 1,329,062 bytes, which
// already exceeds Node's 1,048,576 default. 64MB is ~48x current size.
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
