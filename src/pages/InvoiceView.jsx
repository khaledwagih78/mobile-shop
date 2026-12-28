import InvoicePriceAverages from '../components/InvoicePriceAverages';
import { useState, useEffect, useRef } from'react';
import { useParams, useNavigate, useSearchParams } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, cancelInvoice, restoreInvoice, convertQuote, convertPurchaseOrder, getSetting, invoiceRevision, missingCostFix, recalcInvoiceCost } from'../db';
import { money, fmt, fmtDate, fmtDay, can, canUser, waLink, WA_TPL_DEFAULTS } from'../utils';
import { buildEtaDocument, etaValidate, etaApplies } from'../eta';
import { buildPayText, payConfigured } from'../pay';
import { useAuth } from'../auth';
import { downloadSingleInvoiceExcel } from'../invoiceExcel';
import { useProfitUnlocked, ProfitLockButton } from'../components/ProfitGate';
import InvoiceApproval from'../components/InvoiceApproval';
import { inspectSalePrices } from '../salePriceGuard';
import SalePriceWarning from '../components/SalePriceWarning';
import { Modal } from'../components/UI';
import { FileText, Printer, Receipt, MessageSquare, Check, RotateCcw, CheckCircle2, WifiOff, Ban, ClipboardList, CreditCard, Pencil, Download } from'lucide-react';

// Build the WhatsApp message text for an invoice (no hooks — safe to call anywhere).
function buildWaText(inv, bizName, footer ='شكراً لتعاملكم معنا') {
  const isSale = inv.type ==='sale' || inv.type ==='quote';
  const head = inv.type ==='quote' ?'عرض سعر' : isSale ?'بيع' :'شراء';
  let t =`*${bizName}*\nفاتورة ${head} رقم: ${inv.number}\n`;
  t +=`التاريخ: ${fmtDate(inv.createdAt)}\n`;
  if (inv.partyName) t +=`${isSale ?'العميل' :'المورد'}: ${inv.partyName}\n`;
  t +=`------------------\n`;
  inv.lines.forEach((l) => { t +=`${l.name} × ${fmt(l.qty)} = ${fmt(l.qty * l.price)}\n`; });
  t +=`------------------\n`;
  if (inv.discount > 0) t +=`الخصم: ${money(inv.discount)}\n`;
  if (inv.tax > 0) t +=`${inv.taxName ||'ضريبة'}: ${money(inv.tax)}\n`;
  t +=`*الإجمالي: ${money(inv.total)}*\n`;
  if (inv.remaining > 0) t +=`المتبقي: ${money(inv.remaining)}\n`;
  if (inv.remaining > 0 && inv.dueDate) t +=`تاريخ الاستحقاق: ${inv.dueDate}\n`;
  t += footer ||'شكراً لتعاملكم معنا';
  return t;
}

export default function InvoiceView() {
  const { id } = useParams();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const { user } = useAuth();
  const profitUnlocked = useProfitUnlocked();
  const [excelErrorId, setExcelErrorId] = useState(null);
  const [gate, setGate] = useState(null); // { title, message, onConfirm }
  const [poConv, setPoConv] = useState(null);
  const [convertingPO, setConvertingPO] = useState(false);
  const [purchaseError, setPurchaseError] = useState('');
  const [quoteExceptionReason, setQuoteExceptionReason] = useState('');
  useEffect(() => setQuoteExceptionReason(''), [id]);
  const suppliers = useLiveQuery(() => poConv ? db.suppliers.orderBy('name').toArray() : [], [!!poConv], []);
  const [waPending, setWaPending] = useState(false); // offline: invoice queued for WhatsApp send
  const sentRef = useRef(false);
  const inv = useLiveQuery(() => db.invoices.get(Number(id)), [id]);
  // empty company name falls back to a neutral label so printed invoices aren't blank
  const bizNameRaw = useLiveQuery(() => getSetting('bizName',''), [],'');
  const bizName = bizNameRaw ||'نظام المبيعات والمخزون';
  const waAutoSend = useLiveQuery(() => getSetting('waAutoSend', false), [], false);
  const logo = useLiveQuery(() => getSetting('bizLogo',''), [],'');
  const address = useLiveQuery(() => getSetting('bizAddress',''), [],'');
  const shopPhone = useLiveQuery(() => getSetting('bizPhone',''), [],'');
  const returnPolicy = useLiveQuery(() => getSetting('returnPolicy',''), [],'');
  const waFooter = useLiveQuery(() => getSetting('waTplInvoiceFooter', WA_TPL_DEFAULTS.invoiceFooter), [], WA_TPL_DEFAULTS.invoiceFooter);
  const etaCfg = useLiveQuery(() => getSetting('eta', {}), [], {});
  const payCfg = useLiveQuery(() => getSetting('pay', {}), [], {});
  const allItems = useLiveQuery(() => db.items.toArray(), [], []);
  const warranty = useLiveQuery(() => getSetting('warranty',''), [],'');
  const party = useLiveQuery(
    () => (inv?.partyId ? (inv.type ==='sale' || inv.type ==='quote' ? db.customers : db.suppliers).get(inv.partyId) : undefined),
    [inv?.partyId, inv?.type]
  );

  // Auto-send to WhatsApp when arriving with ?send=1 from a freshly-saved sale/quote.
  useEffect(() => {
    if (sentRef.current) return;
    if (sp.get('send') !=='1' || waAutoSend !== true) return;
    if (!inv || party === undefined) return; // still loading
    const phone = (party && party.phone ||'').trim();
    if (!phone) return;
    sentRef.current = true;
    if (navigator.onLine) {
      window.open(waLink(phone, buildWaText(inv, bizName, waFooter)),'_blank');
    } else {
      setWaPending(true); // no internet — keep it ready to send from the button
    }
  }, [inv, party, waAutoSend, bizName, waFooter, sp]);

  if (!inv) return <div className="card empty">جاري التحميل...</div>;

  const isSale = inv.type ==='sale';
  const editable = user?.role === 'admin' && inv.status === 'active' && ['sale', 'purchase'].includes(inv.type);

  const exportable = Boolean(user && ['sale', 'purchase'].includes(inv.type));
  const exportExcel = () => {
    setExcelErrorId(null);
    try { downloadSingleInvoiceExcel(inv, bizName); }
    catch { setExcelErrorId(inv.id); }
  };

  const waText = () => buildWaText(inv, bizName, waFooter);

  // WhatsApp payment-request message (amount = what's still owed on this invoice).
  const payText = () => buildPayText({
    shop: bizName, no: inv.number, amount: inv.remaining,
    methods: payCfg || {}, payUrl: (payCfg && payCfg.payUrl) ||'',
  });
  const showPay = inv.type ==='sale' && inv.status ==='active' && (inv.remaining || 0) > 0 && payConfigured(payCfg);

  // Build + download the ETA e-invoice document (unsigned JSON) for signing & upload.
  const exportEta = () => {
    const missing = etaValidate(inv, { settings: etaCfg, items: allItems });
    if (missing.length) {
      alert('يتعذّر توليد ملف الفاتورة الإلكترونية — أكمل الناقص:\n\n• ' + missing.join('\n• '));
      return;
    }
    const doc = buildEtaDocument(inv, { settings: etaCfg, customer: party, items: allItems });
    const blob = new Blob([JSON.stringify({ documents: [doc] }, null, 2)], { type:'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download =`eta-${inv.number}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const costFix = user?.role === 'admin' ? missingCostFix(inv, allItems) : null;
  const doRecalc = async () => {
    if (!profitUnlocked) return alert('افتح قفل الأرباح الأول (من سطر الربح تحت الفاتورة).');
    if (!costFix.fixed) return alert('حط سعر الشراء للأصناف في المخزون الأول.');
    const note = costFix.stillMissing ? `\nلسه ${costFix.stillMissing} صنف من غير سعر شراء.` : '';
    if (!confirm(`الربح الحالي: ${money(inv.profit)}\nالربح بعد التصحيح: ${money(costFix.profit)}${note}\nهتتحسب بسعر الشراء الحالي. متابعة؟`)) return;
    try {
      await recalcInvoiceCost(inv.id, user, invoiceRevision(inv));
    } catch (e) {
      alert(e.message);
    }
  };

  const doCancel = () => {
    setGate({
      title:`إلغاء الفاتورة ${inv.number}`,
      message:'سيتم عكس حركة المخزون والأرصدة. الفاتورة تفضل محفوظة وتقدر ترجّعها في أي وقت.',
      onConfirm: (credentials, reason) => cancelInvoice(inv.id, user, invoiceRevision(inv), reason, credentials),
    });
  };

  const doRestore = () => {
    setGate({
      title:`استرجاع الفاتورة ${inv.number}`,
      message:'هيتم إرجاع الفاتورة وتطبيق حركة المخزون والأرصدة من جديد.',
      onConfirm: (credentials, reason) => restoreInvoice(inv.id, user, invoiceRevision(inv), reason, credentials),
    });
  };

  const doConvert = async () => {
    setPurchaseError('');
    try {
      const res = await convertQuote(inv.id, user.name, { userId: user.id, pricingExceptionReason: quoteExceptionReason });
      if (res) nav('/invoices/' + res.id + '?new=1');
    } catch (error) { setPurchaseError(error?.message || 'تعذّر تحويل عرض السعر.'); }
  };

  const doConvertPO = async () => {
    if (convertingPO) return;
    setPurchaseError('');
    setConvertingPO(true);
    try {
      const res = await convertPurchaseOrder(inv.id, {
        extraCosts: Number(poConv.extraCosts) || 0, allocation: poConv.allocation,
        paid: poConv.paid === '' ? null : Number(poConv.paid), userName: user.name,
        supplierId: Number(poConv.supplierId) || null,
      });
      setPoConv(null);
      if (res) nav('/invoices/' + res.id + '?new=1');
    } catch (error) { setPurchaseError(error?.message || 'تعذّر تحويل طلب الشراء.'); }
    finally { setConvertingPO(false); }
  };

  const exportPDF = () => {
    const win = window.open('','_blank');
    if (!win) return alert('اسمح النافذة المنبثقة لتصدير PDF');
    win.document.write(`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8">
      <title>فاتورة ${inv.number}</title>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family:'Cairo', Tahoma, sans-serif; padding: 24px; color: #222; }
        .header { text-align: center; border-bottom: 3px solid #0F4C5C; padding-bottom: 12px; margin-bottom: 16px; }
        .header h1 { font-size: 22px; color: #0F4C5C; }
        .header p { font-size: 13px; color: #666; margin-top: 4px; }
        .info { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 16px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
        th { background: #0F4C5C; color: #fff; padding: 8px; font-size: 12px; }
        td { padding: 8px; border-bottom: 1px solid #eee; font-size: 13px; }
        .totals { width: 280px; margin-left: auto; }
        .totals .row { display: flex; justify-content: space-between; padding: 4px 0; font-size: 13px; }
        .totals .grand { border-top: 2px solid #0F4C5C; font-weight: 800; font-size: 16px; padding-top: 8px; }
        .footer { text-align: center; margin-top: 20px; font-size: 12px; color: #888; }
        @media print { body { padding: 12px; } }
      </style>
    </head><body>
      <div class="header">
        ${logo ?`<img src="${logo}" style="max-height:70px;margin-bottom:6px"/><br/>` :''}
        <h1>${bizName}</h1>
        ${address ?`<p>${address}</p>` :''}
        ${shopPhone ?`<p> ${shopPhone}</p>` :''}
        <p>فاتورة ${isSale ?'بيع' :'شراء'} رقم: ${inv.number}</p>
      </div>
      <div class="info">
        <div>
          <b>${isSale ?'العميل' :'المورد'}:</b> ${inv.partyName ||'نقدي'}<br/>
          <b>التاريخ:</b> ${fmtDate(inv.createdAt)}
        </div>
        <div style="text-align:left">
          <b>الموظف:</b> ${inv.userName}<br/>
          <b>رقم:</b> ${inv.number}
        </div>
      </div>
      <table>
        <thead><tr><th>الصنف</th><th>الكود</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
        <tbody>
          ${inv.lines.map((l) =>`<tr><td>${l.name}</td><td>${l.code}</td><td>${fmt(l.qty)}</td><td>${fmt(l.price)}</td><td>${fmt(l.qty * l.price)}</td></tr>`).join('')}
        </tbody>
      </table>
      <div class="totals">
        <div class="row"><span>الإجمالي</span><span>${money(inv.subtotal)}</span></div>
        ${inv.discount > 0 ?`<div class="row"><span>الخصم</span><span>-${money(inv.discount)}</span></div>` :''}
        ${inv.tax > 0 ?`<div class="row"><span>${inv.taxName ||'ضريبة'} (${fmt(inv.taxRate)}%)</span><span>${money(inv.tax)}</span></div>` :''}
        <div class="row"><span>المدفوع</span><span>${money(inv.paid)}</span></div>
        ${inv.remaining > 0 ?`<div class="row" style="color:#e67e22"><span>المتبقي</span><span>${money(inv.remaining)}</span></div>` :''}
        ${inv.remaining > 0 && inv.dueDate ?`<div class="row" style="color:#e67e22"><span>تاريخ الاستحقاق</span><span>${inv.dueDate}</span></div>` :''}
        <div class="row grand"><span>الصافي</span><span>${money(inv.total)}</span></div>
      </div>
      <div class="footer">
        ${returnPolicy ?`<div style="margin-bottom:3px">↩ ${returnPolicy}</div>` :''}
        ${warranty ?`<div style="margin-bottom:3px"> ${warranty}</div>` :''}
        <div style="margin-top:6px">شكراً لتعاملكم معنا — ${bizName}</div>
      </div>
      <script>window.onload = () => { window.print(); }</script>
    </body></html>`);
    win.document.close();
  };

  // Thermal receipt for 58mm / 80mm roll printers (compact, monospace numbers).
  const printReceipt = (mm) => {
    const win = window.open('','_blank');
    if (!win) return alert('اسمح النافذة المنبثقة للطباعة');
    const w = mm === 58 ? 58 : 80;
    const line = (a, b) =>`<div class="l"><span>${a}</span><span>${b}</span></div>`;
    win.document.write(`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8">
      <title>إيصال ${inv.number}</title>
      <style>
        * { margin:0; padding:0; box-sizing:border-box; }
        @page { size: ${w}mm auto; margin: 0; }
        body { width:${w}mm; font-family:'Cairo',Tahoma,monospace; color:#000; padding:4px 6px; font-size:${w === 58 ? 11 : 12}px; }
        .c { text-align:center; }
        h1 { font-size:${w === 58 ? 14 : 16}px; }
        .muted { color:#333; font-size:${w === 58 ? 9 : 10}px; }
        hr { border:0; border-top:1px dashed #000; margin:5px 0; }
        table { width:100%; border-collapse:collapse; }
        td { padding:2px 0; vertical-align:top; }
        .qty { text-align:center; width:22px; } .amt { text-align:left; white-space:nowrap; }
        .l { display:flex; justify-content:space-between; padding:1px 0; }
        .grand { font-weight:800; font-size:${w === 58 ? 13 : 15}px; border-top:1px solid #000; padding-top:3px; margin-top:3px; }
      </style></head><body>
      <div class="c">
        ${logo ?`<img src="${logo}" style="max-height:46px"/><br/>` :''}
        <h1>${bizName}</h1>
        ${address ?`<div class="muted">${address}</div>` :''}
        ${shopPhone ?`<div class="muted"> ${shopPhone}</div>` :''}
      </div>
      <hr/>
      <div class="muted">فاتورة ${isSale ?'بيع' :'شراء'} رقم: <b>${inv.number}</b></div>
      <div class="muted">${fmtDate(inv.createdAt)} — ${inv.partyName ||'نقدي'}</div>
      <hr/>
      <table><tbody>
        ${inv.lines.map((l) =>`<tr><td>${l.name}</td><td class="qty">${fmt(l.qty)}×</td><td class="amt">${fmt(l.qty * l.price)}</td></tr>`).join('')}
      </tbody></table>
      <hr/>
      ${line('الإجمالي', money(inv.subtotal))}
      ${inv.discount > 0 ? line('الخصم','-' + money(inv.discount)) :''}
      ${inv.tax > 0 ? line((inv.taxName ||'ضريبة') +` ${fmt(inv.taxRate)}%`, money(inv.tax)) :''}
      <div class="l grand"><span>الصافي</span><span>${money(inv.total)}</span></div>
      ${line('المدفوع', money(inv.paid))}
      ${inv.remaining > 0 ? line('المتبقي', money(inv.remaining)) :''}
      ${inv.remaining > 0 && inv.dueDate ? line('الاستحقاق', inv.dueDate) :''}
      <hr/>
      <div class="c muted">
        ${warranty ?`<div> ${warranty}</div>` :''}
        <div>شكراً لتعاملكم معنا </div>
      </div>
      <script>window.onload = () => { window.print(); setTimeout(() => window.close(), 300); }</script>
    </body></html>`);
    win.document.close();
  };

  return (
    <>
      <div className="page-head">
        <h1>فاتورة {inv.number}</h1>
        <div style={{ display:'flex', gap: 8, flexWrap:'wrap' }}>
          {exportable && <button className="btn ghost" type="button" onClick={exportExcel}>
            <Download size={15} aria-hidden="true" /> تصدير Excel
          </button>}
          {editable && <button className="btn ghost" onClick={() => nav('/invoices/' + inv.id + '/edit')}>
            <Pencil size={15} /> تعديل الفاتورة
          </button>}
          <button className="btn ghost" onClick={exportPDF}> <FileText size={15} /> تصدير PDF </button>
          <button className="btn ghost" onClick={() => window.print()}> <Printer size={15} /> طباعة </button>
          <button className="btn ghost" onClick={() => printReceipt(80)} title="طابعة رول حرارية 80مم"> <Receipt size={15} /> إيصال 80مم </button>
          <button className="btn ghost" onClick={() => printReceipt(58)} title="طابعة رول حرارية 58مم"> <Receipt size={15} /> إيصال 58مم </button>
          <a className="btn ghost" href={waLink(party?.phone, waText())} target="_blank" rel="noreferrer">
            <MessageSquare size={15} />
            واتساب{party?.phone ?' العميل' :''}
          </a>
          {showPay && (
            <a className="btn ghost" href={waLink(party?.phone, payText())} target="_blank" rel="noreferrer"
              title="إرسال طلب دفع للعميل على واتساب (فودافون كاش / إنستاباي)">
              <CreditCard size={15} /> لينك دفع
            </a>
          )}
          {etaCfg?.enabled && etaApplies(inv.type) && (
            <button className="btn ghost" onClick={exportEta} title="توليد ملف الفاتورة الإلكترونية (JSON) للتوقيع والرفع"> <FileText size={15} /> ملف ETA </button>
          )}
          {inv.type ==='quote' && inv.status ==='quote' && (
            <button className="btn accent" onClick={doConvert}> <Check size={15} /> تحويل لفاتورة بيع </button>
          )}
          {inv.type ==='po' && inv.status ==='po' && (
            <button className="btn accent" onClick={() => { setPurchaseError(''); setPoConv({ extraCosts:'', allocation:'value', paid:'', supplierId:String(inv.partyId || '') }); }}> <Check size={15} /> تحويل لفاتورة شراء </button>
          )}
          {costFix && costFix.fixed + costFix.stillMissing > 0 && (
            <button className="btn accent" onClick={doRecalc}>إعادة حساب ربح الفاتورة</button>
          )}
          {inv.status ==='active' && (inv.type ==='sale' || inv.type ==='purchase') && canUser(user,'cancelInvoice') && (
            <button className="btn danger" onClick={doCancel}>إلغاء الفاتورة</button>
          )}
          {inv.status ==='cancelled' && canUser(user,'cancelInvoice') && (
            <button className="btn" style={{ background:'var(--green, #27ae60)' }} onClick={doRestore}> <RotateCcw size={15} /> استرجاع الفاتورة </button>
          )}
        </div>
      </div>

      {excelErrorId === inv.id && <p className="card" role="alert">تعذّر تنزيل ملف Excel لهذه الفاتورة. جرّب مرة تانية.</p>}

      {sp.get('edited') && <p role="status" className="card">تم حفظ تعديل الفاتورة.</p>}

      {sp.get('new') && inv.status ==='active' && (
        <div className="card" style={{ borderColor:'var(--green)', marginBottom: 14, color:'var(--green)', fontWeight: 800, display:'flex', alignItems:'center', gap: 6 }}>
          <CheckCircle2 size={16} />
          <span>تم حفظ الفاتورة بنجاح</span>
        </div>
      )}
      {waPending && (
        <div className="card" style={{ borderColor:'var(--amber)', marginBottom: 14, color:'var(--amber)', fontWeight: 700, display:'flex', justifyContent:'space-between', alignItems:'center', gap: 10, flexWrap:'wrap' }}>
          <span style={{ display:'flex', alignItems:'center', gap: 6 }}>
            <WifiOff size={16} />
            لا يوجد إنترنت — الفاتورة جاهزة للإرسال على واتساب. اضغط الزر أول ما النت يرجع.
          </span>
          <a className="btn accent sm" href={waLink(party?.phone, waText())} target="_blank" rel="noreferrer"
            onClick={() => setWaPending(false)}>
            <MessageSquare size={14} />
            إرسال الآن
          </a>
        </div>
      )}
      {inv.status ==='cancelled' && (
        <div className="card" style={{ borderColor:'var(--red)', marginBottom: 14, color:'var(--red)', fontWeight: 800, display:'flex', alignItems:'center', gap: 6 }}>
          <Ban size={16} />
          <span>فاتورة ملغاة — بواسطة {inv.cancelledBy} في {fmtDate(inv.cancelledAt)}</span>
        </div>
      )}
      {inv.type ==='quote' && inv.status ==='quote' && (
        <div className="card" style={{ borderColor:'var(--amber)', marginBottom: 14, color:'var(--amber)', fontWeight: 700, display:'flex', alignItems:'center', gap: 6 }}>
          <FileText size={16} />
          <span>عرض سعر — لا يؤثر على المخزون. اضغط"تحويل لفاتورة بيع" عند موافقة العميل.</span>
        </div>
      )}
      {inv.type === 'quote' && inv.status === 'quote' && <SalePriceWarning
        assessment={inspectSalePrices(inv.lines.map(l => ({ ...l,
          cost: Math.max(Number(l.cost) || 0, (Number(allItems.find(it => it.id === l.itemId)?.costPrice) || 0) * (l.factor || 1)) })), inv.discount)}
        allowed={canUser(user, 'sellBelowCost')} reason={quoteExceptionReason} setReason={setQuoteExceptionReason} />}
      {inv.type ==='po' && inv.status ==='po' && (
        <div className="card" style={{ borderColor:'var(--amber)', marginBottom: 14, color:'var(--amber)', fontWeight: 700, display:'flex', alignItems:'center', gap: 6 }}>
          <ClipboardList size={16} />
          <span>طلب شراء — لا يؤثر على المخزون. عند الاستلام اضغط"تحويل لفاتورة شراء" (تقدر تضيف مصاريف شحن/جمارك توزّع على التكلفة).</span>
        </div>
      )}
      {inv.status ==='converted' && (
        <div className="card" style={{ borderColor:'var(--green)', marginBottom: 14, color:'var(--green)', fontWeight: 700, display:'flex', alignItems:'center', gap: 6 }}>
          <CheckCircle2 size={16} />
          <span>تم تحويل عرض السعر إلى فاتورة بيع.</span>
        </div>
      )}
      {(inv.type ==='sale_return' || inv.type ==='purchase_return') && (
        <div className="card" style={{ marginBottom: 14, fontWeight: 700 }}>
          {inv.type ==='sale_return' ?'↩ مرتجع بيع' :'↪ مرتجع شراء'} — تم تعديل المخزون والأرصدة.
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <p><b>{isSale ?'العميل' :'المورد'}:</b> {inv.partyName ||'نقدي'}</p>
          <p><b>التاريخ:</b> {fmtDate(inv.createdAt)}</p>
          <p><b>الموظف:</b> {inv.userName}</p>
        </div>
        <div className="card">
          <div className="totals">
            <div className="trow"><span>قبل الخصم</span><span className="num">{money(inv.subtotal)}</span></div>
            <div className="trow"><span>الخصم</span><span className="num">- {money(inv.discount)}</span></div>
            {inv.tax > 0 && <div className="trow"><span>{inv.taxName ||'ضريبة'} ({fmt(inv.taxRate)}%)</span><span className="num">+ {money(inv.tax)}</span></div>}
            <div className="trow"><span>المدفوع</span><span className="num">{money(inv.paid)}</span></div>
            {inv.remaining > 0 && <div className="trow" style={{ color:'var(--amber)' }}><span>المتبقي</span><span className="num">{money(inv.remaining)}</span></div>}
            {inv.remaining > 0 && inv.dueDate && <div className="trow" style={{ color:'var(--amber)' }}><span>تاريخ الاستحقاق</span><span className="num">{fmtDay(inv.dueDate)}</span></div>}
            {isSale && user?.role === 'admin' && (
              <div className="trow screen-profit-only" style={{ color:'var(--green)' }}>
                <span>الربح</span>
                <span className="num">{profitUnlocked ? money(inv.profit) : <ProfitLockButton className="btn ghost sm" />}</span>
              </div>
            )}
            <div className="trow grand"><span>الصافي</span><span className="num">{money(inv.total)}</span></div>
          </div>
        </div>
      </div>

      <div className="table-wrap" style={{ marginTop: 14 }}>
        <table>
          <thead><tr><th>الصنف</th><th>الكود</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i}>
                <td>{l.name}</td>
                <td className="num muted">{l.code}</td>
                <td className="num">{fmt(l.qty)}</td>
                <td className="num">{fmt(l.price)}</td>
                <td className="num">{fmt(l.qty * l.price)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(inv.type === 'sale' || inv.type === 'purchase') && <InvoicePriceAverages lines={inv.lines} />}

      <button className="btn ghost" style={{ marginTop: 16 }} onClick={() => nav(-1)}>→ رجوع</button>

      {/* print layout (80mm receipt friendly) */}
      <div className="print-area">
        <div className="invoice-print" dir="rtl">
          {logo && <img src={logo} alt="" style={{ maxHeight: 56, display:'block', margin:'0 auto 6px' }} />}
          <h2>{bizName}</h2>
          {(address || shopPhone) && (
            <div className="ph" style={{ marginTop: 0 }}>
              {address}{address && shopPhone ?' ·' :''}{shopPhone ?` ${shopPhone}` :''}
            </div>
          )}
          <div className="ph">
            فاتورة {isSale ?'بيع' :'شراء'} رقم {inv.number}<br />
            {fmtDate(inv.createdAt)}<br />
            {inv.partyName ?`${isSale ?'العميل' :'المورد'}: ${inv.partyName}` :'عميل نقدي'}
          </div>
          <table>
            <thead><tr><th>الصنف</th><th>كمية</th><th>سعر</th><th>إجمالي</th></tr></thead>
            <tbody>
              {inv.lines.map((l, i) => (
                <tr key={i}><td>{l.name}</td><td>{fmt(l.qty)}</td><td>{fmt(l.price)}</td><td>{fmt(l.qty * l.price)}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="tot">
            {inv.discount > 0 && <>الخصم: {money(inv.discount)}<br /></>}
            {inv.tax > 0 && <>{inv.taxName ||'ضريبة'}: {money(inv.tax)}<br /></>}
            الإجمالي: {money(inv.total)}<br />
            المدفوع: {money(inv.paid)}
            {inv.remaining > 0 && <><br />المتبقي: {money(inv.remaining)}</>}
          </div>
          {(returnPolicy || warranty) && (
            <div className="ph" style={{ marginTop: 8, fontSize: 11 }}>
              {returnPolicy && <div>↩ {returnPolicy}</div>}
              {warranty && <div> {warranty}</div>}
            </div>
          )}
          <div className="ph" style={{ marginTop: 8 }}>شكراً لتعاملكم معنا</div>
        </div>
      </div>

      {gate && (
        <InvoiceApproval actor={user} requireOpPassword
          title={gate.title} message={gate.message}
          onConfirm={gate.onConfirm} onClose={() => setGate(null)}
        />
      )}

      {!poConv && purchaseError && <p role="alert" className="card">{purchaseError}</p>}
      {poConv && (
        <Modal title={`تحويل طلب الشراء ${inv.number} لفاتورة`} onClose={() => setPoConv(null)}>
          {suppliers.some(s => s.id === inv.partyId) ? <p>المورد: {suppliers.find(s => s.id === inv.partyId).name}</p> : (
            <div className="field"><label htmlFor="po-supplier">المورد (مطلوب)</label>
              <select id="po-supplier" className="input" value={poConv.supplierId} onChange={e => setPoConv({ ...poConv, supplierId: e.target.value })}>
                <option value="">اختار موردًا</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          )}
          {purchaseError && <p role="alert">{purchaseError}</p>}
          <div className="field"><label>مصاريف إضافية (شحن / جمارك / نقل)</label>
            <input className="input" type="number" min="0" value={poConv.extraCosts}
              onChange={(e) => setPoConv({ ...poConv, extraCosts: e.target.value })} placeholder="0" autoFocus /></div>
          <div className="field"><label>توزيع المصاريف على الأصناف</label>
            <select className="input" value={poConv.allocation} onChange={(e) => setPoConv({ ...poConv, allocation: e.target.value })}>
              <option value="value">حسب قيمة الصنف</option>
              <option value="qty">حسب الكمية</option>
            </select></div>
          <div className="field"><label>المدفوع للمورد (اتركه فارغاً = دفع كامل)</label>
            <input className="input" type="number" min="0" value={poConv.paid}
              onChange={(e) => setPoConv({ ...poConv, paid: e.target.value })} placeholder={String(inv.total)} /></div>
          <p className="muted" style={{ fontSize: 12 }}>المصاريف الإضافية تُضاف لتكلفة الأصناف (تكلفة فعلية) وتُسجّل قيد محاسبي.</p>
          <button className="btn accent block" onClick={doConvertPO} disabled={convertingPO || !suppliers.some(s => s.id === inv.partyId || s.id === Number(poConv.supplierId))}> تأكيد التحويل</button>
        </Modal>
      )}
    </>
  );
}
