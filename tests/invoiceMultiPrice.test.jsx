import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, ensureChartOfAccounts, saveInvoice } from '../src/db';
import { invoiceItemAverages } from '../src/invoiceLinePrice';
import InvoiceEditor from '../src/components/InvoiceEditor';
import InvoiceView from '../src/pages/InvoiceView';

vi.mock('../src/auth', () => ({
  useAuth: () => ({ user: { role: 'admin', id: 1, name: 'مدير' }, activeBranch: 1 }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(async () => {
  localStorage.clear();
  await Promise.all(db.tables.map(table => table.clear()));
  await ensureChartOfAccounts();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const until = fn => vi.waitFor(async () => { await act(async () => {}); fn(); }, { interval: 20, timeout: 3000 });
const set = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const click = async el => act(async () => el.click());
const button = text => [...host.querySelectorAll('button')].find(el => el.textContent.includes(text));
const rows = () => [...host.querySelectorAll('.invoice-lines .cart-line')].slice(1).map(e => [...e.querySelectorAll('input[type=number]')]);

it.each(['sale', 'purchase'])('keeps three actual prices in the same %s and shows their average before and after save', async type => {
  const sale = type === 'sale';
  const itemId = await db.items.add({ name: 'اسكرينة اختبار', code: 'AVG-1', stocks: { 1: sale ? 7 : 0 }, salePrice: 50, costPrice: 10 });
  const supplier = await db.suppliers.add({ name: 'مورد اختبار', balance: 0 });
  await act(async () => root.render(<MemoryRouter initialEntries={[sale ? '/pos' : '/purchase?supplier=' + supplier]}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Routes>
      <Route path="/pos" element={<InvoiceEditor type="sale" />} />
      <Route path="/purchase" element={<InvoiceEditor type="purchase" />} />
      <Route path="/invoices/:id" element={<InvoiceView />} />
    </Routes>
  </MemoryRouter>));
  const find = async () => {
    await act(async () => set(host.querySelector('.invoice-search-sticky input'), 'AVG-1'));
    await until(() => expect(host.querySelector('.invoice-search-option')).not.toBeNull());
    await click(host.querySelector('.invoice-search-option'));
  };
  await find();
  await click(button('سطر بسعر مختلف'));
  await click(button('سطر بسعر مختلف'));
  expect(rows()).toHaveLength(3);
  await act(async () => {
    rows().forEach(([qty, price], i) => { set(qty, '1'); set(price, String([50, 20, 10][i])); });
  });
  expect(host.querySelector('.invoice-price-averages').textContent).toContain('26.67');
  if (sale) {
    await find();
    expect(rows().map(row => row[0].value)).toEqual(['2','1','1']);
    expect(host.querySelector('.invoice-price-averages').textContent).toContain('32.5');
    await act(async () => set(rows()[0][0], '1'));
  }
  await click(button('حفظ الفاتورة'));
  await until(() => expect(host.querySelector('.table-wrap')).not.toBeNull());
  const invoices = await db.invoices.toArray();
  expect(invoices).toHaveLength(1);
  expect(invoices[0]).toMatchObject({ type, subtotal: 80, total: 80 });
  expect(invoices[0].lines.map(l => [l.itemId, l.qty, l.price])).toEqual([
    [itemId, 1, 50], [itemId, 1, 20], [itemId, 1, 10],
  ]);
  expect((await db.items.get(itemId)).stocks[1]).toBe(sale ? 4 : 3);
  if (!sale) expect((await db.items.get(itemId)).costPrice).toBe(26.67);
  expect(host.querySelector('.invoice-price-averages').textContent).toContain('26.67');
});

it('weights pack and piece prices by base quantity; does not blend distinct SKUs', () => {
  const lines = [
    {itemId: 1, name: 'A', qty: 1, factor: 5, price: 100},
    {itemId: 1, name: 'A', qty: 1, factor: 1, price: 50},
    {itemId: 2, name: 'A', qty: 20, factor: 1, price: 1},
  ];
  expect(invoiceItemAverages(lines)).toMatchObject([{id:1, units:6, amount:150, average:25}]);
  expect(invoiceItemAverages([...lines, {itemId:1, qty:1, factor:1, price:''}])[0].average).toBeNull();
});

it('rounds purchase average only after applying actual prices and quantities', async () => {
  const itemId = await db.items.add({ name:'تقريب اختبار', stocks:{1:0}, costPrice:0 });
  const partyId = await db.suppliers.add({ name:'مورد', balance:0 });
  const prices = [10, 10.01, 10];
  await saveInvoice({ type:'purchase', branchId:1, partyId,
    lines:prices.map(price => ({itemId, qty:1, factor:1, price})),
    subtotal:30.01, total:30.01, paid:30.01, remaining:0 });
  expect(await db.items.get(itemId)).toMatchObject({ costPrice:10, stocks:{1:3} });
});
