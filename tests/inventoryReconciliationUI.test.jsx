import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Accounting from '../src/pages/Accounting';
import { db, today } from '../src/db';

let user;
vi.mock('../src/auth', () => ({
  useAuth: () => ({ user, activeBranch: 1, branches: [{ id: 1, name: 'فرع الاختبار' }, { id: 2, name: 'فرع ثانٍ' }] }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
const previousMonth = day => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const waitFor = assertion => vi.waitFor(async () => {
  await act(async () => {});
  assertion();
}, { interval: 20, timeout: 3000 });
const click = text => act(async () => [...host.querySelectorAll('button')]
  .find(b => b.textContent.trim() === text).click());
const choose = (selector, value) => act(async () => {
  const element = host.querySelector(selector);
  Object.getOwnPropertyDescriptor(element.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
});
const val = key => host.querySelector(`[data-testid="${key}"]`)?.textContent;

beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  user = { id: 1, role: 'admin', name: 'مدير' };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const open = () => act(async () => root.render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
  <Routes><Route path="/" element={<Accounting />} /><Route path="/invoices/:id" element={<p>تم فتح الفاتورة</p>} /></Routes>
</MemoryRouter>));
const seed = async () => {
  await db.accounts.add({ id: 4, role: 'inventory', code: '1400', type: 'asset', name: 'المخزون' });
  await db.items.add({ name: 'شاحن', stocks: { 1: 8, 2: 3 }, costPrice: 10 });
  await db.invoices.add({ id: 51, number: 'SALE-51', branchId: 1, type: 'sale', status: 'active', day: today(), lines: [] });
  const day = today();
  const opening = previousMonth(day);
  await db.journalEntries.bulkAdd([
    { id: 1, number: 'JV-OPEN', day: opening, createdAt: opening + 'T12:00:00Z', status: 'posted',
      refType: 'opening', branchId: 1, lines: [{ accountId: 4, debit: 100, credit: 0 }] },
    { id: 2, number: 'JV-SALE', refType: 'invoice', refId: 51, refNumber: 'SALE-51', day, status: 'posted',
      branchId: 1, lines: [{ accountId: 4, debit: 0, credit: 20 }] },
    { id: 3, number: 'JV-B2', day, status: 'posted', branchId: 2, lines: [{ accountId: 4, debit: 30, credit: 0 }] },
  ]);
};

it('navigates from Accounting to a local read-only branch reconciliation with historical caveat and invoice drilldown', async () => {
  await seed();
  const before = await Promise.all([db.items.toArray(), db.journalEntries.toArray(), db.syncQueue.toArray(), db.invoices.toArray()]);
  await open();
  await click('مطابقة المخزون');
  await waitFor(() => expect(val('inventory-ledger-closing')).toContain('80'));
  expect(val('inventory-opening')).toContain('100');
  expect(val('inventory-movement')).toContain('-20');
  expect(val('inventory-current')).toContain('80');
  expect(val('inventory-gap')).toContain('0');
  expect(host.textContent).toContain('JV-OPEN');
  expect(host.textContent).toContain('JV-SALE');
  expect(host.textContent).not.toContain('JV-B2');
  expect([...host.querySelectorAll('a')].find(a => a.textContent === 'SALE-51')?.getAttribute('href')).toBe('/invoices/51');
  await choose('[aria-label="فرع المطابقة"]', '2');
  await waitFor(() => expect(val('inventory-ledger-closing')).toContain('30'));
  expect(val('inventory-current')).toContain('30');
  expect(host.textContent).toContain('JV-B2');
  expect(host.textContent).not.toContain('JV-SALE');
  await choose('[aria-label="فرع المطابقة"]', 'all');
  await waitFor(() => expect(val('inventory-ledger-closing')).toContain('110'));
  await choose('[aria-label="تاريخ بداية المطابقة"]', previousMonth(today()));
  await choose('[aria-label="تاريخ نهاية المطابقة"]', previousMonth(today()));
  await waitFor(() => expect(val('inventory-current')).toBe('غير متاح'));
  expect(val('inventory-gap')).toBe('غير متاح');
  expect(val('inventory-ledger-closing')).toContain('100');
  expect(host.textContent).toContain('لا توجد في البيانات الحالية لقطات تقييم تاريخية');
  const after = await Promise.all([db.items.toArray(), db.journalEntries.toArray(), db.syncQueue.toArray(), db.invoices.toArray()]);
  expect(after).toEqual(before);
});

it('shows actual opening carry-in and closing in the ordinary General Ledger entry point', async () => {
  await seed();
  await open();
  await click('الأستاذ العام');
  await waitFor(() => expect(host.querySelector('select option[value="4"]')).not.toBeNull());
  await choose('select', '4');
  await waitFor(() => expect(host.textContent).toContain('الرصيد حتى نهاية الفترة110 ج.م'));
  const rows = [...host.querySelectorAll('.totals .trow')];
  expect(rows[0].textContent).toContain('100');
  expect(rows[1].textContent).toContain('10');
  expect(rows[2].textContent).toContain('110');
});

it('does not calculate or reveal reconciliation when lacking required permissions', async () => {
  await seed();
  user = { id: 7, role: 'sales', name: 'موظف' };
  await open();
  await click('مطابقة المخزون');
  await waitFor(() => expect(host.textContent).toContain('تحتاج صلاحية المحاسبة وعرض التكلفة'));
  expect(val('inventory-current')).toBeUndefined();
});

it('displays but does not link a journal with a stale invoice reference', async () => {
  await seed();
  await db.invoices.update(51, { number: 'OTHER-51', branchId: 2 });
  await open();
  await click('مطابقة المخزون');
  await waitFor(() => expect(val('inventory-ledger-closing')).toContain('80'));
  expect(host.textContent).toContain('SALE-51');
  expect(host.querySelector('a[href="/invoices/51"]')).toBeNull();
});
