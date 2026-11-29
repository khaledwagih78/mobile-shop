// ---------- واجهة برمجية محلية (Local Integration API) — باقة الشركات ----------
// A small, read-only REST surface over the shop's local data so other programs
// on the SAME machine or LAN can read items, stock, customers and invoices
// (e.g. a kitchen/warehouse display, a second till, a local website, a bot).
//
// Design notes:
// - PURE core. This module has NO imports and touches no DB, DOM or network, so
//   routing, auth, scope and projections are all unit-testable in isolation.
// - The DB reads are injected as `deps` by the binding (src/apiData.js); the
//   token hasher is injected as `hashToken` so tests stay deterministic and the
//   app can use Web Crypto.
// - API keys are stored ONLY as SHA-256 hashes (never the raw token), and the
//   enable flag + port live in localStorage (device-local) — NOT in the synced
//   `settings` table — so enabling the server on one device never opens a port
//   on another.
// - v1 is READ-ONLY by the owner's choice; the scope machinery is in place so a
//   future `write` scope can be added without reshaping the core.

export const API_VERSION = 'v1';
export const DEFAULT_PORT = 7391;
export const SCOPES = { READ: 'read', WRITE: 'write' };

// ---------- key generation & hashing ----------

const B64URL = (bytes) => {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// Generate a fresh raw API key. Shown to the user ONCE; only its hash is stored.
// Format: kerp_<32 url-safe base64 chars of 24 random bytes>.
export function genApiKey() {
  const bytes = new Uint8Array(24);
  (globalThis.crypto || {}).getRandomValues?.(bytes);
  // Fallback (should never run in a real browser/Node): Math.random bytes.
  if (!bytes.some((b) => b !== 0)) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `kerp_${B64URL(bytes)}`;
}

// SHA-256 hex of a string using Web Crypto (available in the browser renderer
// and Node 20+). Used as the default `hashToken` in the app binding.
export async function sha256Hex(str) {
  const data = new TextEncoder().encode(String(str || ''));
  const buf = await globalThis.crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// A safe, non-secret display label for a stored key: first 9 + last 4.
export const maskKey = (raw) => {
  const s = String(raw || '');
  if (s.length <= 14) return s;
  return `${s.slice(0, 9)}…${s.slice(-4)}`;
};

// ---------- response helpers ----------

const ok = (data) => ({ ok: true, data });
const fail = (error, message) => ({ ok: false, error, message });
const json = (status, body) => ({ status, body });

// Throwable the handlers use for clean, mapped HTTP errors.
export function apiError(status, code, message) {
  const e = new Error(message || code);
  e.apiError = true;
  e.status = status;
  e.code = code;
  return e;
}

// ---------- projections (strict allow-lists — never leak raw rows) ----------
// users (plaintext PINs) and settings (license/pay config) are NEVER exposed.

const num = (v) => Number(v || 0);
const totalStock = (item) =>
  Object.values((item && item.stocks) || {}).reduce((s, q) => s + num(q), 0);

export function projectItem(item, { includeCost = false } = {}) {
  const out = {
    id: item.id,
    code: item.code || null,
    barcode: item.barcode || null,
    name: item.name || '',
    category: item.category || null,
    brand: item.brand || null,
    unit: item.unit || null,
    salePrice: num(item.salePrice),
    wholesalePrice: item.wholesalePrice != null ? num(item.wholesalePrice) : null,
    wholesaleMinQty: item.wholesaleMinQty != null ? num(item.wholesaleMinQty) : null,
    minStock: item.minStock != null ? num(item.minStock) : null,
    taxable: item.taxable === true,
    showOnline: item.showOnline === true,
    stock: totalStock(item),
    stockByBranch: { ...(item.stocks || {}) },
  };
  if (includeCost) {
    out.costPrice = num(item.costPrice);
    if (item.costUSD != null) out.costUSD = num(item.costUSD);
  }
  return out;
}

export function projectCustomer(c) {
  return {
    id: c.id,
    name: c.name || '',
    phone: c.phone || null,
    address: c.address || null,
    balance: num(c.balance),
    points: num(c.points),
    totalSpent: num(c.totalSpent),
    creditLimit: num(c.creditLimit),
  };
}

export function projectInvoice(inv, { includeCost = false } = {}) {
  const lines = (inv.lines || []).map((l) => {
    const line = {
      itemId: l.itemId ?? null,
      name: l.name || '',
      qty: num(l.qty),
      price: num(l.price),
      factor: l.factor != null ? num(l.factor) : 1,
      unit: l.unit || null,
    };
    if (includeCost) {
      line.cost = num(l.cost);
      line.profit = num(l.profit);
    }
    return line;
  });
  const out = {
    id: inv.id,
    number: inv.number || null,
    type: inv.type || null,
    status: inv.status || null,
    day: inv.day || null,
    createdAt: inv.createdAt || null,
    branchId: inv.branchId ?? null,
    partyId: inv.partyId ?? null,
    partyName: inv.partyName || null,
    subtotal: num(inv.subtotal),
    discount: num(inv.discount),
    tax: num(inv.tax),
    total: num(inv.total),
    paid: num(inv.paid),
    remaining: num(inv.remaining),
    lines,
  };
  if (includeCost) out.profit = num(inv.profit);
  return out;
}

// ---------- endpoint registry ----------
// deps (injected by the binding) return RAW rows; handlers project them here.
//   deps.shopInfo()                         -> { shop, version }
//   deps.listItems({ q, category })         -> raw item rows
//   deps.findItem(keyOrBarcode)             -> one raw item row | null
//   deps.listCustomers({ q })               -> raw customer rows
//   deps.listInvoices({ from, to, type, limit }) -> raw invoice rows
//   deps.getInvoice(id)                     -> one raw invoice row | null

const asInt = (v, dflt) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
};

export const ROUTES = [
  {
    method: 'GET', pattern: ['v1', 'ping'], scope: SCOPES.READ,
    summary: 'فحص الاتصال ومعلومات المحل',
    handler: async ({ deps, now }) => {
      const info = (await deps.shopInfo?.()) || {};
      return { ...info, version: API_VERSION, time: now() };
    },
  },
  {
    method: 'GET', pattern: ['v1', 'items'], scope: SCOPES.READ,
    summary: 'قائمة الأصناف (بحث اختياري q / category)',
    handler: async ({ query, key, deps }) => {
      const rows = (await deps.listItems?.({ q: query.q, category: query.category })) || [];
      return rows.map((r) => projectItem(r, { includeCost: !!key.includeCost }));
    },
  },
  {
    method: 'GET', pattern: ['v1', 'items', ':key'], scope: SCOPES.READ,
    summary: 'صنف واحد بالباركود أو الكود',
    handler: async ({ params, key, deps }) => {
      const row = await deps.findItem?.(params.key);
      if (!row) throw apiError(404, 'not_found', 'الصنف غير موجود');
      return projectItem(row, { includeCost: !!key.includeCost });
    },
  },
  {
    method: 'GET', pattern: ['v1', 'stock'], scope: SCOPES.READ,
    summary: 'أرصدة المخزون لكل صنف',
    handler: async ({ query, deps }) => {
      const rows = (await deps.listItems?.({ q: query.q, category: query.category })) || [];
      return rows.map((r) => ({
        id: r.id, name: r.name || '', barcode: r.barcode || null, code: r.code || null,
        stock: totalStock(r), stockByBranch: { ...(r.stocks || {}) },
        minStock: r.minStock != null ? num(r.minStock) : null,
      }));
    },
  },
  {
    method: 'GET', pattern: ['v1', 'low-stock'], scope: SCOPES.READ,
    summary: 'الأصناف التي بلغت أو نزلت عن الحد الأدنى',
    handler: async ({ deps }) => {
      const rows = (await deps.listItems?.({})) || [];
      return rows
        .filter((r) => num(r.minStock) > 0 && totalStock(r) <= num(r.minStock))
        .map((r) => ({
          id: r.id, name: r.name || '', barcode: r.barcode || null,
          stock: totalStock(r), minStock: num(r.minStock),
        }));
    },
  },
  {
    method: 'GET', pattern: ['v1', 'customers'], scope: SCOPES.READ,
    summary: 'قائمة العملاء (بحث اختياري q)',
    handler: async ({ query, deps }) => {
      const rows = (await deps.listCustomers?.({ q: query.q })) || [];
      return rows.map(projectCustomer);
    },
  },
  {
    method: 'GET', pattern: ['v1', 'invoices'], scope: SCOPES.READ,
    summary: 'قائمة الفواتير (from / to / type / limit)',
    handler: async ({ query, key, deps }) => {
      const limit = Math.min(500, Math.max(1, asInt(query.limit, 100)));
      const rows = (await deps.listInvoices?.({
        from: query.from, to: query.to, type: query.type, limit,
      })) || [];
      return rows.map((r) => projectInvoice(r, { includeCost: !!key.includeCost }));
    },
  },
  {
    method: 'GET', pattern: ['v1', 'invoices', ':id'], scope: SCOPES.READ,
    summary: 'فاتورة واحدة بالمعرّف',
    handler: async ({ params, key, deps }) => {
      const row = await deps.getInvoice?.(params.id);
      if (!row) throw apiError(404, 'not_found', 'الفاتورة غير موجودة');
      return projectInvoice(row, { includeCost: !!key.includeCost });
    },
  },
];

// ---------- routing ----------

export function splitPath(path) {
  return String(path || '')
    .split('?')[0]
    .split('/')
    .filter(Boolean)
    .map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
}

const segMatch = (pattern, segs) =>
  pattern.length === segs.length &&
  pattern.every((p, i) => p.startsWith(':') || p === segs[i]);

const extractParams = (pattern, segs) => {
  const out = {};
  pattern.forEach((p, i) => { if (p.startsWith(':')) out[p.slice(1)] = segs[i]; });
  return out;
};

// ---------- the dispatcher (pure, async) ----------
// req: { method, path, query, body, token }
// ctx: { keys, deps, hashToken, now, markUsed }
// returns { status, body } with a JSON envelope.
export async function dispatch(req = {}, ctx = {}) {
  const { keys = [], deps = {}, hashToken, now = () => new Date().toISOString(), markUsed } = ctx;
  const method = String(req.method || 'GET').toUpperCase();
  const segs = splitPath(req.path);

  // Distinguish 404 (no such path) from 405 (path exists, wrong method).
  const samePath = ROUTES.filter((r) => segMatch(r.pattern, segs));
  if (!samePath.length) return json(404, fail('not_found', 'المسار غير موجود'));
  const route = samePath.find((r) => r.method === method);
  if (!route) return json(405, fail('method_not_allowed', 'طريقة الطلب غير مسموحة لهذا المسار'));

  // Authenticate by matching the presented token's hash to a stored key hash.
  const token = String(req.token || '').trim();
  if (!token) return json(401, fail('unauthorized', 'مطلوب مفتاح API (Authorization: Bearer ...)'));
  if (typeof hashToken !== 'function') return json(500, fail('server_error', 'لم يُضبط مُجزّئ المفاتيح'));
  let hash;
  try { hash = await hashToken(token); } catch { return json(500, fail('server_error', 'تعذّر التحقق من المفتاح')); }
  const key = keys.find((k) => k && k.hash === hash);
  if (!key) return json(401, fail('unauthorized', 'مفتاح API غير صالح'));
  if (key.revoked) return json(401, fail('revoked', 'تم إلغاء هذا المفتاح'));

  // Scope check (read-only in v1, but the gate is live for future write keys).
  const scopes = Array.isArray(key.scopes) && key.scopes.length ? key.scopes : [SCOPES.READ];
  if (!scopes.includes(route.scope)) {
    return json(403, fail('forbidden', `المفتاح لا يملك صلاحية "${route.scope}"`));
  }

  const params = extractParams(route.pattern, segs);
  try {
    const data = await route.handler({ params, query: req.query || {}, body: req.body, key, deps, now });
    try { await markUsed?.(key.id, now()); } catch { /* best-effort */ }
    return json(200, ok(data));
  } catch (e) {
    if (e && e.apiError) return json(e.status || 400, fail(e.code || 'bad_request', e.message));
    return json(500, fail('server_error', 'حدث خطأ أثناء تنفيذ الطلب'));
  }
}

// A compact, human-readable catalog of the endpoints for the docs UI.
export const ENDPOINT_DOCS = ROUTES.map((r) => ({
  method: r.method,
  path: `/${r.pattern.join('/')}`,
  scope: r.scope,
  summary: r.summary,
}));
