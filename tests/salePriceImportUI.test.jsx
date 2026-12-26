import React,{ act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter,Routes,Route } from 'react-router-dom';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import SmartImport from '../src/pages/SmartImport';
import { db,ensureChartOfAccounts } from '../src/db';
import { parseInvoiceLines } from '../src/utils';

vi.mock('../src/auth',()=>({ useAuth:()=>({ user:{id:1,role:'admin',name:'مدير'},activeBranch:1 }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
let host,root;
const wait=fn=>vi.waitFor(async()=>{await act(async()=>{});fn();},{interval:20,timeout:3500});
const set=(el,val)=>{ Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,val); el.dispatchEvent(new Event('input',{bubbles:true})); };
const button=text=>[...host.querySelectorAll('button')].find(b=>b.textContent.includes(text));
beforeEach(async()=>{
  localStorage.clear();
  await Promise.all(db.tables.map(t=>t.clear())); await ensureChartOfAccounts();
  await db.users.put({id:1,role:'admin',name:'مدير'});
  await db.items.add({name:'كابل تجريبي',costPrice:10,salePrice:0,stocks:{1:10}});
  host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove()});

it('preserves explicit imported zero instead of replacing with catalog price, then requires reason',async()=>{
  await act(async()=>root.render(<MemoryRouter initialEntries={['/smart-import']} future={{v7_startTransition:true,v7_relativeSplatPath:true}}>
    <Routes><Route path="/smart-import" element={<SmartImport/>}/><Route path="/invoices/:id" element={<p>تم الحفظ</p>}/></Routes>
  </MemoryRouter>));
  const type=host.querySelector('select');
  await act(async()=>{type.value='sale';type.dispatchEvent(new Event('change',{bubbles:true}))});
  await act(async()=>set(host.querySelector('textarea'),'كابل تجريبي\t1\t0'));
  await act(async()=>button('استخراج البنود').click());
  await wait(()=>expect(host.querySelector('tbody')).not.toBeNull());
  await wait(()=>expect(host.querySelector('tbody select').options.length).toBeGreaterThan(1));
  const select=host.querySelector('tbody select');
  if (!select.value) await act(async()=>{select.value=select.options[1].value; select.dispatchEvent(new Event('change',{bubbles:true}))});
  expect(host.querySelectorAll('tbody input[type=number]')[1].value).toBe('0');
  expect(host.querySelector('#pricing-exception-reason')).not.toBeNull();
  await act(async()=>button('اعتماد وحفظ الفاتورة').click());
  expect(await db.invoices.count()).toBe(0);
  await act(async()=>set(host.querySelector('#pricing-exception-reason'),'هدية تجريبية'));
  await act(async()=>button('اعتماد وحفظ الفاتورة').click());
  await wait(()=>expect(host.textContent).toContain('تم الحفظ'));
  const [inv]=await db.invoices.toArray();
  expect(inv.lines[0]).toMatchObject({price:0,qty:1});
  expect(inv.pricingException).toMatchObject({reason:'هدية تجريبية',approvedById:1});
});
it('distinguishes zero from a blank trailing price in pasted text',()=>{
  expect(parseInvoiceLines('كابل\t2\t0')[0]).toMatchObject({price:0,qty:2});
  expect(parseInvoiceLines('كابل\t2\t')[0]).toMatchObject({price:'',qty:2});
});
