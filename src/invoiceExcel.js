import * as XLSX from 'xlsx';

const text = value => value == null ? '' : String(value);
const number = value => (value == null || (typeof value === 'string' && !value.trim())
  || !['number','string'].includes(typeof value) || !Number.isFinite(Number(value))) ? null : Number(value);

export function buildSingleInvoiceExcel(inv, bizName) {
  if (!['sale','purchase'].includes(inv?.type)) throw new TypeError('Expected a sale or purchase invoice');
  const sale = inv.type === 'sale';
  const statuses = { active:'فعّالة', cancelled:'ملغاة' };
  const rows = [
    [text(bizName)],
    [sale ? 'فاتورة بيع' : 'فاتورة شراء'],
    ['رقم الفاتورة', text(inv.number)],
    ['التاريخ', text(inv.day || inv.createdAt?.slice(0,10))],
    [sale ? 'العميل' : 'المورد', text(inv.partyName) || (sale ? '' : 'بدون مورد')],
    ['الحالة', Object.hasOwn(statuses,inv.status) ? statuses[inv.status] : text(inv.status)],
    [],
    ['كود الصنف','الصنف','الوحدة','الكمية','سعر الوحدة','إجمالي البند قبل الخصم والضريبة'],
  ];
  for (const l of Array.isArray(inv.lines) ? inv.lines : []) {
    if (!l) continue;
    const qty = number(l.qty);
    const price = number(l.price);
    const gross = qty == null || price == null ? null : number(qty * price);
    rows.push([text(l.code), text(l.name), text(l.unit), qty, price, gross]);
  }
  rows.push([], ...[
    ['قبل الخصم',inv.subtotal], ['الخصم',inv.discount], ['الضريبة',inv.tax],
    ['الإجمالي',inv.total], ['المدفوع',inv.paid], ['المتبقي',inv.remaining],
  ].map(([label,value]) => [label, number(value)]));
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [19,30,14,13,17,37].map(wch => ({ wch }));
  const book = XLSX.utils.book_new();
  book.Workbook = { Views:[{ RTL:true }] };
  XLSX.utils.book_append_sheet(book, ws, 'الفاتورة');
  return XLSX.write(book, { bookType:'xlsx', type:'array', compression:true });
}
export function downloadSingleInvoiceExcel(inv, bizName) {
  const blob = new Blob([buildSingleInvoiceExcel(inv,bizName)], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const no = text(inv.number).replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim().slice(0,80) || text(inv.id).replace(/[^0-9]/g,'') || 'محفوظة';
  const a = Object.assign(document.createElement('a'), { href:url, download:`فاتورة-${inv.type==='sale'?'بيع':'شراء'}-${no}.xlsx` });
  try { document.body.appendChild(a); a.click(); }
  finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
