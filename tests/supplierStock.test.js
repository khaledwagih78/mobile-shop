import { beforeEach, expect, it } from 'vitest';
import { db, saveInvoice, savePurchaseOrder, convertPurchaseOrder, ensureChartOfAccounts, getSetting, setSetting, stockOf, today } from '../src/db';

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  await ensureChartOfAccounts();
});
const addSupplier = name => db.suppliers.add({ name, balance: 0 });
const addItem = () => db.items.add({ name: 'كابل تجريبي', code: 'WIRE-TEST', costPrice: 0, stocks: { 1: 0, 2: 4 } });
const line = (itemId, qty, price) => ({ itemId, name: 'كابل تجريبي', qty, factor: 1, price, cost: 0 });
const invoice = (type, partyId, lines, paid) => {
  const total = lines.reduce((sum, l) => sum + l.qty * l.price, 0);
  return { type, branchId: 1, partyId, lines, subtotal: total, discount: 0, tax: 0,
    total, paid: paid ?? total, remaining: total - (paid ?? total), userName: 'مختبر' };
};

it('keeps supplier invoices and balances separate while a single sale draws from both receipts', async () => {
  const a = await addSupplier('مورد ألف');
  const b = await addSupplier('مورد باء');
  const id = await addItem();
  await saveInvoice(invoice('purchase', a, [line(id, 5, 100)], 300));
  await saveInvoice(invoice('purchase', b, [line(id, 8, 120)], 760));
  expect(await db.invoices.where('partyId').equals(a).toArray()).toMatchObject([{ partyId: a, partyName: 'مورد ألف', total: 500 }]);
  expect(await db.invoices.where('partyId').equals(b).toArray()).toMatchObject([{ partyId: b, partyName: 'مورد باء', total: 960 }]);
  expect((await db.suppliers.get(a)).balance).toBe(200);
  expect((await db.suppliers.get(b)).balance).toBe(200);
  expect(stockOf(await db.items.get(id), 1)).toBe(13);
  expect((await db.items.get(id)).costPrice).toBe(112.31);
  const sale = await saveInvoice(invoice('sale', null, [{...line(id, 10, 170), cost:112.31}]));
  expect((await db.invoices.get(sale.id)).partyId).toBeNull();
  expect(stockOf(await db.items.get(id), 1)).toBe(3);
  expect(stockOf(await db.items.get(id), 2)).toBe(4);
  expect((await db.suppliers.get(a)).balance).toBe(200);
  expect((await db.suppliers.get(b)).balance).toBe(200);
  expect(await db.items.count()).toBe(1);
});

it('requires a real supplier even for a fully paid purchase without altering the old stock', async () => {
  const id = await addItem();
  await expect(saveInvoice(invoice('purchase', null, [line(id, 3, 100)]))).rejects.toThrow('اختار موردًا');
  await expect(saveInvoice(invoice('purchase', 99999, [line(id, 3, 100)]))).rejects.toThrow('اختار موردًا');
  expect(await db.invoices.count()).toBe(0);
  expect(stockOf(await db.items.get(id), 1)).toBe(0);
});

it('checks total base quantity across multiple lines at save time and respects the existing oversell setting', async () => {
  const a = await addSupplier('مورد');
  const id = await addItem();
  await saveInvoice(invoice('purchase', a, [line(id, 3, 100)]));
  const sale = invoice('sale', null, [line(id, 2, 150), line(id, 2, 130)].map(l=>({...l,cost:100})));
  expect(await getSetting('preventOversell', true)).toBe(true);
  await expect(saveInvoice(sale)).rejects.toThrow('الرصيد المجمّع');
  expect(stockOf(await db.items.get(id), 1)).toBe(3);
  await setSetting('preventOversell', false);
  await saveInvoice(sale);
  expect(stockOf(await db.items.get(id), 1)).toBe(-1);
});

it('converts an older supplierless order only after choosing its supplier and keeps new orders tied to their existing supplier', async () => {
  const a = await addSupplier('مورد أ');
  const b = await addSupplier('مورد ب');
  const id = await addItem();
  const doc = invoice('po', null, [line(id, 3, 100)]);
  const old = await db.invoices.add({ ...doc, status: 'po', day: today(), number: 'TEST-OLD' });
  await expect(convertPurchaseOrder(old, {})).rejects.toThrow('اختار موردًا');
  const changed = await convertPurchaseOrder(old, { supplierId: a });
  expect((await db.invoices.get(changed.id)).partyId).toBe(a);
  const fresh = await savePurchaseOrder(invoice('po', b, [line(id, 2, 130)]));
  const converted = await convertPurchaseOrder(fresh.id, { supplierId: a });
  expect((await db.invoices.get(converted.id)).partyId).toBe(b);
  expect(stockOf(await db.items.get(id), 1)).toBe(5);
});
