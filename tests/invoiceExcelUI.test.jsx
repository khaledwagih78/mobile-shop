// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { db, today } from '../src/db';
import InvoiceView from '../src/pages/InvoiceView';
import Invoices from '../src/pages/Invoices';

vi.mock('../src/auth', () => ({ useAuth: () => ({ user:{role:'admin'} }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('downloads just the open saved sale or purchase and never exports the invoice list', async () => {
  await db.invoices.clear();
  const add = (number,type) => db.invoices.add({
    number, type, day:today(), branchId:1, partyName:'طرف '+number,
    createdAt:today()+'T12:00:00Z', status:'active', total:99.5, paid:99.5, remaining:0,
    lines:[{ code:'0001', name:'صنف '+number, qty:1, price:99.5 }],
  });
  const sale = await add('S-001','sale');
  const purchase = await add('P-003','purchase');
  const before = await db.invoices.toArray();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const oldURL = globalThis.URL;
  const makeUrl = vi.fn(() => 'blob:single-invoice-test');
  class TestURL extends oldURL { static createObjectURL = makeUrl; static revokeObjectURL = vi.fn(); }
  vi.stubGlobal('URL', TestURL);
  let name;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    if(this.download) name = this.download;
  });
  const waitFor = fn => vi.waitFor(async () => { await act(async () => {}); fn(); });
  const button = () => [...host.querySelectorAll('button')].find(b => b.textContent.includes('تصدير Excel'));
  const go = href => act(async () => host.querySelector('a[href="'+href+'"]').dispatchEvent(new MouseEvent('click',{ bubbles:true, cancelable:true, button:0 })));
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={['/invoices']}
      future={{ v7_startTransition:true, v7_relativeSplatPath:true }}>
      <Link to={'/invoices/'+sale+'?new=1'}>فتح البيع</Link>
      <Link to={'/invoices/'+purchase+'?new=1'}>فتح الشراء</Link>
      <Routes><Route path="/invoices" element={<Invoices />} /><Route path="/invoices/:id" element={<InvoiceView />} /></Routes>
    </MemoryRouter>));
    await waitFor(() => expect(host.querySelectorAll('tbody tr')).toHaveLength(2));
    expect(button()).toBeUndefined();
    for (const [id,no,other] of [[sale,'S-001','P-003'],[purchase,'P-003','S-001']]) {
      await go('/invoices/'+id+'?new=1');
      await waitFor(() => expect(host.querySelector('h1')?.textContent).toContain(no));
      await act(async () => button().click());
      expect(name).toBe(`فاتورة-${no[0]==='S'?'بيع':'شراء'}-${no}.xlsx`);
      const blob = makeUrl.mock.calls.at(-1)[0];
      const bytes = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsArrayBuffer(blob);
      });
      const book = XLSX.read(bytes, { type:'array' });
      const data = book.Sheets['الفاتورة'];
      expect(data.B3.v).toBe(no);
      expect(data.B9.v).toBe('صنف '+no);
      expect(JSON.stringify(data)).not.toContain(other);
    }
    expect(await db.invoices.toArray()).toEqual(before);
  } finally {
    click.mockRestore();
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    host.remove();
  }
});
