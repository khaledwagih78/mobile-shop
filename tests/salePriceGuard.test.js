import { beforeEach, expect, it, vi } from 'vitest';
import { db, saveInvoice, editSavedInvoice, invoiceRevision, ensureChartOfAccounts, stockOf, convertQuote, saveQuote } from '../src/db';
import { inspectSalePrices } from '../src/salePriceGuard';

let itemId, managerId, cashierId, delegateId;
beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  localStorage.clear();
  await ensureChartOfAccounts();
  await db.users.put({ id:1, role:'admin', name:'مدير اختبار', pin:'test-9876' });
  managerId = 1;
  cashierId = await db.users.add({ role:'sales', name:'موظف اختبار' });
  delegateId = await db.users.add({ role:'sales', name:'موظف مخول', perms:['sellBelowCost'] });
  itemId = await db.items.add({ name:'اسكرينة', stocks:{1:10}, costPrice:10, salePrice:30 });
});
const row = (over={}) => ({ itemId, name:'اسكرينة', qty:1, factor:1, unit:'قطعة', price:30, cost:10, ...over });
const invoice = (rows, { userId=cashierId, discount=0, pricingExceptionReason, ...over }={}) => {
  const subtotal=rows.reduce((a,l)=>a+(Number(l.price)||0)*l.qty,0), total=subtotal-discount;
  return { type:'sale', branchId:1, userId, userName:'اختبار', lines:rows, subtotal, discount, tax:0, total, paid:total, remaining:0, pricingExceptionReason, ...over };
};
const state = async () => ({ item:await db.items.get(itemId), inv:await db.invoices.toArray(), accounts:await db.journalEntries.toArray(), moves:await db.stockMoves.toArray(), audit:await db.auditLog.toArray(), sync:await db.syncQueue.toArray() });
it('blocks blank, accidental zero even with zero cost, and below cost after discounts without mutations', async () => {
  const snapshot=await state();
  for (const [rows, opts] of [
    [[row({ price:'' })], {}],
    [[row({ price:0 })], {}],
    [[row({ price:15 })], { discount:6 }],
    [[row({price:0})], { pricingExceptionReason:'هدية' }],
  ]) {
    await expect(saveInvoice(invoice(rows, opts))).rejects.toThrow(/سعر البيع|سعر بيع/);
    expect(await state()).toEqual(snapshot);
  }
  await db.items.update(itemId,{ costPrice:0 });
  const zeroSnapshot=await state();
  await expect(saveInvoice(invoice([row({price:0,cost:0})]))).rejects.toThrow(/سعر الشراء|صفر/);
  expect(await state()).toEqual(zeroSnapshot);
  expect(inspectSalePrices([row({price:10,cost:0})]).unknownCosts).toHaveLength(1);
  // No purchase price, no save: nothing moves and the message names the item.
  await expect(saveInvoice(invoice([row({price:10,cost:0})]))).rejects.toThrow(/سعر الشراء/);
  expect(await state()).toEqual(zeroSnapshot);
  await db.items.update(itemId,{ costPrice:4 });
  await saveInvoice(invoice([row({price:10,cost:4})]));
  expect(stockOf(await db.items.get(itemId),1)).toBe(9);
});
it('allows ordinary discounted/wholesale sales offline and records approved gifts without changing catalog', async () => {
  const offline = vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  try {
    await saveInvoice(invoice([row({ price:15 })], { discount:5 })); // net equals cost
    await expect(saveInvoice(invoice([row({ price:0 })], { userId:managerId }))).rejects.toThrow(/سبب استثناء/);
    const gift = await saveInvoice(invoice([row({ price:15 }), row({ price:0 })], { userId:delegateId, pricingExceptionReason:'هدية مع عرض' }));
    const doc=await db.invoices.get(gift.id);
    expect(doc.lines.map(l=>[l.qty,l.price])).toEqual([[1,15],[1,0]]);
    expect(doc.pricingException).toMatchObject({ approvedById:delegateId, reason:'هدية مع عرض', lines:[{index:1,kind:'zero'}] });
    expect(doc).not.toHaveProperty('pricingExceptionReason');
    expect(await db.auditLog.where('action').equals('create').filter(x=>x.details.pricingException?.reason==='هدية مع عرض').count()).toBe(1);
    expect(await db.items.get(itemId)).toMatchObject({ stocks:{1:7}, salePrice:30, costPrice:10 });
    for (const e of await db.journalEntries.toArray()) expect(e.totalDebit).toBe(e.totalCredit);
  } finally { offline.mockRestore(); }
});
it('rechecks actual stock cost at posting and ignores forged approval metadata', async () => {
  await expect(saveInvoice(invoice([row({price:5,cost:0})], { pricingException:{approvedById:managerId} }))).rejects.toThrow(/أقل من التكلفة/);
  expect(await db.invoices.count()).toBe(0);
});
it('requires an explicit new exception reason on saved invoice price or discount changes', async () => {
  const { id }=await saveInvoice(invoice([row()]));
  const original=await db.invoices.get(id);
  const actor=await db.users.get(managerId);
  const approval={managerId, pin:'test-9876'};
  const changes={lines:[row({price:15})],discount:6,paid:9,reason:'تصحيح السعر'};
  const snapshot=await state();
  await expect(editSavedInvoice(id,changes,actor,invoiceRevision(original),approval)).rejects.toThrow(/سبب استثناء/);
  expect(await state()).toEqual(snapshot);
  await editSavedInvoice(id,{...changes,pricingExceptionReason:'عرض معتمد'},actor,invoiceRevision(original),approval);
  expect(await db.invoices.get(id)).toMatchObject({ total:9, pricingException:{ reason:'عرض معتمد', approvedById:managerId } });
});
it('quote conversion authorizes the person performing sale, not the quote author', async () => {
  const { id }=await saveQuote({ ...invoice([row({price:0})],{ userId:managerId }), type:'quote' });
  await expect(convertQuote(id,'غير مخوّل',{ userId:cashierId, pricingExceptionReason:'هدية' })).rejects.toThrow(/مخوّل/);
  expect((await db.invoices.get(id)).status).not.toBe('converted');
  const res=await convertQuote(id,'مدير',{ userId:managerId, pricingExceptionReason:'هدية معتمدة' });
  expect(await db.invoices.get(res.id)).toMatchObject({ pricingException:{ approvedById:managerId } });
});
