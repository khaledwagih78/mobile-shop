// ---------- renderer side of the local API bridge ----------
// In the Electron desktop build, the HTTP server lives in the main process but
// the data + routing live here. This listens for forwarded requests, runs them
// against the live local data, and replies — and auto-starts the server on boot
// when the owner has enabled it. In the browser/PWA there is no `electronAPI`,
// so this is a no-op (the API is reachable only via the in-app console there).

import { runLocalRequest, getApiConfig } from './apiData';

export function initApiBridge() {
  const bridge = typeof window !== 'undefined' && window.electronAPI && window.electronAPI.apiServer;
  if (!bridge) return; // not the desktop build

  bridge.onRequest(async ({ reqId, req }) => {
    let out;
    try {
      out = await runLocalRequest(req);
    } catch {
      out = { status: 500, body: { ok: false, error: 'server_error' } };
    }
    bridge.respond({ reqId, status: out.status, body: out.body });
  });

  // reopen the port after a restart if the owner left it enabled
  try {
    const cfg = getApiConfig();
    if (cfg.enabled) bridge.start(cfg.port).catch(() => {});
  } catch { /* best-effort */ }
}
