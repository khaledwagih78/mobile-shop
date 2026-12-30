import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, saveReturn } from '../src/db';

describe('sale return linked to its sale', () => {
  let sale, itemId, adminId, cashierId;
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    adminId = await db.users.add({ name: 'a', role: 'admin', pin: '9999' });
    cashierId = await db.users.add({ name: 'c', role: 'cashier', pin: '8888' });
    itemId = await db.items.add({ name: 'شاشة', stocks: { 1: 5 }, costPrice: 50 });
    const doc = { type: 'sale', number: 'S-1', status: 'active', partyId: null, discount: 20, lines: [{ itemId, name: 'شاشة', qty: 2, price: 100, factor: 1 }] };
    sale = { ...doc, id: await db.invoices.add(doc) };
  });
  const ret = (qty, price, extra = {}) => ({
    type: 'sale_return', branchId: 1, partyId: null, userId: cashierId, total: qty * price, paid: qty * price, remaining: 0, discount: 0,
    lines: [{ itemId, name: 'شاشة', qty, price, factor: 1, saleInvoiceId: sale.id, saleNumber: 'S-1' }], ...extra,
  });
  it('allows the sold quantity once only', async () => {
    await saveReturn(ret(1, 90));
    await expect(saveReturn(ret(2, 90))).rejects.toThrow('المتاح للمرتجع');
    await saveReturn(ret(1, 90));
    await expect(saveReturn(ret(1, 90))).rejects.toThrow('المتاح للمرتجع');
  });
  it('rejects refunding more than was paid', async () => {
    await expect(saveReturn(ret(2, 100))).rejects.toThrow('قيمة المرتجع');
  });
  it('lets only the manager return without an invoice', async () => {
    const lines = [{ itemId, name: 'شاشة', qty: 1, price: 90, factor: 1 }];
    await expect(saveReturn(ret(1, 90, { lines }))).rejects.toThrow('اختار فاتورة البيع');
    await saveReturn(ret(1, 90, { lines, userId: adminId }));
  });
});
