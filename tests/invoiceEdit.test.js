import { beforeEach, describe, expect, it } from 'vitest';
import {
  db, editSavedInvoice, invoiceRevision, saveInvoice, ensureChartOfAccounts, stockOf, today, saveCashClose, recordPayment,
} from '../src/db';

const manager = { id: 1, name: 'مدير', role: 'admin', pin: 'test-9876' };
const approval = { managerId: manager.id, pin: manager.pin };
const item = (over = {}) => db.items.add({
  name: 'صنف للاختبار', costPrice: 100, salePrice: 150, stocks: { 1: 10, 2: 4 }, taxable: true, ...over,
});
const row = (itemId, qty, price) => ({ itemId, name: 'صنف للاختبار', qty, price, factor: 1, unit: 'قطعة', cost: 100, taxable: true });

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  localStorage.clear();
  await ensureChartOfAccounts();
  await db.users.put(manager);
});

async function make(type, itemId, partyId = null, branchId = 1, overrides = {}) {
  const price = type === 'sale' ? 150 : 200;
  const owner = partyId || (type === 'purchase' ? await db.suppliers.add({ name: 'اختبار', balance: 0 }) : null);
  const { id } = await saveInvoice({
    type, branchId, partyId: owner, partyName: owner ? 'اختبار' : null, lines: [row(itemId, 2, price)],
    subtotal: price * 2, discount: 0, tax: 0, taxRate: 0, total: price * 2,
    paid: partyId ? 100 : price * 2, remaining: partyId ? price * 2 - 100 : 0,
    profit: type === 'sale' ? 100 : 0, userName: 'المحرر الأصلي', ...overrides,
  });
  return db.invoices.get(id);
}
const correct = (inv, over = {}, actor = manager) => editSavedInvoice(inv.id, {
  lines: inv.lines, paid: inv.paid, discount: 0, reason: 'تصحيح مؤكد', pricingExceptionReason: 'استثناء سعر معتمد في التعديل', ...over,
}, actor, invoiceRevision(inv), approval);
const amount = (lines, code) => lines.filter(r => r.code === code).reduce((s, r) => s + r.debit - r.credit, 0);

describe('saved invoice corrections', () => {
  it('edits a sale in place and applies stock, debts, points and a balanced journal once', async () => {
    const id = await item();
    const party = await db.customers.add({ name: 'اختبار', balance: 0, points: 0 });
    const before = await make('sale', id, party, 2);
    await correct(before, { lines: [row(id, 3, 160)], paid: 200, discount: 10 });
    const after = await db.invoices.get(before.id);
    expect(after).toMatchObject({
      id: before.id, number: before.number, day: before.day, branchId: 2, userName: 'المحرر الأصلي',
      total: 470, paid: 200, remaining: 270, profit: 170, editRevision: 1,
    });
    expect(await db.invoices.count()).toBe(1);
    const it = await db.items.get(id);
    expect(stockOf(it, 1)).toBe(10);
    expect(stockOf(it, 2)).toBe(1);
    expect(await db.customers.get(party)).toMatchObject({ balance: 270, points: 4, totalSpent: 470 });
    const journals = await db.journalEntries.where('refId').equals(before.id).toArray();
    expect(journals).toHaveLength(3);
    for (const j of journals) expect(j.totalDebit).toBe(j.totalCredit);
    const cash = await db.accounts.where('role').equals('cash').first();
    expect(amount(journals.flatMap(j => j.lines), cash.code)).toBe(200);
    const log = await db.auditLog.where('action').equals('update').first();
    expect(log).toMatchObject({ userName: 'مدير', details: { reason: 'تصحيح مؤكد', before: { total: 300 }, after: { total: 470 } } });
    const sync = await db.syncQueue.filter(q => q.op === 'update' && q.table === 'invoices').first();
    expect(sync.payload.total).toBe(470);
    await expect(correct(before)).rejects.toThrow('اتغيرت');
  });

  it('recalculates purchase cost from pre-receipt stock and allows another correction', async () => {
    const id = await item();
    const party = await db.suppliers.add({ name: 'مورد تجريبي', balance: 0 });
    const inv = await make('purchase', id, party);
    expect((await db.items.get(id)).costPrice).toBe(116.67);
    await correct(inv, { lines: [row(id, 4, 150)], paid: 200 });
    expect(await db.items.get(id)).toMatchObject({ costPrice: 114.29, stocks: { 1: 14, 2: 4 } });
    expect((await db.suppliers.get(party)).balance).toBe(400);
    const changed = await db.invoices.get(inv.id);
    await correct(changed, { lines: [row(id, 1, 210)], paid: 120 });
    expect(await db.items.get(id)).toMatchObject({ costPrice: 110, stocks: { 1: 11, 2: 4 } });
    expect((await db.suppliers.get(party)).balance).toBe(90);
    expect(await db.journalEntries.count()).toBe(5);
  });

  it('edits a multi-price purchase using the same aggregate rounding as initial save', async () => {
    const id = await item({ costPrice: 0, stocks: { 1: 0, 2: 0 } });
    const party = await db.suppliers.add({ name: 'مورد تجريبي', balance: 0 });
    const prices = [0.01, 0.02, 0.01];
    const lines = prices.map(price => ({ ...row(id, 1, price), cost: 0 }));
    const { id: invoiceId } = await saveInvoice({
      type: 'purchase', branchId: 1, partyId: party, partyName: 'مورد تجريبي', lines,
      subtotal: 0.04, discount: 0, tax: 0, taxRate: 0, total: 0.04, paid: 0.04, remaining: 0,
    });
    const inv = await db.invoices.get(invoiceId);
    expect((await db.items.get(id)).costPrice).toBe(0.01);

    const correctedLines = inv.lines.map((line, index) => index === 0 ? { ...line, price: 0.03 } : line);
    await correct(inv, { lines: correctedLines, paid: 0.06 });
    expect(await db.items.get(id)).toMatchObject({ costPrice: 0.02, stocks: { 1: 3, 2: 0 } });
  });

  it('can safely edit an older purchase where the recorded opening cost reproduces the current cost', async () => {
    const id = await item();
    const inv = await make('purchase', id);
    await db.invoices.update(inv.id, { purchaseBasis: undefined });
    const legacy = await db.invoices.get(inv.id);
    await correct(legacy, { lines: [row(id, 1, 210)], paid: 210 });
    expect(await db.items.get(id)).toMatchObject({ costPrice: 110, stocks: { 1: 11, 2: 4 } });
  });

  it('rejects upstream purchase edits after a later stock movement, even in another branch', async () => {
    const id = await item();
    const inv = await make('purchase', id);
    await make('sale', id, null, 2);
    const before = await db.items.get(id);
    await expect(correct(inv, { lines: [row(id, 1, 210)], paid: 210 })).rejects.toThrow('متوسط تكلفة');
    expect(await db.items.get(id)).toEqual(before);
    expect(await db.journalEntries.count()).toBe(2);
  });

  it('rejects non-admins and closed cash days without modifying the invoice', async () => {
    const id = await item();
    const inv = await make('sale', id);
    await expect(correct(inv, {}, { role: 'cashier' })).rejects.toThrow('للمدير فقط');
    await saveCashClose({ day: today(), branchId: 1, counted: 300, expected: 300, userName: 'ت' });
    await expect(correct(inv)).rejects.toThrow('مقفلة');
    expect(await db.invoices.get(inv.id)).toEqual(inv);
  });

  it('blocks edited debt after settlement', async () => {
    const id = await item();
    const party = await db.customers.add({ name: 'اختبار', balance: 0 });
    const inv = await make('sale', id, party);
    await recordPayment({ partyType: 'customer', partyId: party, branchId: 1, amount: 40 });
    await expect(correct(inv, { paid: 150 })).rejects.toThrow('سداد مسجل');
    expect((await db.customers.get(party)).balance).toBe(160);
  });

  it('rolls all changes back when an account is missing or the stock would be negative', async () => {
    const id = await item();
    const inv = await make('sale', id);
    await expect(correct(inv, { lines: [row(id, 11, 150)], paid: 1650 })).rejects.toThrow('المخزون');
    await db.accounts.where('role').equals('sales').delete();
    await expect(correct(inv, { lines: [row(id, 3, 150)], paid: 450 })).rejects.toThrow('حساب محاسبي');
    expect(stockOf(await db.items.get(id), 1)).toBe(8);
    expect(await db.stockMoves.count()).toBe(1);
    expect(await db.journalEntries.count()).toBe(1);
    expect(await db.invoices.get(inv.id)).toEqual(inv);
  });
});

describe('same item on several lines of one invoice (direct lines)', () => {

  it('keeps each sale line and price when one of them is edited, and the journal stays balanced', async () => {
    const id = await item();
    const lines = [row(id, 1, 150), row(id, 1, 120), row(id, 1, 90)];
    const { id: invId } = await saveInvoice({
      type: 'sale', branchId: 1, partyId: null, lines, subtotal: 360, discount: 0, tax: 0, taxRate: 0,
      total: 360, paid: 360, remaining: 0, profit: 60, userName: 'المحرر الأصلي',
      userId: manager.id, pricingExceptionReason:'عرض معتمد تجريبي',
    });
    const before = await db.invoices.get(invId);
    expect(stockOf(await db.items.get(id), 1)).toBe(7);
    await correct(before, { lines: before.lines.map((l, i) => (i === 1 ? { ...l, qty: 2 } : l)), paid: 480 });
    const after = await db.invoices.get(invId);
    expect(after.lines.map(l => [l.qty, l.price])).toEqual([[1, 150], [2, 120], [1, 90]]);
    expect(after).toMatchObject({ subtotal: 480, total: 480, profit: 80 });
    expect(stockOf(await db.items.get(id), 1)).toBe(6);
    for (const j of await db.journalEntries.where('refId').equals(invId).toArray()) expect(j.totalDebit).toBe(j.totalCredit);
  });

  it('keeps each purchase line price and weights the cost by every actual price', async () => {
    const id = await item({ stocks: { 1: 10 }, costPrice: 100 });
    const supplier = await db.suppliers.add({ name: 'مورد', balance: 0 });
    const { id: invId } = await saveInvoice({
      type: 'purchase', branchId: 1, partyId: supplier, partyName: 'مورد',
      lines: [row(id, 1, 200), row(id, 1, 100)], subtotal: 300, discount: 0, tax: 0, taxRate: 0,
      total: 300, paid: 300, remaining: 0, profit: 0, userName: 'المحرر الأصلي',
    });
    expect(stockOf(await db.items.get(id), 1)).toBe(12);
    expect((await db.items.get(id)).costPrice).toBe(108.33);
    const before = await db.invoices.get(invId);
    await correct(before, { lines: before.lines.map((l, i) => (i === 1 ? { ...l, qty: 2 } : l)), paid: 400 });
    const after = await db.invoices.get(invId);
    expect(after.lines.map(l => [l.qty, l.price])).toEqual([[1, 200], [2, 100]]);
    expect(stockOf(await db.items.get(id), 1)).toBe(13);
    expect((await db.items.get(id)).costPrice).toBe(107.69);
  });
});

describe('purchase price is mandatory', () => {
  it('rejects a new purchase with any line without a purchase price and saves nothing', async () => {
    const a = await item({ stocks: { 1: 5 }, costPrice: 10 });
    const b = await item({ stocks: { 1: 5 }, costPrice: 10, name: 'صنف تاني' });
    const supplier = await db.suppliers.add({ name: 'مورد', balance: 0 });
    const inv = lines => ({ type: 'purchase', branchId: 1, partyId: supplier, partyName: 'مورد', lines,
      subtotal: 0, discount: 0, tax: 0, taxRate: 0, total: 0, paid: 0, remaining: 0, profit: 0, userName: 'x' });
    for (const bad of [0, '', null, undefined, -5]) {
      await expect(saveInvoice(inv([row(a, 1, 50), row(b, 1, bad)]))).rejects.toThrow('سعر الشراء');
    }
    expect(await db.invoices.count()).toBe(0);
    expect(stockOf(await db.items.get(b), 1)).toBe(5);
    await saveInvoice(inv([row(a, 1, 50), row(b, 1, 20)]));
    expect(stockOf(await db.items.get(b), 1)).toBe(6);
  });
});
