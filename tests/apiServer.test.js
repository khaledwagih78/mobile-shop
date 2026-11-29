import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { createApiServer } from '../electron/apiServer.cjs';

// Low-level request helper: fetch (undici) forbids overriding the Host header,
// so these use node:http where we can set it and observe raw status codes.
const rawRequest = ({ port, path = '/v1/ping', method = 'GET', headers = {}, body }) =>
  new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on('error', () => resolve({ status: 'error' }));
    if (body) req.write(body);
    req.end();
  });

// A stub handle that echoes what the transport parsed, so we test ONLY the
// transport layer (host check, body cap, bearer parsing, JSON errors, codes).
const echo = async (req) => {
  if (req.path === '/boom') { const e = new Error('x'); e.code = 'TIMEOUT'; throw e; }
  return { status: 200, body: { ok: true, data: req } };
};

let srv; let base; let port;
beforeAll(async () => {
  srv = createApiServer({ handle: echo });
  ({ port } = await srv.start(0)); // ephemeral
  base = `http://127.0.0.1:${port}`;
});
afterAll(async () => { await srv.stop(); });

describe('apiServer transport', () => {
  it('serves a GET and passes method/path/query/token to handle', async () => {
    const r = await fetch(`${base}/v1/items?q=abc`, { headers: { authorization: 'Bearer TOK123' } });
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.data).toMatchObject({ method: 'GET', path: '/v1/items', query: { q: 'abc' }, token: 'TOK123' });
  });

  it('reads the x-api-key header when no bearer is present', async () => {
    const r = await fetch(`${base}/v1/ping`, { headers: { 'x-api-key': 'KEYABC' } });
    const j = await r.json();
    expect(j.data.token).toBe('KEYABC');
  });

  it('rejects a foreign Host header with 403', async () => {
    const r = await rawRequest({ port, headers: { Host: 'evil.example.com' } });
    expect(r.status).toBe(403);
  });

  it('400 on malformed JSON body', async () => {
    const r = await fetch(`${base}/v1/ping`, { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('bad_json');
  });

  it('413 when the body exceeds the limit', async () => {
    const body = JSON.stringify({ big: 'x'.repeat(300 * 1024) });
    const r = await rawRequest({ port, method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(r.status).toBe(413);
  });

  it('maps a handle error code to its HTTP status (504)', async () => {
    const r = await fetch(`${base}/boom`);
    expect(r.status).toBe(504);
    expect((await r.json()).error).toBe('timeout');
  });

  it('sends no CORS header and marks responses no-store', async () => {
    const r = await fetch(`${base}/v1/ping`, { headers: { 'x-api-key': 'k' } });
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
