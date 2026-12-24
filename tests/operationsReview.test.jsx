import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, ensureChartOfAccounts, queueSync, saveInvoice, stockOf } from '../src/db';
import { combineReviewEvents, createReviewEvent, REVIEW_KIND } from '../src/operationReview';
import OperationsReview from '../src/pages/OperationsReview';

const auth = vi.hoisted(() => ({ role:'admin' }));
vi.mock('../src/auth', () => ({ useAuth:() => ({ user:{ role:auth.role, id:73 }, branches:[{ id:1,name:'الرئيسي' }] }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
beforeEach(async () => {
  localStorage.clear(); auth.role = 'admin';
  for (const table of db.tables) await table.clear();
  await ensureChartOfAccounts();
  await db.users.put({ id:73, role:'admin', name:'المدير الاختباري', pin:'test-9876' });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = () => act(async () => root.render(<MemoryRouter future={{ v7_startTransition:true, v7_relativeSplatPath:true }}><OperationsReview /></MemoryRouter>));
const waitFor = f => vi.waitFor(async () => { await act(async () => {}); f(); });
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);

it('stores the offline sale and creates one review; reviewing never alters the receipt or stock', async () => {
  const online = vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  try {
    const itemId = await db.items.add({ name:'اختبار', stocks:{1:3},costPrice:30 });
    const { id } = await saveInvoice({ type:'sale', branchId:1, userId:73, userName:'موظف اختبار',
      lines:[{ itemId,name:'اختبار',qty:1,price:50,cost:30 }], subtotal:50,total:50,paid:50,remaining:0 });
    expect(stockOf(await db.items.get(itemId),1)).toBe(2);
    const before = await db.invoices.get(id);
    const rows = await db.syncQueue.toArray();
    const event = rows.find(r=>r.reviewEvent?.entityId === id).reviewEvent;
    expect(event).toMatchObject({ reviewKind:REVIEW_KIND, entityType:'invoices', entityId:id, userName:'موظف اختبار' });
    expect(combineReviewEvents(rows,[event])).toHaveLength(1);
    await render();
    await waitFor(()=>expect(button('اختيار هذا الجهاز للمراجعة التجريبية')).toBeDefined());
    await act(async ()=>button('اختيار هذا الجهاز للمراجعة التجريبية').click());
    await waitFor(()=>expect(host.textContent).toContain('موظف اختبار'));
    await act(async ()=>button('تمت المراجعة').click());
    await waitFor(()=>expect(host.textContent).toContain('بانتظار المراجعة: 0'));
    expect(await db.invoices.get(id)).toEqual(before);
    expect(stockOf(await db.items.get(itemId),1)).toBe(2);
  } finally { online.mockRestore(); }
});
it('does not show the inbox to a non-admin and does not copy secrets into projected rows', async () => {
  await queueSync('users','add',{ id:1, name:'test', pin:'sensitive', password:'sensitive' });
  const event = (await db.syncQueue.toArray())[0].reviewEvent;
  expect(event.details).toEqual({});
  expect(JSON.stringify(event)).not.toContain('sensitive');
  expect(createReviewEvent({ table:'journalEntries', op:'add', payload:{refType:'invoice'} })).toBeNull();
  auth.role = 'cashier';
  await render();
  expect(host.textContent).toContain('المراجعة من حساب المدير فقط');
  expect(button('اختيار هذا الجهاز للمراجعة التجريبية')).toBeUndefined();
});
