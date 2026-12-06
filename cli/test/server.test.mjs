import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer, listen, HEALTH_PATH, KEYS_PATH } from '../lib/server.mjs';

describe('static server', () => {
  let tmp, dist, server, port;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sketcher-test-'));
    dist = path.join(tmp, 'dist');
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>Sketcher</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'console.info(1)');
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc.css'), 'body{}');
    fs.writeFileSync(path.join(dist, 'favicon.svg'), '<svg/>');
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'outside dist');
    server = createServer({ distDir: dist, version: '9.8.7' });
    port = await listen(server, 0);
  });

  after(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // fetch() normalises "..", so traversal checks use a raw request
  const raw = rawPath => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: rawPath }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });

  it('serves index.html at / without caching', async () => {
    const res = await raw('/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^text\/html/);
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.match(res.body, /<title>Sketcher<\/title>/);
  });

  it('serves hashed assets with their MIME type and a long cache', async () => {
    const js = await raw('/assets/index-abc.js');
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /^text\/javascript/);
    assert.match(js.headers['cache-control'], /immutable/);
    const css = await raw('/assets/index-abc.css');
    assert.match(css.headers['content-type'], /^text\/css/);
    const svg = await raw('/favicon.svg');
    assert.equal(svg.headers['content-type'], 'image/svg+xml');
  });

  it('answers client-side routes with index.html', async () => {
    const res = await raw('/about');
    assert.equal(res.status, 200);
    assert.match(res.body, /<title>Sketcher<\/title>/);
  });

  it('returns 404 for a missing file that has an extension', async () => {
    const res = await raw('/assets/missing.js');
    assert.equal(res.status, 404);
  });

  it('refuses paths outside the dist directory', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) {
      const res = await raw(p);
      assert.notEqual(res.body, 'outside dist', p);
      assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
    }
  });

  it('reports its version on the health endpoint', async () => {
    const res = await raw(HEALTH_PATH);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { app: 'sketcher', version: '9.8.7' });
  });

  it('rejects methods other than GET and HEAD', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' });
    assert.equal(res.status, 405);
  });
});

describe('API keys endpoint', () => {
  let tmp, keysFile, server, port, base;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sketcher-keys-'));
    fs.mkdirSync(path.join(tmp, 'dist'));
    fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<!doctype html>');
    keysFile = path.join(tmp, 'data', 'keys.json');
    server = createServer({ distDir: path.join(tmp, 'dist'), version: '1.0.0', keysFile });
    port = await listen(server, 0);
    base = `http://127.0.0.1:${port}${KEYS_PATH}`;
  });

  after(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const put = (body, headers = {}) =>
    fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('returns no keys before any are saved', async () => {
    const res = await fetch(base);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {});
  });

  it('saves keys to an owner-only file and returns them', async () => {
    const res = await put({ geminiApiKey: ' g1 ', claudeApiKey: 'c1', theme: 'dark', bogusApiKey: 42 });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { geminiApiKey: 'g1', claudeApiKey: 'c1' });
    assert.equal(fs.statSync(keysFile).mode & 0o777, 0o600);
    assert.deepEqual(await (await fetch(base)).json(), { geminiApiKey: 'g1', claudeApiKey: 'c1' });
  });

  it('refuses requests from other sites', async () => {
    assert.equal((await fetch(base, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await put({ geminiApiKey: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  });

  it('refuses a foreign Host header (DNS rebinding)', async () => {
    const status = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: KEYS_PATH, headers: { Host: 'evil.example' } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, 403);
  });

  it('only accepts a JSON object as JSON', async () => {
    const plain = await fetch(base, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(plain.status, 415);
    assert.equal((await put(['x'])).status, 400);
  });

  it('answers 404 when the server has no keys file', async () => {
    const bare = createServer({ distDir: path.join(tmp, 'dist'), version: '1.0.0' });
    const barePort = await listen(bare, 0);
    try {
      assert.equal((await fetch(`http://127.0.0.1:${barePort}${KEYS_PATH}`)).status, 404);
    } finally {
      bare.close();
    }
  });
});
