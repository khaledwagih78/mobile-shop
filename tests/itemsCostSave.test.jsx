import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db, ensureChartOfAccounts } from '../src/db';
import Items from '../src/pages/Items';

let current = { role: 'admin', id: 1, name: 'مدير' };
vi.mock('../src/auth', () => ({ useAuth: () => ({ user: current, activeBranch: 1, branches: [{ id: 1, name: 'الرئيسي' }] }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(async () => {
  localStorage.clear();
  current = { role: 'admin', id: 1, name: 'مدير' };
  await Promise.all(db.tables.map(t => t.clear()));
  await ensureChartOfAccounts();
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const until = fn => vi.waitFor(async () => { await act(async () => {}); fn(); }, { interval: 20, timeout: 3000 });
const set = (el, v) => { Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
const btn = t => [...host.querySelectorAll('button')].find(b => b.textContent.trim() === t);

it('saves a purchase price typed in the item form, for a new item and an existing one without cost', async () => {
  const id = await db.items.add({ name: 'شاشة بدون تكلفة', code: 'NC-1', costPrice: 0, salePrice: 100, stocks: { 1: 4 } });
  await act(async () => root.render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Items /></MemoryRouter>));
  await until(() => expect(btn('تعديل')).toBeTruthy());
  await act(async () => btn('تعديل').click());
  const cost = [...host.querySelectorAll('.field')].find(f => f.textContent.includes('سعر الشراء')).querySelector('input');
  await act(async () => set(cost, '65'));
  await act(async () => btn('حفظ').click());
  await until(async () => expect((await db.items.get(id)).costPrice).toBe(65));
});
