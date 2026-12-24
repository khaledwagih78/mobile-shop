import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { db, today } from '../src/db';
import { configureProfitPassword, unlockProfit, lockProfit } from '../src/profitGate';
import Dashboard from '../src/pages/Dashboard';
import Voice from '../src/pages/Voice';
import InvoiceView from '../src/pages/InvoiceView';
import { ProfitLockButton } from '../src/components/ProfitGate';

const admin = { id:1, name:'مدير اختبار', role:'admin', pin:'test-admin-pin' };
const pw = 'test-shop-password';
let authUser, host, root;
vi.mock('../src/auth', () => ({ useAuth: () => ({
  user: authUser, activeBranch:1, branches:[{id:1,name:'فرع الاختبار'}],
}) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(async () => {
  lockProfit();
  vi.stubGlobal('crypto', webcrypto);
  await Promise.all(db.tables.map(t=>t.clear()));
  await db.users.add(admin);
  authUser = admin;
  localStorage.clear();
  localStorage.setItem('kerp_user','1');
  host=document.body.appendChild(document.createElement('div'));
  root=createRoot(host);
});
afterEach(async()=>{
  await act(async()=>root.unmount());
  host.remove(); lockProfit();
  localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});
const wait = fn => vi.waitFor(async()=>{ await act(async()=>{}); fn(); }, {timeout:3000,interval:20});
const button = label => [...host.querySelectorAll('button')].find(b=>b.textContent.trim() === label);
const click = async label => { expect(button(label)).toBeTruthy(); await act(async()=>button(label).click()); };
const fill = async (element,value) => act(async()=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(element,value);
  element.dispatchEvent(new Event('input',{bubbles:true}));
});
const render = async (node, path = '/') => act(async()=>root.render(<MemoryRouter initialEntries={[path]}
  future={{v7_startTransition:true,v7_relativeSplatPath:true}}>{node}</MemoryRouter>));
const fixture = async () => db.invoices.add({number:'S-PRIVATE',type:'sale',branchId:1,status:'active',day:today(),
  createdAt:today()+'T12:00:00Z',total:500,subtotal:500,paid:500,remaining:0,profit:137,
  lines:[{itemId:1,code:'TEST',name:'صنف اختبار',qty:1,price:500,cost:363,factor:1}]});

it('opens gate via real UI credential, only then shows profit, and manual lock removes it', async()=>{
  await fixture();
  await render(<Dashboard/>);
  await wait(()=>expect(host.textContent).toContain('500'));
  expect(host.textContent).not.toContain('ربح التشغيل اليوم');
  await click('إظهار الأرباح');
  await wait(()=>expect(host.querySelectorAll('input[type=password]')).toHaveLength(3));
  const [pin,newPassword,confirmation] = host.querySelectorAll('input[type=password]');
  await fill(pin,admin.pin); await fill(newPassword,pw); await fill(confirmation,pw);
  await click('حفظ كلمة السر');
  await wait(()=>expect(host.textContent).toContain('ربح التشغيل اليوم'));
  expect(host.textContent).toContain('137');
  await click('إخفاء الأرباح');
  await wait(()=>expect(host.textContent).not.toContain('ربح التشغيل اليوم'));
  expect(host.textContent).toContain('500');
  // After setup only password is prompted and a wrong password never reveals data.
  await click('إظهار الأرباح');
  await wait(()=>expect(host.querySelectorAll('input[type=password]')).toHaveLength(1));
  await fill(host.querySelector('input[type=password]'),'bad-test-password');
  const modalButtons = [...host.querySelectorAll('button')].filter(b=>b.textContent.trim()==='إظهار الأرباح');
  await act(async()=>modalButtons.at(-1).click());
  await wait(()=>expect(host.querySelector('[role=alert]')).toBeTruthy());
  expect(host.textContent).not.toContain('ربح التشغيل اليوم');
});

it('drops a late recognizer result after locking and preserves the formal Arabic option', async()=>{
  await fixture();
  await configureProfitPassword(admin,admin.pin,pw);
  await unlockProfit(admin,pw);
  let recognition;
  class MockSpeech {constructor(){recognition=this;} start(){this.onstart?.();} abort(){this.onend?.();} }
  vi.stubGlobal('SpeechRecognition',MockSpeech);
  await render(<Voice/>);
  await click('عربية فصحى');
  const field=host.querySelector('input[placeholder*="سؤالك"]');
  await fill(field,'أرباح النهارده كام');
  await click('تحليل');
  await wait(()=>expect(host.textContent).toContain('137'));
  // find by the circular button style, independent of accessible text.
  const micButton=[...host.querySelectorAll('button')].find(b=>b.style.width==='110px');
  expect(micButton).toBeTruthy();
  await act(async()=>micButton.click());
  expect(recognition).toBeTruthy();
  await click('إخفاء الأرباح');
  await act(async()=>recognition.onresult?.({results:[[{transcript:'أرباح النهارده كام'}]]}));
  expect(host.textContent).not.toContain('137');
  expect(button('عربية فصحى').getAttribute('aria-pressed')).toBe('true');
});

it('never includes profit in the customer print layout or WhatsApp, even while admin is unlocked', async()=>{
  const id = await fixture();
  await configureProfitPassword(admin,admin.pin,pw);
  await unlockProfit(admin,pw);
  await render(<Routes><Route path="/invoices/:id" element={<InvoiceView/>}/></Routes>,'/invoices/'+id);
  await wait(()=>expect(host.querySelector('.screen-profit-only')?.textContent).toContain('137'));
  expect(host.querySelector('.print-area')?.textContent).not.toMatch(/137|الربح/);
  const wa=[...host.querySelectorAll('a')].find(a=>a.href.includes('wa.me'));
  expect(wa).toBeTruthy();
  expect(decodeURIComponent(wa.href)).not.toMatch(/137|الربح/);
});

it('never offers the profit prompt to a staff role', async()=>{
  authUser={id:2,role:'sales'};
  localStorage.setItem('kerp_user','2');
  await render(<ProfitLockButton/>);
  expect(host.textContent).toBe('');
});
