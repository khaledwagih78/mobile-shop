import { describe, it, expect, vi } from 'vitest';
import {
  genApiKey, sha256Hex, maskKey, dispatch, splitPath,
  projectItem, projectCustomer, projectInvoice, ENDPOINT_DOCS, ROUTES, SCOPES,
} from '../src/api.js';

// Deterministic, injected hasher so dispatch tests never touch Web Crypto.
const fakeHash = async (t) => `h:${t}`;

const ITEMS = [
  { id: 1, code: 'A1', barcode: '111', name: 'شاشة', category: 'إلكترونيات', salePrice: 100, costPrice: 60, costUSD: 2, minStock: 3, stocks: { 1: 2, 2: 0 }, taxable: true, pin: 'SECRET' },
  { id: 2, code: 'B2', barcode: '222', name: 'شاحن', category: 'إكسسوار', salePrice: 50, costPrice: 40, minStock: 0, stocks: { 1: 20 } },
];
const CUSTOMERS = [{ id: 7, name: 'أحمد', phone: '010', balance: 150, points: 3, pin: 'NOPE', password: 'x' }];
const INVOICES = [
  { id: 99, number: 'S1-00001', type: 'sale', status: 'active', day: '2026-11-10', total: 200, paid: 200, remaining: 0, profit: 80, partyName: 'أحمد', lines: [{ itemId: 1, name: 'شاشة', qty: 2, price: 100, cost: 60, profit: 80, factor: 1 }] },
];

const deps = {
  shopInfo: async () => ({ shop: 'محل خالد' }),
  listItems: vi.fn(async ({ q, category } = {}) => ITEMS.filter((r) =>
    (!q || r.name.includes(q) || r.barcode === q) && (!category || r.category === category))),
  findItem: vi.fn(async (k) => ITEMS.find((r) => r.barcode === k || r.code === k || String(r.id) === String(k)) || null),
  listCustomers: vi.fn(async () => CUSTOMERS),
  listInvoices: vi.fn(async () => INVOICES),
  getInvoice: vi.fn(async (id) => INVOICES.find((r) => String(r.id) === String(id)) || null),
};

const KEYS = [
  { id: 'k_read', hash: 'h:TOK_READ', scopes: ['read'], includeCost: false },
  { id: 'k_cost', hash: 'h:TOK_COST', scopes: ['read'], includeCost: true },
  { id: 'k_rev', hash: 'h:TOK_REV', scopes: ['read'], revoked: true },
  { id: 'k_write', hash: 'h:TOK_WRITE', scopes: ['write'] },
];

const call = (over) => dispatch(
  { method: 'GET', path: '/v1/items', query: {}, token: 'TOK_READ', ...over },
  { keys: KEYS, deps, hashToken: fakeHash, now: () => '2026-11-29T00:00:00.000Z' },
);

describe('key helpers', () => {
  it('genApiKey has the kerp_ prefix and is long enough', () => {
    const k = genApiKey();
    expect(k.startsWith('kerp_')).toBe(true);
    expect(k.length).toBeGreaterThan(20);
    expect(genApiKey()).not.toBe(k); // random each time
  });
  it('maskKey hides the middle', () => {
    const masked = maskKey('kerp_abcdefghijklmnop1234');
    expect(masked.startsWith('kerp_abcd')).toBe(true);
    expect(masked.endsWith('1234')).toBe(true);
    expect(masked).toContain('…');
  });
  it.skipIf(!globalThis.crypto?.subtle)('sha256Hex returns 64 hex chars', async () => {
    const h = await sha256Hex('hello');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(await sha256Hex('hello')).toBe(h); // deterministic
  });
});

describe('projections never leak secret/raw fields', () => {
  it('item: no pin; cost only with the flag', () => {
    const plain = projectItem(ITEMS[0]);
    expect(plain.pin).toBeUndefined();
    expect(plain.costPrice).toBeUndefined();
    expect(plain.stock).toBe(2); // 2 + 0 across branches
    const withCost = projectItem(ITEMS[0], { includeCost: true });
    expect(withCost.costPrice).toBe(60);
    expect(withCost.costUSD).toBe(2);
  });
  it('customer: no pin/password', () => {
    const c = projectCustomer(CUSTOMERS[0]);
    expect(c.pin).toBeUndefined();
    expect(c.password).toBeUndefined();
    expect(c).toMatchObject({ id: 7, name: 'أحمد', balance: 150 });
  });
  it('invoice: line cost/profit only with the flag', () => {
    const plain = projectInvoice(INVOICES[0]);
    expect(plain.lines[0].cost).toBeUndefined();
    expect(plain.profit).toBeUndefined();
    const withCost = projectInvoice(INVOICES[0], { includeCost: true });
    expect(withCost.lines[0].cost).toBe(60);
    expect(withCost.profit).toBe(80);
  });
});

describe('auth', () => {
  it('401 without a token', async () => {
    const r = await call({ token: '' });
    expect(r.status).toBe(401);
    expect(r.body.ok).toBe(false);
  });
  it('401 for an unknown token', async () => {
    const r = await call({ token: 'NOPE' });
    expect(r.status).toBe(401);
  });
  it('401 for a revoked key', async () => {
    const r = await call({ token: 'TOK_REV' });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('revoked');
  });
  it('403 when the key lacks the route scope', async () => {
    const r = await call({ token: 'TOK_WRITE' }); // write-only key on a read route
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('forbidden');
  });
});

describe('routing', () => {
  it('404 on an unknown path', async () => {
    const r = await call({ path: '/v1/nope' });
    expect(r.status).toBe(404);
  });
  it('405 on a known path with the wrong method', async () => {
    const r = await call({ method: 'POST', path: '/v1/items' });
    expect(r.status).toBe(405);
  });
  it('splitPath drops the query string and decodes segments', () => {
    expect(splitPath('/v1/items/%D8%A3?x=1')).toEqual(['v1', 'items', 'أ']);
  });
});

describe('endpoints', () => {
  it('GET /v1/ping returns shop + version + time', async () => {
    const r = await call({ path: '/v1/ping' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ shop: 'محل خالد', version: 'v1', time: '2026-11-29T00:00:00.000Z' });
  });
  it('GET /v1/items projects and hides cost for a read key', async () => {
    const r = await call({ path: '/v1/items' });
    expect(r.status).toBe(200);
    expect(r.body.data).toHaveLength(2);
    expect(r.body.data[0].costPrice).toBeUndefined();
  });
  it('GET /v1/items exposes cost for an includeCost key', async () => {
    const r = await call({ path: '/v1/items', token: 'TOK_COST' });
    expect(r.body.data[0].costPrice).toBe(60);
  });
  it('GET /v1/items passes q/category filters through to deps', async () => {
    await call({ path: '/v1/items', query: { q: 'شاحن', category: 'إكسسوار' } });
    expect(deps.listItems).toHaveBeenCalledWith({ q: 'شاحن', category: 'إكسسوار' });
  });
  it('GET /v1/items/:key looks up by barcode and 404s when missing', async () => {
    const hit = await call({ path: '/v1/items/111' });
    expect(hit.status).toBe(200);
    expect(hit.body.data.id).toBe(1);
    const miss = await call({ path: '/v1/items/999' });
    expect(miss.status).toBe(404);
    expect(miss.body.error).toBe('not_found');
  });
  it('GET /v1/stock returns balances', async () => {
    const r = await call({ path: '/v1/stock' });
    expect(r.body.data[0]).toMatchObject({ id: 1, stock: 2, minStock: 3 });
  });
  it('GET /v1/low-stock returns only items at/under minStock', async () => {
    const r = await call({ path: '/v1/low-stock' });
    expect(r.body.data.map((x) => x.id)).toEqual([1]); // item 2 has minStock 0 → excluded
  });
  it('GET /v1/customers projects customers', async () => {
    const r = await call({ path: '/v1/customers' });
    expect(r.body.data[0]).toMatchObject({ id: 7, name: 'أحمد' });
  });
  it('GET /v1/invoices clamps limit and passes filters', async () => {
    await call({ path: '/v1/invoices', query: { limit: '9999', type: 'sale', from: '2026-11-01', to: '2026-11-30' } });
    expect(deps.listInvoices).toHaveBeenCalledWith({ from: '2026-11-01', to: '2026-11-30', type: 'sale', limit: 500 });
  });
  it('GET /v1/invoices/:id returns one and 404s when missing', async () => {
    const hit = await call({ path: '/v1/invoices/99' });
    expect(hit.body.data.number).toBe('S1-00001');
    const miss = await call({ path: '/v1/invoices/1' });
    expect(miss.status).toBe(404);
  });
});

describe('markUsed bookkeeping', () => {
  it('stamps the key on a successful call', async () => {
    const markUsed = vi.fn();
    await dispatch({ method: 'GET', path: '/v1/ping', token: 'TOK_READ' },
      { keys: KEYS, deps, hashToken: fakeHash, markUsed, now: () => 'NOW' });
    expect(markUsed).toHaveBeenCalledWith('k_read', 'NOW');
  });
});

describe('docs catalog', () => {
  it('lists every route read-only in v1', () => {
    expect(ENDPOINT_DOCS.length).toBe(ROUTES.length);
    expect(ENDPOINT_DOCS.every((d) => d.scope === SCOPES.READ)).toBe(true);
    expect(ENDPOINT_DOCS.every((d) => d.method === 'GET')).toBe(true);
  });
});
