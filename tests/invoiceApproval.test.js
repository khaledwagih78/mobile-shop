import { beforeEach, expect, it, vi } from 'vitest';
import { db, ensureChartOfAccounts, saveInvoice, editSavedInvoice, cancelInvoice, restoreInvoice,
  invoiceRevision, stockOf, setSetting } from '../src/db';
import { REVIEW_KIND, combineReviewEvents } from '../src/operationReview';

const manager = { id:15, name:'مدير اختبار', role:'admin', pin:'synthetic-manager-approval' };
const worker = { id:18, name:'موظف اختبار', role:'sales', perms:['cancelInvoice'], branchId:1, pin:'synthetic-worker' };
const credentials = { managerId:manager.id, pin:manager.pin };
beforeEach(async () => {
  localStorage.clear();
  for (const t of db.tables) await t.clear();
  await ensureChartOfAccounts();
  await db.users.bulkPut([manager, worker]);
});
async function fixture() {
  const itemId = await db.items.add({ stocks:{1:10},costPrice:20,salePrice:50,name:'صنف تجربة' });
  const { id } = await saveInvoice({ type:'sale',branchId:1,userId:worker.id,userName:worker.name,
    lines:[{ itemId, name:'صنف تجربة',qty:1,price:50,cost:20,factor:1 }], subtotal:50,total:50,paid:50,remaining:0, discount:0,tax:0 });
  return [await db.invoices.get(id),itemId];
}
const snapshot = async (invoiceId,itemId) => ({ invoice:await db.invoices.get(invoiceId),
  stock:stockOf(await db.items.get(itemId),1), moves:await db.stockMoves.count(),
  journals:await db.journalEntries.count(), audit:await db.auditLog.count(), queue:await db.syncQueue.count() });
const changes = inv => ({ lines:inv.lines.map(l=>({...l,qty:2})), paid:100,discount:0,reason:'تصحيح الكمية' });

it('rejects absent, wrong or default manager PIN without touching invoice, stock, journal or outbox', async () => {
  const [inv,itemId] = await fixture();
  const before = await snapshot(inv.id,itemId);
  const apply = approval => editSavedInvoice(inv.id, changes(inv), manager, invoiceRevision(inv), approval);
  await expect(apply()).rejects.toThrow('موافقة المدير');
  await expect(apply({managerId:manager.id,pin:'invalid-test'})).rejects.toThrow('موافقة المدير');
  await db.users.update(manager.id,{pin:'1234'});
  await expect(apply({managerId:manager.id,pin:'1234'})).rejects.toThrow('افتراضي');
  expect(await snapshot(inv.id,itemId)).toEqual(before);
});

it('records approval with exact predecessor and reason before edit; old credential replay moves nothing', async () => {
  const [inv,itemId] = await fixture();
  localStorage.setItem('kerp_user',String(manager.id));
  const rev=invoiceRevision(inv);
  await editSavedInvoice(inv.id, changes(inv), manager, rev, credentials);
  const after=await snapshot(inv.id,itemId);
  expect(after.invoice).toMatchObject({ id:inv.id,number:inv.number,total:100 });
  expect(after.stock).toBe(8);
  expect(after.journals).toBe(3);
  await expect(editSavedInvoice(inv.id,changes(inv),manager,rev,credentials)).rejects.toThrow('اتغيرت');
  expect(await snapshot(inv.id,itemId)).toEqual(after);
  const log=await db.auditLog.where('action').equals('update').first();
  expect(log).toMatchObject({ userId:manager.id,branchId:1,details:{
    reason:'تصحيح الكمية',approval:{ managerId:manager.id,revision:rev,action:'edit',mode:'local-manager-v1' },
    before:{total:50},after:{total:100} } });
  const event=combineReviewEvents(await db.syncQueue.toArray(),[]).find(e=>e.action==='update'&&e.entityType==='invoices');
  expect(event).toMatchObject({ reviewKind:REVIEW_KIND,details:{ reason:'تصحيح الكمية',before:{total:50},total:100,approval:{managerId:manager.id}} });
  expect(JSON.stringify(log)).not.toContain(credentials.pin);
  expect(JSON.stringify(event)).not.toContain(credentials.pin);
});

it('preserves employee cancellation permission only with an actual manager, reason and any existing operations password; restore needs fresh approval', async () => {
  const [inv,itemId] = await fixture();
  localStorage.setItem('kerp_user',String(worker.id));
  await setSetting('opPassword','synthetic-operation-password');
  const rev=invoiceRevision(inv);
  const before=await snapshot(inv.id,itemId);
  await expect(cancelInvoice(inv.id,worker,rev,'',credentials)).rejects.toThrow('سبب');
  await expect(cancelInvoice(inv.id,worker,rev,'سبب مقبول',credentials)).rejects.toThrow('كلمة سر');
  const fullApproval={...credentials,opPassword:'synthetic-operation-password'};
  await expect(cancelInvoice(inv.id,manager,rev,'سبب مقبول',fullApproval)).rejects.toThrow('سجّل الدخول');
  expect(await snapshot(inv.id,itemId)).toEqual(before);
  await cancelInvoice(inv.id,worker,rev,'إلغاء بموافقة',fullApproval);
  const cancelled=await snapshot(inv.id,itemId);
  expect(cancelled.invoice.status).toBe('cancelled');
  expect(cancelled.stock).toBe(10);
  await expect(cancelInvoice(inv.id,worker,rev,'إعادة طلب',fullApproval)).rejects.toThrow('بالفعل');
  expect(await snapshot(inv.id,itemId)).toEqual(cancelled);
  await expect(restoreInvoice(inv.id,worker,rev,'استرجاع',fullApproval)).rejects.toThrow('اتغيرت');
  await restoreInvoice(inv.id,worker,invoiceRevision(cancelled.invoice),'استرجاع بموافقة',fullApproval);
  expect((await db.invoices.get(inv.id)).status).toBe('active');
  expect(stockOf(await db.items.get(itemId),1)).toBe(9);
  const cancelLog=await db.auditLog.where('action').equals('cancel').first();
  expect(cancelLog).toMatchObject({ userId:worker.id,branchId:1,details:{
    reason:'إلغاء بموافقة',approval:{managerId:manager.id},before:{status:'active'},after:{status:'cancelled'} } });
  expect(JSON.stringify(cancelLog)).not.toContain(fullApproval.opPassword);
});

it('pauses manager-PIN guessing after five misses, even for the right PIN, then recovers', async () => {
  const [inv] = await fixture();
  const apply = approval => editSavedInvoice(inv.id, changes(inv), manager, invoiceRevision(inv), approval);
  for (let i = 0; i < 5; i++) await expect(apply({ managerId: manager.id, pin: 'guess-' + i })).rejects.toThrow('موافقة المدير');
  await expect(apply(credentials)).rejects.toThrow('محاولات كتير');
  const later = Date.now() + 61_000;
  const spy = vi.spyOn(Date, 'now').mockReturnValue(later);
  localStorage.setItem('kerp_user', String(manager.id));
  await apply(credentials);
  spy.mockRestore();
  expect((await db.invoices.get(inv.id)).editRevision).toBe(1);
});
