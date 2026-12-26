import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, today, setSetting } from '../src/db';
import { webcrypto } from 'node:crypto';
import { configureProfitPassword, unlockProfit, lockProfit } from '../src/profitGate';
import InvoiceEditor from '../src/components/InvoiceEditor';
import Dashboard from '../src/pages/Dashboard';
import ProfitReports from '../src/pages/ProfitReports';
import Reports from '../src/pages/Reports';
import Analytics from '../src/pages/Analytics';

let authUser;
vi.mock('../src/auth', () => ({
  useAuth: () => ({ user: authUser, activeBranch: 1, branches: [{ id: 1, name: 'فرع الاختبار' }] }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root;
beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  await setSetting('lastBackupAt', new Date().toISOString());
  authUser = { role: 'admin', id: 1, name: 'مدير', pin: '123-test' };
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  localStorage.setItem('kerp_user', '1');
  await db.users.add(authUser);
  await configureProfitPassword(authUser, '123-test', 'test-unique-password');
  expect(await unlockProfit(authUser, 'test-unique-password')).toBe(true);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  lockProfit();
  vi.unstubAllGlobals();
  localStorage.clear();
  host.remove();
});

async function waitFor(assertion) {
  await vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  }, { interval: 20, timeout: 3000 });
}

async function open(path = '/') {
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/" element={<Dashboard />} />
      <Route path="/profit-reports" element={<ProfitReports />} />
      <Route path="/pos" element={<InvoiceEditor type="sale" />} />
      <Route path="/reports" element={<Reports />} />
      <Route path="/analytics" element={<Analytics />} />
      <Route path="/invoices/:id" element={<p>تم فتح الفاتورة</p>} />
    </Routes>
  </MemoryRouter>));
}

const kpi = (phrase) => [...host.querySelectorAll('.kpi')].find(x => x.querySelector('.label')?.textContent === phrase);
const seed = async () => {
  const day = today();
  const itemId = await db.items.add({ name: 'شاحن اختبار', stocks: { 1: 1 }, minStock: 2, costPrice: 50 });
  const doc = { day, branchId: 1, status: 'active', createdAt: new Date().toISOString(),
    lines: [{ itemId, name: 'شاحن اختبار', qty: 2, cost: 50, price: 100 }], subtotal: 200, discount: 20,
    total: 207, tax: 27, paid: 100, remaining: 107, saleChannel: 'wholesale' };
  await db.invoices.add({ ...doc, type: 'sale', number: 'S-01' });
  await db.invoices.add({ ...doc, type: 'sale_return', number: 'RS-01', tax: 13.5, total: 103.5, paid: 0, remaining: 0,
    lines: [{ ...doc.lines[0], qty: 1 }], subtotal: 100, discount: 10 });
  await db.payments.add({ day, branchId: 1, partyType: 'customer', amount: 30 });
  await db.expenses.add({ day, branchId: 1, amount: 15 });
  await db.payslips.add({ day, branchId: 1, net: 10, status: 'posted' });
};

it('shows the owner daily operating profit, collections and actionable reorder; drills to source invoice', async () => {
  await seed();
  await open();
  await waitFor(() => expect(kpi('ربح التشغيل اليوم')?.textContent).toContain('15 ج.م'));
  expect(kpi('صافي مبيعات اليوم قبل الضريبة')?.textContent).toContain('90 ج.م');
  expect(kpi('المتحصّل اليوم من العملاء')?.textContent).toContain('130 ج.م');
  expect(host.textContent).toMatch(/شاحن اختبار\s*· متبقي 1\s*· اقتراح 1/);
  await act(async () => host.querySelector('a[href="/profit-reports?period=today"]').click());
  await waitFor(() => expect(host.querySelector('.table-wrap tbody')?.textContent).toContain('RS-01'));
  const channel = host.querySelector('select');
  await act(async () => {
    channel.value = 'retail';
    channel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.textContent).not.toContain('RS-01');
  expect(host.textContent).not.toContain('ربح التشغيل المسجّل');
  await act(async () => {
    channel.value = 'wholesale';
    channel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await waitFor(() => expect(host.querySelector('.table-wrap tbody')?.textContent).toContain('RS-01'));
  const invoice = [...host.querySelectorAll('a')].find(a => a.textContent === 'S-01');
  await act(async () => invoice.click());
  expect(host.textContent).toBe('تم فتح الفاتورة');
});

it.each(['/reports', '/analytics'])('uses the consistent definitions in %s', async path => {
  await seed();
  await open(path);
  await waitFor(() => expect(kpi('مجمل الربح')?.textContent).toContain('40 ج.م'));
  expect(kpi('صافي المبيعات قبل الضريبة')?.textContent).toContain('90 ج.م');
  expect(kpi('صافي الربح')).toBeUndefined();
});

it('does not reveal sensitive owner figures without permission', async () => {
  await seed();
  authUser = { role: 'sales', id: 2, name: 'موظف' };
  await open();
  await waitFor(() => expect(kpi('صافي مبيعات اليوم قبل الضريبة')?.textContent).toContain('90 ج.م'));
  expect(kpi('ربح التشغيل اليوم')).toBeUndefined();
  expect(kpi('المتحصّل اليوم من العملاء')).toBeUndefined();
  expect(kpi('قيمة المخزون')).toBeUndefined();
});

it('records an explicitly chosen new invoice channel without changing the configured price', async () => {
  const itemId = await db.items.add({ name: 'سماعة اختبار', code: 'TEST-HEAD', stocks: { 1: 8 },
    costPrice: 40, salePrice: 100, wholesalePrice: 75, wholesaleMinQty: 2 });
  await open('/pos');
  const search = host.querySelector('input[aria-label="ابحث عن صنف بالاسم أو الكود"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'TEST-HEAD');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const itemButton = () => host.querySelector('button.invoice-search-option');
  await waitFor(() => expect(itemButton()?.textContent).toContain('سماعة اختبار'));
  await act(async () => itemButton().click());
  const channel = [...host.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'wholesale'));
  expect(channel.value).toBe('');
  await act(async () => {
    channel.value = 'wholesale';
    channel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const save = [...host.querySelectorAll('button')].find(b => b.textContent.includes('حفظ الفاتورة'));
  await act(async () => save.click());
  await waitFor(() => expect(host.textContent).toBe('تم فتح الفاتورة'));
  expect(await db.invoices.toArray()).toEqual([expect.objectContaining({
    saleChannel: 'wholesale', lines: [expect.objectContaining({ itemId, price: 100 })],
  })]);
});
