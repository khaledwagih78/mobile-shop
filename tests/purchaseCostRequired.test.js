import {beforeEach,it,expect} from 'vitest';
import { db, saveInvoice, editSavedInvoice, invoiceRevision, ensureChartOfAccounts, savePurchaseOrder, stockOf } from '../src/db';
import {invoiceContribution} from '../src/businessReport';
let itemId,supplierId,admin;
beforeEach(async()=>{
  localStorage.clear();
  await Promise.all(db.tables.map(t=>t.clear()));await ensureChartOfAccounts();
  admin={id:1,role:'admin',name:'مدير',pin:'test-9876'}; await db.users.put(admin);
  itemId=await db.items.add({name:'صنف اختبار',costPrice:0,stocks:{1:0},salePrice:40});
  supplierId=await db.suppliers.add({name:'مورد اختبار',balance:0});
});
const purchase=price=>({type:'purchase',partyId:supplierId,branchId:1,userId:1,lines:[{itemId,name:'صنف اختبار',qty:2,factor:1,price,cost:0}],subtotal:2*Number(price||0),total:2*Number(price||0),paid:2*Number(price||0),discount:0,tax:0,remaining:0});
const snapshot=async()=>({item:await db.items.get(itemId),invoice:await db.invoices.toArray(),moves:await db.stockMoves.toArray(),journal:await db.journalEntries.toArray(),queue:await db.syncQueue.toArray(),supplier:await db.suppliers.get(supplierId)});
it('rejects missing, blank, zero, negative or invalid purchase price before changing any records',async()=>{
  const before=await snapshot();
  for(const price of [undefined,null,'','  ',0,'0',-5,'bad',Infinity]){
    await expect(saveInvoice(purchase(price))).rejects.toThrow(/سعر شراء/);
    expect(await snapshot()).toEqual(before);
  }
  await expect(savePurchaseOrder(purchase(0))).rejects.toThrow(/سعر شراء/);
  expect(await snapshot()).toEqual(before);
  await saveInvoice(purchase(20));
  expect(await db.items.get(itemId)).toMatchObject({costPrice:20,stocks:{1:2}});
  expect(await db.invoices.count()).toBe(1);
});
it('does not treat older uncosted stock as zero in the average; after source cost corrected uses positive cost',async()=>{
  await db.items.update(itemId,{stocks:{1:3}});
  const before=await snapshot();
  await expect(saveInvoice(purchase(20))).rejects.toThrow(/الرصيد القديم/);
  expect(await snapshot()).toEqual(before);
  await db.items.update(itemId,{costPrice:10});
  await saveInvoice(purchase(20));
  expect(await db.items.get(itemId)).toMatchObject({costPrice:14,stocks:{1:5}});
});
it('rejects zero-price correction to a saved purchase without mutating it',async()=>{
  const {id}=await saveInvoice(purchase(20));
  const original=await db.invoices.get(id),before=await snapshot();
  await expect(editSavedInvoice(id,{lines:original.lines.map(l=>({...l,price:0})),paid:0,discount:0,reason:'اختبار'},admin,invoiceRevision(original),{managerId:1,pin:'test-9876'})).rejects.toThrow(/سعر الشراء/);
  expect(await snapshot()).toEqual(before);
});
it('marks historic stock-item zero cost unknown rather than claiming all sales as profit; service with zero cost remains valid',()=>{
  const doc={type:'sale',total:40,lines:[{itemId,qty:1,price:40,cost:0}]};
  expect(invoiceContribution(doc)).toMatchObject({profit:null,cost:null,unknownCost:true});
  expect(invoiceContribution({...doc,lines:[{itemId:null,qty:1,price:40,cost:0}]})).toMatchObject({profit:40,cost:0,unknownCost:false});
});
