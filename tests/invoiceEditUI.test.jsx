import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, ensureChartOfAccounts, saveInvoice } from '../src/db';
import InvoiceEdit from '../src/pages/InvoiceEdit';
import InvoiceView from '../src/pages/InvoiceView';
import Invoices from '../src/pages/Invoices';
import InvoiceEditor from '../src/components/InvoiceEditor';

vi.mock('../src/auth', () => ({
  useAuth: () => ({ user: { role: 'admin', id: 1, name: 'مدير' }, activeBranch: 1 }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root, scrollToRow, originalScroll;
beforeEach(async () => {
  await Promise.all(db.tables.map(t => t.clear()));
  await ensureChartOfAccounts();
  await db.users.put({ id: 1, name:'مدير', role:'admin', pin:'test-9876' });
  originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  scrollToRow = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollToRow });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
  else delete HTMLElement.prototype.scrollIntoView;
});

async function waitFor(assertion) {
  await vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  }, { interval: 20, timeout: 3000 });
}

it.each(['sale', 'purchase'])('opens a saved %s from the invoice page, edits and verifies on return', async type => {
  const sale = type === 'sale';
  const itemId = await db.items.add({ name: 'صنف شاشة وهمي', costPrice: 50, salePrice: 100, stocks: { 1: 8 } });
  const { id } = await saveInvoice({
    type, branchId: 1, partyId: sale ? null : await db.suppliers.add({ name: 'مورد اختبار', balance: 0 }), lines: [{ itemId, name: 'صنف شاشة وهمي', unit: 'قطعة', factor: 1, qty: 2, cost: 50, price: 100 }],
    subtotal: 200, discount: 0, tax: 0, total: 200, paid: 200, remaining: 0, userName: 'مدير',
    profit: sale ? 100 : 0,
  });
  await act(async () => root.render(<MemoryRouter initialEntries={['/invoices/' + id]}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/invoices/:id" element={<InvoiceView />} />
      <Route path="/invoices/:id/edit" element={<InvoiceEdit />} />
    </Routes>
  </MemoryRouter>));
  const button = text => [...host.querySelectorAll('button')].find(b => b.textContent.includes(text));
  await waitFor(() => expect(button('تعديل الفاتورة')).toBeDefined());
  await act(async () => button('تعديل الفاتورة').click());
  await waitFor(() => expect(host.querySelector('#invoice-edit-reason')).not.toBeNull());
  const reason = host.querySelector('#invoice-edit-reason');
  const price = [...host.querySelectorAll('input[type=number]')].find(e => e.value === '100');
  const paid = [...host.querySelectorAll('input[type=number]')].find(e => e.value === '200');
  expect(price).toBeTruthy();
  expect(paid).toBeTruthy();
  expect(button('حفظ التعديل').disabled).toBe(true);
  const set = (element, value) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => {
    set(price, '120');
    set(paid, '240');
    set(reason, 'تصحيح السعر');
  });
  expect(button('حفظ التعديل').disabled).toBe(false);
  await act(async () => button('حفظ التعديل').click());
  await waitFor(() => expect(host.querySelector('#approval-pin')).not.toBeNull());
  expect((await db.invoices.get(id)).total).toBe(200);
  await act(async () => set(host.querySelector('#approval-pin'), 'test-9876'));
  await waitFor(() => expect(button('اعتماد وتنفيذ').disabled).toBe(false));
  await act(async () => button('اعتماد وتنفيذ').click());
  await waitFor(() => expect(host.querySelector('[role=status]')?.textContent).toContain('تم حفظ تعديل الفاتورة'));
  expect(await db.invoices.get(id)).toMatchObject({ total: 240, paid: 240, editRevision: 1 });
});

it.each(['sale', 'purchase'])('reveals the appended %s row without moving focus away from sticky search', async type => {
  const sale = type === 'sale';
  const itemId = await db.items.add({ name: 'صنف قديم', code: 'FIRST', costPrice: 50, salePrice: 100, stocks: { 1: 120 } });
  await db.items.add({ name: 'جراب تجربة البحث الثابت', code: 'STICKY-CASE', costPrice: 50, salePrice: 100, stocks: { 1: 30 } });
  const { id } = await saveInvoice({
    type, branchId: 1, partyId: sale ? null : await db.suppliers.add({ name: 'مورد اختبار', balance: 0 }), lines: Array.from({ length: 45 }, () => ({
      itemId, name: 'صنف قديم', unit: 'قطعة', factor: 1, qty: 1, cost: 50, price: 100,
    })),
    subtotal: 4500, discount: 0, tax: 0, total: 4500, paid: 4500, remaining: 0, userName: 'مدير',
    profit: sale ? 2250 : 0,
  });
  await act(async () => root.render(<MemoryRouter initialEntries={['/invoices/' + id + '/edit']}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes><Route path="/invoices/:id/edit" element={<InvoiceEdit />} /></Routes>
  </MemoryRouter>));
  await waitFor(() => expect(host.querySelectorAll('.invoice-lines .cart-line')).toHaveLength(46));
  const bar = host.querySelector('.invoice-search-sticky');
  const search = bar.querySelector('input[aria-label="ابحث عن صنف بالاسم أو الكود"]');
  expect(bar.parentElement).toBe(host.querySelector('.invoice-pos-grid'));
  expect(bar.parentElement.querySelector('.invoice-lines').contains(search)).toBe(false);
  const focus = vi.spyOn(search, 'focus');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'STICKY-CASE');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(() => expect(bar.querySelector('button.invoice-search-option')?.textContent).toContain('جراب تجربة'));
  await act(async () => bar.querySelector('button.invoice-search-option').click());
  const rows = host.querySelectorAll('.invoice-lines .cart-line');
  expect(rows).toHaveLength(47);
  expect(rows[46].textContent).toContain('جراب تجربة');
  expect(rows[46].classList.contains('invoice-line-recent')).toBe(true);
  expect(scrollToRow.mock.contexts).toEqual([rows[46]]);
  expect(scrollToRow).toHaveBeenCalledWith({ block: 'center', inline: 'nearest', behavior: 'auto' });
  expect(search.value).toBe('');
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(await db.invoices.count()).toBe(1);
  expect((await db.invoices.get(id)).lines).toHaveLength(45); // UI is unsaved
});

it('opens only the selected supplier invoices and starts a purchase with that supplier already selected', async () => {
  const a = await db.suppliers.add({ name: 'المورد الأول', balance: 0 });
  const b = await db.suppliers.add({ name: 'المورد الثاني', balance: 0 });
  const itemId = await db.items.add({ name: 'كابل جديد', code: 'CB-TEST-UI', costPrice: 100, salePrice: 160, stocks: { 1: 0 } });
  for (const partyId of [a, b]) await saveInvoice({
    type: 'purchase', branchId: 1, partyId, lines: [{ itemId, qty: 2, price: 100, factor: 1, cost: 100 }],
    subtotal: 200, discount: 0, tax: 0, total: 200, paid: 200, remaining: 0,
  });
  await act(async () => root.render(<MemoryRouter initialEntries={['/invoices?type=purchase&supplier=' + a]}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/invoices" element={<Invoices />} />
      <Route path="/purchase" element={<InvoiceEditor type="purchase" />} />
      <Route path="/invoices/:id" element={<InvoiceView />} />
    </Routes>
  </MemoryRouter>));
  await waitFor(() => expect(host.querySelector('tbody')?.textContent).toContain('المورد الأول'));
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  expect(host.querySelector('tbody').textContent).not.toContain('المورد الثاني');
  await waitFor(() => expect(host.querySelector('a[href^="/purchase"]')).not.toBeNull());
  await act(async () => host.querySelector('a[href^="/purchase"]').click());
  await waitFor(() => expect(host.textContent).toContain('المورد الأول'));
  expect(host.querySelector('h1')?.textContent).toContain('فاتورة شراء جديدة');
  const search = host.querySelector('.invoice-search-sticky input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'CB-TEST-UI');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(() => expect(host.querySelector('.invoice-search-option')).not.toBeNull());
  await act(async () => host.querySelector('.invoice-search-sticky .invoice-search-option').click());
  const save = [...host.querySelectorAll('button')].find(b => b.textContent.includes('حفظ الفاتورة'));
  await act(async () => save.click());
  await vi.waitFor(async () => expect(await db.invoices.where('partyId').equals(a).count()).toBe(2));
  expect(await db.invoices.where('partyId').equals(b).count()).toBe(1);
});

it('saves a cash sale through POS while the browser reports no network', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    const item = { name: 'صنف دون اتصال', code: 'OFFLINE-POS', stocks: { 1: 5 }, costPrice: 30, salePrice: 100 };
    const itemId = await db.items.add(item);
    await act(async () => root.render(<MemoryRouter initialEntries={['/pos']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/pos" element={<InvoiceEditor type="sale" />} />
        <Route path="/invoices/:id" element={<InvoiceView />} />
      </Routes>
    </MemoryRouter>));
    const search = host.querySelector('.invoice-search-sticky input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'OFFLINE-POS');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitFor(() => expect(host.querySelector('.invoice-search-option')).not.toBeNull());
    await act(async () => host.querySelector('.invoice-search-option').click());
    const save = [...host.querySelectorAll('button')].find(b => b.textContent.includes('حفظ الفاتورة'));
    await act(async () => save.click());
    await waitFor(() => expect(host.querySelector('h1')?.textContent).toMatch(/فاتورة S/));
    const [invoice] = await db.invoices.toArray();
    expect(invoice).toMatchObject({ type: 'sale', total: 100, paid: 100 });
    expect((await db.items.get(itemId)).stocks[1]).toBe(4);
  } finally { online.mockRestore(); }
});
