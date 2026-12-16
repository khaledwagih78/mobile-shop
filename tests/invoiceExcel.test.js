import { expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { buildSingleInvoiceExcel } from '../src/invoiceExcel';

it.each([['sale','فاتورة بيع','العميل'],['purchase','فاتورة شراء','المورد']])
('exports one %s document with literal codes and numeric amounts', (type,title,partyLabel) => {
  const inv = { number:'0003', type, day:'2026-12-16', status:'cancelled', total:250.5,
    paid:200, remaining:50.5, partyName:'=1+1', profit:777, lines:[
      { code:'00044', name:'سماعة', unit:'قطعة', qty:1.5, price:60, cost:777 },
    ] };
  const book = XLSX.read(buildSingleInvoiceExcel(inv,'محل تجريبي'), { type:'array' });
  expect(book.SheetNames).toEqual(['الفاتورة']);
  const sh = book.Sheets['الفاتورة'];
  expect([sh.A2.v,sh.B3.v,sh.A5.v,sh.B6.v]).toEqual([title,'0003',partyLabel,'ملغاة']);
  expect(sh.B5).toMatchObject({ t:'s', v:'=1+1' });
  expect(sh.B5.f).toBeUndefined();
  expect(sh.A9.v).toBe('00044');
  expect(sh.F9.v).toBe(90);
  expect(sh.B14).toMatchObject({ t:'n', v:250.5 });
  expect(sh.B16.v).toBe(50.5);
  expect(Object.values(sh).some(entry=>entry?.v===777)).toBe(false);
});
