import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, Link } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InvoiceEditor from '../src/components/InvoiceEditor';
import { db, ensureChartOfAccounts, redeemCoupon, saveInvoice, validateCoupon } from '../src/db';
import { invoiceDraftKey, readInvoiceDraft, writeInvoiceDraft } from '../src/invoiceDraft';

const scope = vi.hoisted(() => ({ branch: 1, user: 1 }));
vi.mock('../src/auth', () => ({
  useAuth: () => ({ user: { role: 'admin', id: scope.user, name: 'مدير' }, activeBranch: scope.branch }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host, root;
beforeEach(async () => {
  scope.branch = 1;
  scope.user = 1;
  localStorage.clear();
  await Promise.all(db.tables.map(t => t.clear()));
  await ensureChartOfAccounts();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = null;
  host.remove();
});
const waitFor = fn => vi.waitFor(async () => { await act(async () => {}); fn(); }, { timeout: 3000, interval: 20 });
const set = (el, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const button = label => [...host.querySelectorAll('button')].find(b => b.textContent.includes(label));
const lineInputs = () => [...host.querySelectorAll('.invoice-lines input[type=number]')];
const click = async el => act(async () => el.click());

async function open(path) {
  if (root) await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}
    future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Link to="/elsewhere">leave screen</Link>
    <Link to="/pos">sale screen</Link>
    <Link to="/purchase">purchase screen</Link>
    <Routes>
      <Route path="/pos" element={<InvoiceEditor key="sale" type="sale" />} />
      <Route path="/purchase" element={<InvoiceEditor key="purchase" type="purchase" />} />
      <Route path="/elsewhere" element={<div>elsewhere</div>} />
      <Route path="/invoices/:id" element={<div>posted</div>} />
    </Routes>
  </MemoryRouter>));
}
const seedItem = () => db.items.add({ name: 'صنف تجريبي', code: 'DRAFT1', stock: 12, stocks: { 1: 12, 2: 9 }, costPrice: 50, salePrice: 100 });

it.each(['sale','purchase'])('restores %s exactly after leaving and after the app remounts, posting only on save', async type => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  try {
    const itemId = await seedItem();
    const supplier = await db.suppliers.add({ name: 'مورد تجريبي', balance: 0 });
    const path = type === 'sale' ? '/pos' : '/purchase';
    await open(type === 'purchase' ? path + '?supplier=' + supplier : path);
    const search = host.querySelector('.invoice-search-sticky input');
    await act(async () => set(search, 'DRAFT1'));
    await waitFor(() => expect(host.querySelector('.invoice-search-option')).not.toBeNull());
    await click(host.querySelector('.invoice-search-option'));
    await act(async () => { set(lineInputs()[0], '3'); set(lineInputs()[1], '87'); });
    await click(host.querySelector('a[href="/elsewhere"]'));
    expect(host.textContent).toContain('elsewhere');
    await click(host.querySelector(`a[href="${path}"]`));
    expect(lineInputs().map(e => e.value)).toEqual(['3','87']);
    await open(path === '/pos' ? '/purchase' : '/pos');
    expect(lineInputs()).toHaveLength(0);
    await open(path);
    await waitFor(() => expect(lineInputs().map(e => e.value)).toEqual(['3','87']));
    if (type === 'purchase') await waitFor(() => expect(host.textContent).toContain('مورد تجريبي'));
    expect(await db.invoices.count()).toBe(0);
    expect(await db.stockMoves.count()).toBe(0);
    expect((await db.items.get(itemId)).stocks[1]).toBe(12);
    await click(button('حفظ الفاتورة'));
    await waitFor(() => expect(host.textContent).toContain('posted'));
    expect(await db.invoices.count()).toBe(1);
    expect((await db.items.get(itemId)).stocks[1]).toBe(type === 'sale' ? 9 : 15);
    expect(readInvoiceDraft(invoiceDraftKey(type, 1, 1))).toBeNull();
    await open(path);
    expect(lineInputs()).toHaveLength(0);
  } finally { online.mockRestore(); }
});

it('isolates drafts by shop, branch, employee and sale/purchase', () => {
  localStorage.setItem('kerp_bound_tenant', 'shop-a');
  const k = invoiceDraftKey('sale', 1, 1);
  expect(writeInvoiceDraft(k, { id: 'draft-1', lines: [] })).toBe(true);
  expect(readInvoiceDraft(k)?.id).toBe('draft-1');
  for (const key of [invoiceDraftKey('sale', 2, 1), invoiceDraftKey('sale', 1, 2), invoiceDraftKey('purchase', 1, 1)]) {
    expect(readInvoiceDraft(key)).toBeNull();
  }
  localStorage.setItem('kerp_bound_tenant', 'shop-b');
  expect(readInvoiceDraft(invoiceDraftKey('sale', 1, 1))).toBeNull();
});

it('re-prices a newly added item after the restored customer price list finishes loading', async () => {
  const restoredItemId = await db.items.add({ name: 'صنف مستعاد', code: 'RESTORED', stocks: { 1: 10 }, costPrice: 50, salePrice: 100 });
  const newItemId = await db.items.add({ name: 'صنف جديد', code: 'NEWPRICE', stocks: { 1: 10 }, costPrice: 20, salePrice: 100 });
  const priceListId = await db.priceLists.add({ name: 'قائمة العميل', prices: { [newItemId]: 30 } });
  const customerId = await db.customers.add({ name: 'عميل قائمة أسعار', balance: 0, priceListId });
  const originalGet = db.priceLists.get.bind(db.priceLists);
  let releasePriceList;
  let priceListLookupStarted = false;
  const priceListGate = new Promise(resolve => { releasePriceList = resolve; });
  const getSpy = vi.spyOn(db.priceLists, 'get').mockImplementation(async (...args) => {
    priceListLookupStarted = true;
    await priceListGate;
    return originalGet(...args);
  });
  try {
    writeInvoiceDraft(invoiceDraftKey('sale', 1, 1), {
      id: 'price-restore', partyId: String(customerId),
      lines: [{ uid: 'restored-uid', itemId: restoredItemId, name: 'صنف مستعاد', code: 'RESTORED', qty: 1, price: 77,
        cost: 50, costPrice: 50, salePrice: 100, factor: 1, stock: 10, units: [], baseUnit: 'قطعة' }],
    });
    await open('/pos');
    await waitFor(() => expect(priceListLookupStarted).toBe(true));
    await act(async () => set(host.querySelector('.invoice-search-sticky input'), 'NEWPRICE'));
    await waitFor(() => expect(host.querySelector('.invoice-search-option')).not.toBeNull());
    await click(host.querySelector('.invoice-search-option'));
    expect(lineInputs()[1].value).toBe('77');
    expect(lineInputs()[3].value).toBe('100');
    releasePriceList();
    await waitFor(() => expect(lineInputs()[3].value).toBe('30'));
    expect(lineInputs()[1].value).toBe('77');
  } finally {
    releasePriceList();
    getSpy.mockRestore();
  }
});

it('does not post a second sale if a completed draft is restored after a crash', async () => {
  const itemId = await seedItem();
  const invoice = { localDraftId: 'test-crash', type: 'sale', branchId: 1, userId: 1,
    lines: [{ itemId, name: 'صنف تجريبي', qty: 2, factor: 1, price: 100, cost: 50 }],
    subtotal: 200, total: 200, paid: 200, remaining: 0, profit: 100, discount: 0, tax: 0 };
  const a = await saveInvoice(invoice);
  const b = await saveInvoice(invoice);
  expect(b).toMatchObject({ id: a.id, alreadySaved: true });
  const key = invoiceDraftKey('sale', 1, 1);
  writeInvoiceDraft(key, { id: 'test-crash', lines: invoice.lines.map(l => ({ ...l, uid: 'test-line' })) });
  await open('/pos');
  await click(button('حفظ الفاتورة'));
  await waitFor(() => expect(host.textContent).toContain('posted'));
  expect(await db.invoices.count()).toBe(1);
  expect(await db.stockMoves.count()).toBe(1);
  expect((await db.items.get(itemId)).stocks[1]).toBe(10);
  expect(readInvoiceDraft(key)).toBeNull();
});

it('recovers a coupon use from an already-saved draft and does not count the same invoice twice', async () => {
  const itemId = await seedItem();
  const couponId = await db.coupons.add({ code: 'ONCE', active: true, uses: 0, maxUses: 1, type: 'fixed', value: 10 });
  const invoice = { localDraftId: 'coupon-crash', type: 'sale', branchId: 1, userId: 1,
    lines: [{ itemId, name: 'صنف تجريبي', qty: 1, factor: 1, price: 100, cost: 50 }],
    subtotal: 100, total: 90, paid: 90, remaining: 0, profit: 40, discount: 10, tax: 0,
    couponCode: 'ONCE' };
  const { id } = await saveInvoice(invoice);
  await db.invoices.update(id, { couponId, couponRedeemed: false });
  const key = invoiceDraftKey('sale', 1, 1);
  writeInvoiceDraft(key, { id: 'coupon-crash', couponCode: 'ONCE', coupon: { id: couponId, code: 'ONCE' },
    lines: invoice.lines.map(l => ({ ...l, uid: 'coupon-line' })) });

  await open('/pos');
  await click(button('حفظ الفاتورة'));
  await waitFor(() => expect(host.textContent).toContain('posted'));
  expect((await db.coupons.get(couponId)).uses).toBe(1);
  expect((await db.invoices.get(id)).couponRedeemed).toBe(true);
  expect(readInvoiceDraft(key)).toBeNull();
  await redeemCoupon(couponId, id);
  expect((await db.coupons.get(couponId)).uses).toBe(1);
  expect((await validateCoupon('ONCE', 100)).ok).toBe(false);
});

it('records coupon use atomically with a new invoice and deduplicates repeated saves', async () => {
  const itemId = await seedItem();
  const couponId = await db.coupons.add({ code: 'ATOMIC', active: true, uses: 0, maxUses: 1, type: 'fixed', value: 10 });
  const invoice = { localDraftId: 'atomic-coupon', type: 'sale', branchId: 1, userId: 1, couponId, couponCode: 'ATOMIC',
    lines: [{ itemId, name: 'صنف تجريبي', qty: 1, factor: 1, price: 100, cost: 50 }],
    subtotal: 100, total: 90, paid: 90, remaining: 0, profit: 40, discount: 10, tax: 0 };
  const first = await saveInvoice(invoice);
  const second = await saveInvoice(invoice);
  expect(second).toMatchObject({ id: first.id, alreadySaved: true });
  expect((await db.coupons.get(couponId)).uses).toBe(1);
  expect((await db.invoices.get(first.id))).toMatchObject({ couponId, couponRedeemed: true });
  expect((await validateCoupon('ATOMIC', 100)).ok).toBe(false);
});

it('retains a draft when posting is rejected', async () => {
  const itemId = await seedItem();
  const key = invoiceDraftKey('purchase', 1, 1);
  writeInvoiceDraft(key, { id: 'keep-invalid', lines: [
    { itemId, uid: 'line', name: 'صنف تجريبي', qty: 2, factor: 1, price: 50, cost: 50 },
  ] });
  await open('/purchase');
  await click(button('حفظ الفاتورة'));
  expect(host.textContent).toContain('اختار موردًا قبل الحفظ');
  expect(readInvoiceDraft(key)?.lines[0].qty).toBe(2);
  expect(await db.invoices.count()).toBe(0);
});

it('refreshes stock from the live item when a stale draft is restored, keeping qty and price', async () => {
  const itemId = await seedItem();
  writeInvoiceDraft(invoiceDraftKey('sale', 1, 1), { id: 'stale-draft', lines: [
    { itemId, uid: 'stale-line', name: 'صنف تجريبي', code: 'DRAFT1', qty: 20, price: 88, cost: 10, costPrice: 10,
      salePrice: 100, factor: 1, stock: 999, units: [], baseUnit: 'قطعة' },
  ] });
  await open('/pos');
  await waitFor(() => expect(host.textContent).toContain('الرصيد 12 فقط'));
  expect(lineInputs().map(e => e.value)).toEqual(['20', '88']);
});
