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
