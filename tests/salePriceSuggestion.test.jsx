import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InvoiceEditor from '../src/components/InvoiceEditor';
import { db, ensureChartOfAccounts } from '../src/db';
import { getSaleLinePrice } from '../src/saleLinePrice';

vi.mock('../src/auth', () => ({
  useAuth: () => ({ user: { role: 'admin', id: 1, name: 'مدير' }, activeBranch: 1 }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;

beforeEach(async () => {
  localStorage.clear();
  await Promise.all(db.tables.map(t => t.clear()));
  await ensureChartOfAccounts();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const waitFor = (assertion) => vi.waitFor(async () => {
  await act(async () => {});
  assertion();
}, { interval: 20, timeout: 3500 });
const inputValue = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const item = (values = {}) => db.items.add({
  name: 'صنف وهمي', code: 'PRICE-TEST', stocks: { 1: 20 }, ...values,
});
const editor = async (type = 'sale') => act(async () => root.render(
  <MemoryRouter initialEntries={[type === 'sale' ? '/pos' : '/purchase']}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/pos" element={<InvoiceEditor type="sale" />} />
      <Route path="/purchase" element={<InvoiceEditor type="purchase" />} />
      <Route path="/invoices/:id" element={<p>فاتورة محفوظة</p>} />
    </Routes>
  </MemoryRouter>,
));
const search = () => host.querySelector('.invoice-search-sticky input');
const result = () => host.querySelector('.invoice-search-sticky button.invoice-search-option');
const price = () => host.querySelectorAll('.invoice-lines .cart-line input[type=number]')[1];
const save = () => [...host.querySelectorAll('button')].find(b => b.textContent.includes('حفظ الفاتورة'));
const findItem = async () => {
  await act(async () => inputValue(search(), 'PRICE-TEST'));
  await waitFor(() => expect(result()).not.toBeNull());
};

it('prefers specific recorded prices, suggests a rounded markup per piece and leaves missing values blank', () => {
  expect(getSaleLinePrice({ customerPrice: 95, salePrice: 100, costPrice: 80 })).toEqual({ price: 95, priceSuggested: false });
  expect(getSaleLinePrice({ customerPrice: 0, salePrice: 100, costPrice: 80 })).toEqual({ price: 0, priceSuggested: false });
  expect(getSaleLinePrice({ salePrice: 90, costPrice: 80 })).toEqual({ price: 90, priceSuggested: false });
  expect(getSaleLinePrice({ costPrice: 14.98, factor: 5 })).toEqual({ price: 97.35, priceSuggested: true });
  expect(getSaleLinePrice({ salePrice: '', costPrice: 0 })).toEqual({ price: '', priceSuggested: false });
});

it('shows and applies the suggestion, respects package size, then saves a cashier override without editing the catalog', async () => {
  const id = await item({ salePrice: 0, costPrice: 100, units: [{ name: 'عبوة', factor: 5 }] });
  await editor();
  await findItem();
  expect(result().textContent).toContain('130');
  expect(result().textContent).toContain('مقترح');
  await act(async () => result().click());
  expect(price().value).toBe('130');
  const unit = host.querySelector('.invoice-lines .cart-line select');
  await act(async () => {
    unit.value = 'عبوة';
    unit.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(price().value).toBe('650');
  await act(async () => inputValue(price(), '675'));
  expect(host.querySelector('.invoice-lines').textContent).not.toContain('سعر مقترح');
  await act(async () => save().click());
  await waitFor(() => expect(host.textContent).toContain('فاتورة محفوظة'));
  const [saved] = await db.invoices.toArray();
  expect(saved).toMatchObject({ type: 'sale', total: 675 });
  expect(saved.lines[0]).toMatchObject({ itemId: id, qty: 1, factor: 5, price: 675 });
  expect(saved.lines[0]).not.toHaveProperty('priceOverridden');
  expect((await db.items.get(id))).toMatchObject({ salePrice: 0, costPrice: 100, stocks: { 1: 15 } });
});

it('shows a stored sale price without replacing it with the cost markup', async () => {
  await item({ salePrice: 140, costPrice: 100 });
  await editor();
  await findItem();
  expect(result().textContent).toContain('140');
  expect(result().textContent).not.toContain('مقترح');
  await act(async () => result().click());
  expect(price().value).toBe('140');
});

it('requires a price when both recorded price and cost are missing', async () => {
  const id = await item({ salePrice: 0 });
  await editor();
  await findItem();
  expect(result().textContent).toContain('سعر البيع غير محدد');
  await act(async () => result().click());
  expect(price().value).toBe('');
  await act(async () => save().click());
  expect(host.textContent).toContain('حدّد سعر البيع');
  expect(await db.invoices.count()).toBe(0);
  await act(async () => inputValue(price(), '75'));
  await act(async () => save().click());
  await waitFor(() => expect(host.textContent).toContain('تكلفة الشراء غير محددة'));
  expect(await db.invoices.count()).toBe(0);
  await act(async () => { await db.items.update(id,{costPrice:50}); });
  const refresh = [...host.querySelectorAll('button')].find(b => b.textContent.includes('تحديث التكلفة الناقصة'));
  await waitFor(() => expect(refresh).toBeTruthy());
  await act(async () => refresh.click());
  await waitFor(() => expect(host.textContent).not.toContain('تحديث التكلفة الناقصة من المخزون'));
  expect(price().value).toBe('75');
  await act(async () => save().click());
  await waitFor(() => expect(host.textContent).toContain('فاتورة محفوظة'));
  expect((await db.invoices.toArray())[0]).toMatchObject({total:75,profit:25,lines:[{cost:50,price:75}]});
});

it('does not apply the sale suggestion in the purchasing editor', async () => {
  await item({ salePrice: 0, costPrice: 100 });
  await editor('purchase');
  await findItem();
  expect(result().textContent).not.toContain('مقترح');
  await act(async () => result().click());
  expect(price().value).toBe('100');
});
