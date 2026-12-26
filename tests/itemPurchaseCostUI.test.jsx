import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {MemoryRouter} from 'react-router-dom';
import {it,expect,vi} from 'vitest';
import Items from '../src/pages/Items';
import {db} from '../src/db';
vi.mock('../src/auth',()=>({useAuth:()=>({user:{id:1,name:'مدير',role:'admin'},activeBranch:1,branches:[{id:1,name:'فرع اختبار'},{id:2,name:'فرع آخر'}]})}));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
it('finds missing cost, refuses zero, saves entered price with new timestamp and preserves newer quantity and metadata',async()=>{
  localStorage.clear(); await Promise.all(db.tables.map(t=>t.clear()));
  const id=await db.items.add({name:'صنف بدون تكلفة',code:'COSTTEST',costPrice:0,salePrice:45,stocks:{1:5,2:8},updatedAt:'2020-01-01T00:00:00.000Z',privateMetadata:'preserve'});
  const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);
  const wait=fn=>vi.waitFor(async()=>{await act(async()=>{});fn()},{timeout:4000});
  const button=t=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const click=el=>act(async()=>el.click());
  const value=(el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));};
  try{
    await act(async()=>root.render(<MemoryRouter future={{v7_startTransition:true,v7_relativeSplatPath:true}}><Items/></MemoryRouter>));
    await wait(()=>expect(button('عرض الأصناف الناقصة')).toBeTruthy());
    await click(button('عرض الأصناف الناقصة')); await click(button('تعديل'));
    const price=host.querySelector('#item-purchase-cost');
    expect(price).not.toBeNull();
    await click(button('حفظ'));
    expect(host.textContent).toContain('أدخل سعر شراء أكبر من صفر');
    expect((await db.items.get(id)).costPrice).toBe(0);
    await act(async()=>value(price,'25.75'));
    // Another transaction changes stock while the form is open; cost-only edit must not overwrite it.
    await db.items.update(id,{stocks:{1:4,2:9},newMetadata:'new'});
    await click(button('حفظ'));
    await wait(()=>expect(host.textContent).toContain('تم حفظ سعر الشراء على هذا الجهاز'));
    const item=await db.items.get(id);
    expect(item).toMatchObject({costPrice:25.75,stocks:{1:4,2:9},privateMetadata:'preserve',newMetadata:'new'});
    expect(item.updatedAt > '2020-01-01T00:00:00.000Z').toBe(true);
    const q=await db.syncQueue.toArray();
    expect(q.at(-1).payload).toMatchObject({id,costPrice:25.75,updatedAt:item.updatedAt});
    expect((await db.auditLog.toArray()).at(-1).details).toMatchObject({field:'costPrice',before:0,after:25.75});
    expect(await db.invoices.count()).toBe(0);
  }finally{await act(async()=>root.unmount());host.remove();}
});
