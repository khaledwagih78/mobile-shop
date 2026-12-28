import { beforeEach, describe, it, expect } from 'vitest';
import {
  db, ensureChartOfAccounts, saveInvoice, cancelInvoice, recalcInvoiceCost, missingCostFix, invoiceRevision,
} from '../src/db.js';
import { toNumberText } from '../src/numberText';

const admin = { id: 1, name: 'المدير', role: 'admin' };
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  await ensureChartOfAccounts();
  await db.users.put({ ...admin, pin: '4321' });
});

// net debit on an account role
const balance = async (role) => {
  const account = await db.accounts.where('role').equals(role).first();
  return (await db.journalEntries.toArray()).flatMap((e) => e.lines)
    .filter((l) => l.accountId === account.id).reduce((s, l) => s + l.debit - l.credit, 0);
};

describe('missing purchase prices', () => {
  it('a purchase ignores stock that never had a cost', async () => {
    const supplier = await db.suppliers.add({ name: 's', balance: 0 });
    const id = await db.items.add({ name: 'y', stocks: { 1: 10 }, salePrice: 150 });
    await saveInvoice({ type: 'purchase', branchId: 1, partyId: supplier, partyName: 's',
      lines: [{ itemId: id, name: 'y', qty: 1, price: 100, factor: 1 }],
      subtotal: 100, discount: 0, total: 100, paid: 100, remaining: 0 });
    expect((await db.items.get(id)).costPrice).toBe(100);
  });

  it('recalculates a sale saved at zero cost, and cancelling it still nets to zero', async () => {
    const itemId = await db.items.add({ name: 'x', stocks: { 1: 10 }, salePrice: 150 });
    const { id } = await saveInvoice({ type: 'sale', branchId: 1, userName: 'ت',
      lines: [{ itemId, name: 'x', qty: 2, price: 150, cost: 0, factor: 1 }],
      subtotal: 300, discount: 0, total: 300, paid: 300, remaining: 0, profit: 300 });
    await db.items.update(itemId, { costPrice: 100 });
    const before = await db.invoices.get(id);
    expect(missingCostFix(before, await db.items.toArray()).profit).toBe(100);
    await recalcInvoiceCost(id, admin, invoiceRevision(before));
    const after = await db.invoices.get(id);
    expect(after).toMatchObject({ profit: 100, number: before.number, day: before.day, total: 300 });
    expect(after.lines[0].cost).toBe(100);
    expect(await balance('cogs')).toBe(200);
    expect(await balance('cash')).toBe(300);
    expect((await db.items.get(itemId)).stocks[1]).toBe(8);
    await expect(recalcInvoiceCost(id, admin, invoiceRevision(after))).rejects.toThrow();
    await cancelInvoice(id, admin, invoiceRevision(after), 'تجربة', { managerId: 1, pin: '4321' });
    expect(await balance('cogs')).toBe(0);
    expect(await balance('cash')).toBe(0);
  });
});

describe('toNumberText', () => {
  it('reads Arabic digits and refuses junk', () => {
    expect(toNumberText('١٠٠')).toBe('100');
    expect(toNumberText('۱۲٫٥')).toBe('12.5');
    expect(toNumberText('')).toBe('');
    expect(toNumberText('1,000')).toBeNull();
    expect(toNumberText('12a')).toBeNull();
  });
});
