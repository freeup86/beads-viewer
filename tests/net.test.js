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
