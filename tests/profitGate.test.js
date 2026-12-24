import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { db, getSetting } from '../src/db';
import { configureProfitPassword, unlockProfit, isProfitUnlocked, lockProfit, profitPasswordConfigured, PROFIT_UNLOCK_MS } from '../src/profitGate';
import { buildPeriodReport } from '../src/periodicReports';

const admin = { id: 1, role: 'admin', pin: 'test-admin-pin' };
const cashier = { id: 2, role: 'sales', pin: 'test-cash-pin' };
const pw = 'test-shop-password';
beforeEach(async () => {
  lockProfit();
  vi.stubGlobal('crypto', webcrypto);
  await Promise.all(db.tables.map(t => t.clear()));
  await db.users.bulkAdd([admin, cashier]);
  localStorage.clear();
  localStorage.setItem('kerp_bound_tenant','fictional-shop');
  localStorage.setItem('kerp_user','1');
});
afterEach(() => { lockProfit(); vi.unstubAllGlobals(); localStorage.clear(); vi.restoreAllMocks(); });

describe('profit gate', () => {
  it('starts locked; requires current admin and PIN to create a tenant-specific verifier', async () => {
    expect(await profitPasswordConfigured(admin)).toBe(false);
    expect(isProfitUnlocked(admin)).toBe(false);
    await expect(configureProfitPassword(admin,'bad',pw)).rejects.toThrow();
    await expect(configureProfitPassword(admin,admin.pin,admin.pin)).rejects.toThrow();
    await configureProfitPassword(admin,admin.pin,pw);
    const r = await getSetting('profitPasswordV1');
    expect(r.scope).toBe('fictional-shop');
    expect(JSON.stringify(r)).not.toContain(pw);
    const oldSalt = r.salt;
    await configureProfitPassword(admin,admin.pin,pw);
    expect((await getSetting('profitPasswordV1')).salt).not.toBe(oldSalt);
    localStorage.setItem('kerp_user','2');
    expect(await unlockProfit(cashier,pw)).toBe(false);
    expect(await unlockProfit(admin,pw)).toBe(false);
    await expect(configureProfitPassword(cashier,cashier.pin,pw)).rejects.toThrow();
  });

  it('accepts only the configured password, unlocks for ten minutes and cannot survive account change', async () => {
    await configureProfitPassword(admin,admin.pin,pw);
    expect(await unlockProfit(admin,'wrong-password')).toBe(false);
    expect(await unlockProfit(admin,pw)).toBe(true);
    expect(isProfitUnlocked(admin)).toBe(true);
    expect(isProfitUnlocked(cashier)).toBe(false);
    const n = Date.now();
    const spy = vi.spyOn(Date,'now').mockReturnValue(n + PROFIT_UNLOCK_MS + 1000);
    expect(isProfitUnlocked(admin)).toBe(false);
    spy.mockRestore();
    lockProfit();
    expect(await unlockProfit(admin,pw)).toBe(true);
    localStorage.setItem('kerp_bound_tenant','another-shop');
    expect(isProfitUnlocked(admin)).toBe(false);
    expect(await unlockProfit(admin,pw)).toBe(false);
  });

  it('locks when a changed credential is received from another same-shop context', async () => {
    await configureProfitPassword(admin,admin.pin,pw);
    await unlockProfit(admin,pw);
    expect(isProfitUnlocked(admin)).toBe(true);
    const current=await getSetting('profitPasswordV1');
    // Simulate a pulled settings change (no actual cloud or account used).
    await db.settings.put({key:'profitPasswordV1',value:{...current,salt:'00'.repeat(16)}});
    await vi.waitFor(() => expect(isProfitUnlocked(admin)).toBe(false));
  });

  it('does not include profit in periodic reports even with the gate open', async () => {
    await configureProfitPassword(admin,admin.pin,pw);
    await unlockProfit(admin,pw);
    await db.invoices.add({ type:'sale', status:'active', day:new Date().toISOString().slice(0,10),
      total:200, paid:200, profit:101 });
    expect((await buildPeriodReport('daily')).body).not.toContain('101');
    expect((await buildPeriodReport('daily')).body).not.toContain('مجمل الربح:');
  });
});
