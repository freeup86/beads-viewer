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
