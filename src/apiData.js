// ---------- binding: local API config + DB data accessors ----------
// Ties the pure core (src/api.js) to the real app:
//  - API config (enable flag, port, key hashes, request log) lives in
//    localStorage — DEVICE-LOCAL, never in the synced `settings` table — so
//    enabling the server on one machine never opens a port on another.
//  - `apiDeps` reads IndexedDB and hands RAW rows to the core, which projects
//    them through its allow-lists.
//  - `runLocalRequest` is the single entry point used by both the in-app
//    "try it" console and the Electron HTTP bridge.

import { db, getSetting } from './db';
import { featAllowed } from './plans';
import { getEffectivePlan } from './trial';
import { dispatch, genApiKey, sha256Hex, maskKey, DEFAULT_PORT, SCOPES } from './api';
import { isProfitSessionActive } from './profitGate';

const CFG_KEY = 'kerp_api';
const LOG_MAX = 50;

const safeParse = (s, dflt) => { try { return JSON.parse(s); } catch { return dflt; } };

export function getApiConfig() {
  let raw = null;
  try { raw = localStorage.getItem(CFG_KEY); } catch { /* no localStorage */ }
  const cfg = (raw && safeParse(raw, null)) || {};
  return {
    enabled: cfg.enabled === true,
    port: Number(cfg.port) || DEFAULT_PORT,
    keys: Array.isArray(cfg.keys) ? cfg.keys : [],
    log: Array.isArray(cfg.log) ? cfg.log : [],
  };
}

function writeConfig(cfg) {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch { /* ignore */ }
  return cfg;
}

export function setApiEnabled(enabled) {
  const cfg = getApiConfig();
  return writeConfig({ ...cfg, enabled: !!enabled });
}

export function setApiPort(port) {
  const cfg = getApiConfig();
  const p = Math.max(1024, Math.min(65535, Number(port) || DEFAULT_PORT));
  return writeConfig({ ...cfg, port: p });
}

// Create a key: returns the RAW token ONCE (only its hash is stored).
export async function createApiKey({ name, includeCost = false } = {}) {
  // Cost/profit in the API is as sensitive as the profit screens: manager password first.
  if (includeCost && !isProfitSessionActive()) {
    throw new Error('إنشاء مفتاح بالتكلفة يلزمه إظهار الأرباح بكلمة سر المدير أولاً.');
  }
  const raw = genApiKey();
  const hash = await sha256Hex(raw);
  const record = {
    id: `k_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: (name || '').trim() || 'مفتاح بدون اسم',
    hash,
    hint: maskKey(raw), // non-secret display label (first 9 + last 4 of the real key)
    scopes: [SCOPES.READ],
    includeCost: !!includeCost,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revoked: false,
  };
  const cfg = getApiConfig();
  writeConfig({ ...cfg, keys: [...cfg.keys, record] });
  return { raw, record };
}

export function revokeApiKey(id) {
  const cfg = getApiConfig();
  return writeConfig({ ...cfg, keys: cfg.keys.map((k) => (k.id === id ? { ...k, revoked: true } : k)) });
}

export function deleteApiKey(id) {
  const cfg = getApiConfig();
  return writeConfig({ ...cfg, keys: cfg.keys.filter((k) => k.id !== id) });
}

function markKeyUsed(id, at) {
  const cfg = getApiConfig();
  writeConfig({ ...cfg, keys: cfg.keys.map((k) => (k.id === id ? { ...k, lastUsedAt: at } : k)) });
}

function logRequest(entry) {
  const cfg = getApiConfig();
  const log = [{ t: new Date().toISOString(), ...entry }, ...cfg.log].slice(0, LOG_MAX);
  writeConfig({ ...cfg, log });
}

export function clearApiLog() {
  const cfg = getApiConfig();
  return writeConfig({ ...cfg, log: [] });
}

// ---------- DB accessors (return RAW rows; the core projects them) ----------

const matches = (s, q) => !q || String(s || '').toLowerCase().includes(String(q).toLowerCase());

export const apiDeps = {
  shopInfo: async () => ({ shop: (await getSetting('bizName', '')) || 'المحل' }),

  listItems: async ({ q, category } = {}) => {
    const rows = await db.items.toArray();
    return rows.filter((r) =>
      (matches(r.name, q) || matches(r.barcode, q) || matches(r.code, q)) &&
      (!category || r.category === category));
  },

  findItem: async (keyOrBarcode) => {
    const k = String(keyOrBarcode || '').trim();
    if (!k) return null;
    const byBarcode = await db.items.where('barcode').equals(k).first();
    if (byBarcode) return byBarcode;
    const byCode = await db.items.where('code').equals(k).first();
    if (byCode) return byCode;
    const asId = Number(k);
    if (Number.isFinite(asId)) return (await db.items.get(asId)) || null;
    return null;
  },

  listCustomers: async ({ q } = {}) => {
    const rows = await db.customers.toArray();
    return rows.filter((r) => matches(r.name, q) || matches(r.phone, q));
  },

  listInvoices: async ({ from, to, type, limit = 100 } = {}) => {
    let rows = type
      ? await db.invoices.where('type').equals(type).toArray()
      : await db.invoices.toArray();
    if (from) rows = rows.filter((r) => (r.day || '') >= from);
    if (to) rows = rows.filter((r) => (r.day || '') <= to);
    rows.sort((a, z) => String(z.createdAt || '').localeCompare(String(a.createdAt || '')));
    return rows.slice(0, limit);
  },

  getInvoice: async (id) => {
    const asId = Number(id);
    if (!Number.isFinite(asId)) return null;
    return (await db.invoices.get(asId)) || null;
  },
};

// Single entry point: run one request against the live local data.
// Used by the in-app console and by the Electron HTTP bridge (renderer side).
export async function runLocalRequest(req) {
  // Plan gate at the data layer too — not just the page/nav. If a license lapses
  // and the plan drops below enterprise, the port keeps serving on next boot
  // until stopped, so every request re-checks the live plan here.
  const plan = await getEffectivePlan();
  if (!featAllowed(plan, 'api')) {
    const res = { status: 403, body: { ok: false, error: 'plan_required', message: 'الواجهة البرمجية متاحة في باقة الشركات فقط' } };
    try { logRequest({ method: (req.method || 'GET').toUpperCase(), path: String(req.path || ''), status: 403 }); } catch { /* ignore */ }
    return res;
  }
  const cfg = getApiConfig();
  // A cost-enabled key only returns cost/profit while the manager has the profit lock open.
  const costOpen = isProfitSessionActive();
  const res = await dispatch(req, {
    keys: cfg.keys.map((k) => (k.includeCost && !costOpen ? { ...k, includeCost: false } : k)),
    deps: apiDeps,
    hashToken: sha256Hex,
    markUsed: markKeyUsed,
  });
  try {
    logRequest({ method: (req.method || 'GET').toUpperCase(), path: String(req.path || ''), status: res.status });
  } catch { /* best-effort */ }
  return res;
}
