import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import AnalysisWorkbench from '../src/components/AnalysisWorkbench';
import { buildWorkbench,selectFacts } from '../src/analysisWorkbench';
import { comparePeriods } from '../src/analytics';
import { stockOf } from '../src/db';

const doc=(day,price,cost,branchId=1,type='sale')=>({day,type,branchId,status:'active',
  total:price,lines:[{itemId:7,name:'كابل اختبار',qty:1,price,cost}]});
const invoices=[doc('2026-11-09',120,30),doc('2026-11-10',85,50),doc('2026-11-10',200,10,2)];
const items=[{id:7,name:'كابل اختبار',minStock:4,stocks:{1:1,2:20}}];
const cmp=comparePeriods(invoices,'2026-11-10','2026-11-10',1);
const today='2026-11-10';
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
let host,root;
beforeEach(()=>{host=document.createElement('div');document.body.appendChild(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();delete window.electronAPI;});
const render=incomplete=>act(async()=>root.render(<MemoryRouter future={{v7_startTransition:true,v7_relativeSplatPath:true}}>
  <AnalysisWorkbench {...{invoices,items,cmp,branchId:1,today,incomplete}} />
</MemoryRouter>));
const aiButton=()=>[...host.querySelectorAll('button')].find(x=>x.textContent.includes('بالذكاء الاصطناعي المحلي'));
const setTopic=topic=>act(async()=>{
  const select=host.querySelector('select');select.value=topic;select.dispatchEvent(new Event('change',{bubbles:true}));
});

it('uses exact branch figures, complete-period data and deterministic reorder quantities',()=>{
  const r=buildWorkbench({invoices,items,cmp,branchId:1,today,stockOf});
  expect(selectFacts(r,'profit').find(f=>f.code==='profit')).toMatchObject({diff:-55,direction:'down'});
  expect(r.advice[0]).toMatchObject({qty:3,stock:1});
  const later=comparePeriods(invoices,'2026-11-11','2026-11-11',1);
  expect(buildWorkbench({invoices,items,cmp:later,branchId:1,today,stockOf}).haveComparison).toBe(false);
});
it('keeps tools and the exact date drilldown available without AI',async()=>{
  await render(false);
  expect(host.textContent).toContain('أدوات تحليل البيانات');
  expect(host.querySelector('a').getAttribute('href')).toContain('from=2026-11-10&to=2026-11-10');
  expect(host.textContent).toContain('متاح اختياريًا في نسخة الكمبيوتر');
  await setTopic('stock');
  expect(host.querySelector('table').textContent).toContain('كابل اختبار');
});
it('does not call AI while sync is uncertain and ignores model output outside known facts',async()=>{
  const rank=vi.fn().mockResolvedValue({status:'ok',priorities:['invented']});
  window.electronAPI={rankLocalAnalysis:rank};
  await render(true);
  expect(aiButton().disabled).toBe(true);
  expect(rank).not.toHaveBeenCalled();
  await render(false);
  await act(async()=>aiButton().click());
  expect(rank).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(rank.mock.calls[0][0])).not.toMatch(/كابل|2026|85|120/);
  expect(host.textContent).toContain('الرد ما عدّاش التحقق');
  expect(host.textContent).toContain('صافي المبيعات');
});
