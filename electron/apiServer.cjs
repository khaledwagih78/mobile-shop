// ---------- local HTTP bridge for the integration API ----------
// Deliberately Electron-free so it can be unit-tested on an ephemeral port.
// It owns ONLY transport concerns (listen, parse, security headers, limits);
// all auth/routing/projection live in the pure core (src/api.js), reached
// through the injected async `handle(req) -> { status, body }`.
//
// Security posture (loopback integration, not a public server):
//  - binds 127.0.0.1 only;
//  - rejects requests whose Host header is not localhost/127.0.0.1;
//  - sends NO CORS headers (browsers can't call it cross-origin — by design);
//  - caps the request body; responses are no-store JSON.
const http = require('http');

const BODY_LIMIT = 256 * 1024; // 256 KB

function bearer(h) {
  if (!h) return '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h));
  return m ? m[1].trim() : '';
}

function send(res, status, body) {
  if (res.writableEnded) return;
  const s = JSON.stringify(body == null ? { ok: false } : body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(s),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(s);
}

function createApiServer({ handle }) {
  if (typeof handle !== 'function') throw new Error('createApiServer requires a handle(req) function');
  let server = null;

  const listener = (req, res) => {
    const host = String(req.headers.host || '').split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost') {
      send(res, 403, { ok: false, error: 'forbidden', message: 'host not allowed' });
      req.destroy();
      return;
    }

    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      if (over) return; // keep draining the socket, but stop buffering
      size += c.length;
      if (size > BODY_LIMIT) {
        over = true;
        send(res, 413, { ok: false, error: 'payload_too_large' });
        return;
      }
      chunks.push(c);
    });

    req.on('end', async () => {
      if (res.writableEnded) return;
      let url;
      try { url = new URL(req.url, 'http://localhost'); } catch { send(res, 400, { ok: false, error: 'bad_request' }); return; }
      const query = Object.fromEntries(url.searchParams.entries());
      const token = bearer(req.headers.authorization) || String(req.headers['x-api-key'] || '');

      let body;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw) {
        try { body = JSON.parse(raw); } catch { send(res, 400, { ok: false, error: 'bad_json', message: 'جسم الطلب ليس JSON صالحاً' }); return; }
      }

      try {
        const out = await handle({
          method: String(req.method || 'GET').toUpperCase(),
          path: url.pathname, query, body, token, headers: req.headers,
        });
        send(res, (out && out.status) || 200, out && out.body);
      } catch (e) {
        const code = e && e.code;
        if (code === 'NO_WINDOW') send(res, 503, { ok: false, error: 'unavailable', message: 'التطبيق غير جاهز' });
        else if (code === 'TIMEOUT') send(res, 504, { ok: false, error: 'timeout', message: 'انتهت مهلة المعالجة' });
        else send(res, 500, { ok: false, error: 'server_error' });
      }
    });

    req.on('error', () => { try { send(res, 400, { ok: false, error: 'bad_request' }); } catch { /* ignore */ } });
  };

  return {
    start(port) {
      return new Promise((resolve, reject) => {
        if (server) { resolve({ port: server.address().port }); return; }
        const s = http.createServer(listener);
        s.on('error', (e) => { server = null; reject(e); });
        s.listen(port, '127.0.0.1', () => { server = s; resolve({ port: s.address().port }); });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (!server) { resolve(); return; }
        const s = server; server = null;
        s.close(() => resolve());
      });
    },
    get running() { return !!server; },
    get port() { return server ? server.address().port : null; },
  };
}

module.exports = { createApiServer, BODY_LIMIT };
