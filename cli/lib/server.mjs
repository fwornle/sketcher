// Static server for the built web app: localhost only, SPA fallback, health and API-key endpoints.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export const HEALTH_PATH = '/__sketcher/health';
/** GET returns the stored API keys, PUT replaces them; kept in the data directory so updates keep them. */
export const KEYS_PATH = '/__sketcher/keys';

const KEY_NAME = /^[a-z][A-Za-z0-9]{0,40}ApiKey$/;
const MAX_KEYS_BODY = 16 * 1024;

/**
 * Create (not start) the server.
 * @param {{distDir: string, version: string, keysFile?: string}} options
 *   keysFile: where API keys are stored; without it the keys endpoint answers 404.
 */
export function createServer({ distDir, version, keysFile }) {
  const root = path.resolve(distDir);
  const indexFile = path.join(root, 'index.html');

  return http.createServer((req, res) => {
    if (req.url?.split('?')[0] === KEYS_PATH) {
      handleKeys(req, res, keysFile);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }

    if (pathname === HEALTH_PATH) {
      res.writeHead(200, { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ app: 'sketcher', version }));
      return;
    }

    const filePath = path.join(root, pathname);
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }

    if (isFile(filePath)) {
      send(req, res, filePath, pathname.startsWith('/assets/'));
    } else if (path.extname(pathname) === '') {
      // Client-side routes (/about, ...) are answered by the app itself
      send(req, res, indexFile, false);
    } else {
      res.writeHead(404, { 'Content-Type': MIME_TYPES['.txt'] }).end('Not found');
    }
  });
}

/** Read the stored keys; a missing or unreadable file means none. */
export function readKeys(keysFile) {
  try {
    const keys = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
    return sanitizeKeys(keys) ?? {};
  } catch {
    return {};
  }
}

/** Keep only xxxApiKey string fields; null when the input is not a plain object. */
function sanitizeKeys(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const keys = {};
  for (const [name, value] of Object.entries(input)) {
    if (KEY_NAME.test(name) && typeof value === 'string' && value.trim()) keys[name] = value.trim();
  }
  return keys;
}

/** Only this machine's own page may use the keys endpoint: other sites and DNS rebinding are refused. */
function isLocalRequest(req) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
  if (!local.test(req.headers.host ?? '')) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return local.test(new URL(origin).host) && new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function handleKeys(req, res, keysFile) {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (!keysFile) return json(404, { error: 'not available' });
  if (!isLocalRequest(req)) return json(403, { error: 'forbidden' });

  if (req.method === 'GET') return json(200, readKeys(keysFile));
  if (req.method !== 'PUT') {
    res.writeHead(405, { Allow: 'GET, PUT' }).end();
    return;
  }
  // A JSON content type cannot be sent cross-site without a CORS preflight, which this server never grants
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    return json(415, { error: 'expected application/json' });
  }
  let body = '';
  let tooLarge = false;
  req.setEncoding('utf8');
  req.on('data', chunk => {
    body += chunk;
    if (body.length > MAX_KEYS_BODY) tooLarge = true;
  });
  req.on('end', () => {
    if (tooLarge) return json(413, { error: 'too large' });
    let keys;
    try {
      keys = sanitizeKeys(JSON.parse(body));
    } catch {
      keys = null;
    }
    if (!keys) return json(400, { error: 'expected a JSON object of API keys' });
    try {
      fs.mkdirSync(path.dirname(keysFile), { recursive: true });
      // Owner-only: the file holds secrets
      fs.writeFileSync(keysFile, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
      fs.chmodSync(keysFile, 0o600);
    } catch (err) {
      return json(500, { error: err.message });
    }
    json(200, keys);
  });
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function send(req, res, filePath, immutable) {
  const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  // Hashed bundles never change; index.html must always be re-read to pick up a new build
  const cache = immutable ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

/** Start listening on 127.0.0.1; resolves once bound, rejects on e.g. EADDRINUSE. */
export function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}
