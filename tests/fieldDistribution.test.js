import { beforeEach, expect, it, vi } from 'vitest';
import { db, today, nowISO, stockOf, saveInvoice, setSetting, recordPayment, recordExpense } from '../src/db';
import { coordinate, routeStops, mapSearch } from '../src/fieldRules';
vi.stubEnv('VITE_FIELD_TEST','1');
const { openFieldWarehouse, moveFieldStock, fieldDay, submitFieldDay, reviewFieldDay, saveFieldLead, saveFieldRoute, completeFieldVisit, FIELD_TEST } = await import('../src/fieldDistribution');

beforeEach(async () => {
  await Promise.all(db.tables.map(t=>t.clear()));
});
async function setup() {
  const userId = await db.users.add({ name:'مدير', role:'admin' });
  const employeeId = await db.employees.add({ name:'مندوب تجريبي', status:'active' });
  await db.branches.add({ id:1, name:'المخزن', status:'active' });
  const branchId = await openFieldWarehouse({ userId, employeeId });
  const itemId = await db.items.add({ name:'كابل', stocks:{1:10}, costPrice:10, salePrice:30 });
  const move = (qty, returning=false)=>moveFieldStock({ userId, fieldBranch:branchId, depotBranch:1,itemId,qty,returning });
  return { userId, employeeId, branchId, itemId, move, day:today() };
}
const sell = ({ branchId, itemId }, qty, partyId=null, paid=qty*30)=>saveInvoice({
  type:'sale', branchId, partyId, lines:[{itemId, name:'كابل', qty, factor:1, price:30, cost:10}],
  subtotal:qty*30, total:qty*30, paid, remaining:qty*30-paid,
});
it('limits setup to admins and creates only one warehouse per employee',async()=>{
  expect(FIELD_TEST).toBe(true);
  const a = await setup();
  const other = await db.users.add({ name:'مندوب', role:'sales' });
  await expect(openFieldWarehouse({userId:other,employeeId:a.employeeId})).rejects.toThrow(/للمدير/);
  expect(await openFieldWarehouse(a)).toBe(a.branchId);
  expect(await db.branches.count()).toBe(2);
});
it('moves stock in both directions and saves a cash sale offline against the correct stock',async()=>{
  const a = await setup();
  await expect(a.move(11)).rejects.toThrow(/الرصيد|رصيد/);
  await a.move(7);
  await a.move(2,true);
  const online = vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
  try {
    await sell(a,2);
    await setSetting('preventOversell',false);
    await expect(sell(a,4)).rejects.toThrow(/الرصيد/);
  } finally { online.mockRestore(); }
  expect(stockOf(await db.items.get(a.itemId),1)).toBe(5);
  expect(stockOf(await db.items.get(a.itemId),a.branchId)).toBe(3);
  expect(await db.invoices.count()).toBe(1);
});
it('enforces rep credit but leaves the ordinary shop branch unchanged', async()=>{
  const a = await setup();
  await a.move(5);
  const c = await db.customers.add({name:'عميل',balance:90,creditLimit:120});
  await sell(a,1,c,0);
  await expect(sell(a,1,c,0)).rejects.toThrow(/الحد الائتماني/);
  await expect(sell(a,1,null,0)).rejects.toThrow(/حد ائتماني/);
  expect((await db.customers.get(c)).balance).toBe(120);
  await sell({...a,branchId:1},1,c,0);
  expect((await db.customers.get(c)).balance).toBe(150);
});
it('deduplicates lead telephone numbers and keeps completed stops on route replanning',async()=>{
  const a = await setup();
  const first = await saveFieldLead({...a,name:'محل ١',area:'الصف',phone:'٠١٠١٢٣٤٥٦٧٨',lat:'30',lon:'31'});
  await expect(saveFieldLead({...a,name:'محل ٢',area:'الصف',phone:'+20 1012345678'})).rejects.toThrow(/بالفعل/);
  const near = await saveFieldLead({...a,name:'محل ٣',area:'الصف',lat:'30',lon:'30.01'});
  const c = await db.customers.add({name:'محل بدون نقطة'});
  await saveFieldRoute({...a,stops:['l:'+first,'c:'+c,'l:'+near],origin:[30,30]});
  const key=a.branchId+':'+a.day;
  expect((await db.fieldRoutes.get(key)).stops.map(x=>x.key)).toEqual(['l:'+near,'l:'+first,'c:'+c]);
  await completeFieldVisit({...a,stop:'l:'+near,result:'visited'});
  await expect(completeFieldVisit({...a,stop:'l:'+near,result:'order'})).rejects.toThrow(/مش متاحة/);
  await saveFieldRoute({...a,stops:['c:'+c]});
  expect((await db.fieldRoutes.get(key)).stops[0]).toMatchObject({key:'l:'+near,result:'visited',fix:null});
  expect(coordinate('','30')).toBeNull();
  expect(routeStops([],null)).toEqual([]);
  expect(new URL(mapSearch('محلات&test')).searchParams.get('query')).toBe('محلات&test');
});
it('reconciles till and stock without double-posting; requires a variance reason', async()=>{
  const a=await setup();
  await a.move(10);
  await sell(a,5);
  const c = await db.customers.add({name:'عميل عليه دين',balance:50,creditLimit:300});
  await sell(a,1,c,0);
  await recordPayment({partyType:'customer',partyId:c,amount:25,branchId:a.branchId});
  await recordExpense({description:'تغليف',amount:10,branchId:a.branchId});
  await recordExpense({description:'مصروف الفرع الرئيسي',amount:300,branchId:1});
  expect(await fieldDay(a.branchId,a.day)).toMatchObject({credit:30,cash:{salesCash:150,custPayIn:25,expensesOut:10}});
  const input={...a,opening:0,counted:160,handover:150,counts:{[a.itemId]:3}};
  const submitted=await submitFieldDay(input);
  expect(submitted).toMatchObject({difference:-500,inventory:[{qty:4,counted:3,difference:-1}]});
  await expect(submitFieldDay(input)).rejects.toThrow(/محفوظة/);
  await expect(reviewFieldDay(a)).rejects.toThrow(/سبب فرق/);
  await reviewFieldDay({...a,note:'العجز استدعى مراجعة المخزن'});
  await expect(reviewFieldDay(a)).rejects.toThrow(/مش متاحة/);
  expect(await db.cashCloses.toArray()).toMatchObject([{counted:10,expected:15,difference:-5}]);
  expect(await db.payments.count()).toBe(1);
  expect(await db.invoices.count()).toBe(2);
});
it('blocks stale review and asks for the counted quantity even if the stock hits zero',async()=>{
  const a=await setup();
  await a.move(2);
  await sell(a,1);
  await submitFieldDay({...a,opening:0,counted:30,handover:0,counts:{[a.itemId]:1}});
  await sell(a,1);
  await expect(reviewFieldDay(a)).rejects.toThrow(/حركة جديدة/);
  await expect(submitFieldDay({...a,opening:0,counted:60,handover:0,counts:{}})).rejects.toThrow(/الجرد الفعلي/);
  const updated=await submitFieldDay({...a,opening:0,counted:60,handover:0,counts:{[a.itemId]:0}});
  expect(updated.inventory[0].qty).toBe(0);
  expect((await db.fieldRoutes.toArray()).length).toBe(0);
});
