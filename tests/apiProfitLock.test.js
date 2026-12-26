import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { db, setSetting } from '../src/db';
import { configureProfitPassword, unlockProfit, lockProfit } from '../src/profitGate';
import { createApiKey, runLocalRequest } from '../src/apiData';

const admin = { id: 1, role: 'admin', pin: 'test-admin-pin' };
const pw = 'test-shop-password';
beforeEach(async () => {
  lockProfit();
  vi.stubGlobal('crypto', webcrypto);
  await Promise.all(db.tables.map(t => t.clear()));
  await db.users.add(admin);
  localStorage.clear();
  localStorage.setItem('kerp_bound_tenant', 'fictional-shop');
  localStorage.setItem('kerp_user', '1');
  await setSetting('plan', 'enterprise');
  await db.items.add({ name: 'صنف API', code: 'API-1', costPrice: 40, salePrice: 90, stocks: { 1: 3 } });
});
afterEach(() => { lockProfit(); vi.unstubAllGlobals(); localStorage.clear(); });

const items = token => runLocalRequest({ method: 'GET', path: '/v1/items', token });

it('cost-enabled API keys need the manager profit password, at creation and on every request', async () => {
  await expect(createApiKey({ name: 'cost', includeCost: true })).rejects.toThrow('كلمة سر المدير');
  await configureProfitPassword(admin, admin.pin, pw);
  expect(await unlockProfit(admin, pw)).toBe(true);
  const { raw } = await createApiKey({ name: 'cost', includeCost: true });
  let res = await items(raw);
  expect(res.body.data[0].costPrice).toBe(40);
  lockProfit();
  res = await items(raw);
  expect(res.status).toBe(200);
  expect(res.body.data[0]).not.toHaveProperty('costPrice');
  expect(JSON.stringify(res.body)).not.toMatch(/profit|cost/i);
  expect(await unlockProfit(admin, pw)).toBe(true);
  expect((await items(raw)).body.data[0].costPrice).toBe(40);
});

it('plain keys never need the lock', async () => {
  const { raw } = await createApiKey({ name: 'plain' });
  const res = await items(raw);
  expect(res.status).toBe(200);
  expect(res.body.data[0]).not.toHaveProperty('costPrice');
});
