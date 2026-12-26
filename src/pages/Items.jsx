import { useMemo, useState } from'react';
import { useProfitUnlocked } from'../components/ProfitGate';
import { NavLink } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, nowISO, queueSync, getSetting, stockOf, getCustomFields, logAudit } from'../db';
import { money, fmt, fmtDate, can, canUser, marginPct, genBarcode } from'../utils';
import { useAuth } from'../auth';
import { Modal } from'../components/UI';
import { Barcode, barcodeSVG } from'../components/Barcode';
import { CustomFieldInputs } from'./CustomFields';
import { Tags, Percent, RefreshCw, Plus, Boxes, FileSpreadsheet, ArrowLeftRight, ClipboardCheck } from'lucide-react';
import { ETA_UNITS, ETA_ITEM_TYPES } from'../eta';
import { hasPurchaseCost } from '../purchaseCostGuard';

const EMPTY = { code:'', barcode:'', name:'', brand:'', category:'', costUSD:'', costPrice:'', salePrice:'', wholesalePrice:'', wholesaleMinQty:'', minStock:'', stock:'', baseUnit:'قطعة', units: [], taxable: true, showOnline: false, expiry:'', batch:'', etaItemType:'EGS', etaItemCode:'', etaUnit:'EA' };

export default function Items() {
  const { user, activeBranch, branches } = useAuth();
  const items = useLiveQuery(() => db.items.orderBy('name').toArray(), [], []);
  const st = (it) => stockOf(it, activeBranch); // qty at the active branch
  const branchName = branches.find((b) => b.id === activeBranch)?.name ||'الفرع';
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [brandFilter, setBrandFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [priceFrom, setPriceFrom] = useState('');
  const [priceTo, setPriceTo] = useState('');
  const [sortField, setSortField] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const [form, setForm] = useState(null);
  const [originalForm, setOriginalForm] = useState(null);
  const [formError, setFormError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [savingItem, setSavingItem] = useState(false);
  const [movesFor, setMovesFor] = useState(null);
  const [labelFor, setLabelFor] = useState(null);
  const [showPricer, setShowPricer] = useState(false);
  const [sel, setSel] = useState([]); // selected item ids for the label sheet
  const editable = can(user.role,'editItem');
  const profitUnlocked = useProfitUnlocked();
  const showCost = canUser(user,'viewCost');
  const usdRate = useLiveQuery(() => getSetting('usdRate', 0), [], 0);
  const defMargin = useLiveQuery(() => getSetting('defaultMargin', 0), [], 0);
  const customFields = useLiveQuery(() => getCustomFields('item'), [], []);
  const etaOn = useLiveQuery(async () => ((await getSetting('eta', {})) || {}).enabled === true, [], false);

  const brands = useMemo(() => [...new Set(items.map((it) => it.brand).filter(Boolean))].sort(), [items]);
  const categories = useMemo(() => [...new Set(items.map((it) => it.category).filter(Boolean))].sort(), [items]);

  const onUsdChange = (v) => {
    const patch = { costUSD: v };
    const usd = Number(v);
    if (usd > 0 && Number(usdRate) > 0) {
      patch.costPrice = Math.round(usd * Number(usdRate) * 100) / 100;
      if (Number(defMargin) > 0) {
        patch.salePrice = Math.round(patch.costPrice * (1 + Number(defMargin) / 100));
        patch.wholesalePrice = Math.round(patch.costPrice * (1 + (Number(defMargin) * 0.6) / 100));
      }
    }
    setForm((f) => ({ ...f, ...patch }));
  };

  const reprice = async () => {
    const rate = Number(usdRate);
    if (!rate) return alert('حددي سعر صرف الدولار في صفحة الإعدادات أولاً');
    const usdItems = items.filter((it) => (it.costUSD || 0) > 0);
    if (!usdItems.length) return alert('لا توجد أصناف مسجّل لها تكلفة بالدولار بعد');
    if (!confirm(`سيتم تحديث سعر الشراء لـ ${usdItems.length} صنف بسعر صرف ${rate} ج.م للدولار. متابعة؟`)) return;
    const updSale = Number(defMargin) > 0 && confirm(`تحديث سعر البيع أيضاً بنسبة ربح ${defMargin}%؟`);
    for (const it of usdItems) {
      const costPrice = Math.round(it.costUSD * rate * 100) / 100;
      const patch = { costPrice };
      if (updSale) {
        patch.salePrice = Math.round(costPrice * (1 + Number(defMargin) / 100));
        patch.wholesalePrice = Math.round(costPrice * (1 + (Number(defMargin) * 0.6) / 100));
      }
      await db.items.update(it.id, patch);
    }
    await queueSync('items','reprice', { rate, count: usdItems.length });
    alert(` تم تحديث أسعار ${usdItems.length} صنف`);
  };

  const list = useMemo(() => {
    let l = items;
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((it) =>
      (it.name ||'').toLowerCase().includes(t) ||
      (it.code ||'').toLowerCase().includes(t) ||
      (it.barcode ||'').includes(t) ||
      (it.brand ||'').toLowerCase().includes(t)
    );
    if (filter ==='low') l = l.filter((it) => st(it) <= (it.minStock || 0));
    if (filter === 'missingCost') l = l.filter(it => !hasPurchaseCost(it.costPrice));
    if (brandFilter) l = l.filter((it) => it.brand === brandFilter);
    if (catFilter) l = l.filter((it) => it.category === catFilter);
    if (priceFrom) l = l.filter((it) => (it.salePrice || 0) >= Number(priceFrom));
    if (priceTo) l = l.filter((it) => (it.salePrice || 0) <= Number(priceTo));

    l = [...l];
    l.sort((a, b) => {
      const va = sortField ==='stock' ? st(a) : (a[sortField] ||'');
      const vb = sortField ==='stock' ? st(b) : (b[sortField] ||'');
      if (typeof va ==='number') return sortDir ==='asc' ? va - vb : vb - va;
      return sortDir ==='asc' ? String(va).localeCompare(String(vb),'ar') : String(vb).localeCompare(String(va),'ar');
    });
    return l;
  }, [items, q, filter, brandFilter, catFilter, priceFrom, priceTo, sortField, sortDir, activeBranch]);

  const toggleSort = (field) => {
    if (sortField === field) setSortDir((d) => d ==='asc' ?'desc' :'asc');
    else { setSortField(field); setSortDir('asc'); }
  };
  const sortIcon = (field) => sortField === field ? (sortDir ==='asc' ?' ▲' :' ▼') :'';

  const openItem = it => {
    const initial = it ? { ...it, stock: st(it) } : { ...EMPTY };
    setOriginalForm(initial);
    setForm(initial);
    setFormError('');
    setSaveNotice('');
  };
  // Keep sync timestamps, stock history, and unrelated fields out of an old form snapshot.
  const fieldsFor = f => ({
    code:f.code || '', barcode:f.barcode || '', name:f.name.trim(), brand:f.brand || '', category:f.category || '',
    baseUnit:(f.baseUnit || 'قطعة').trim() || 'قطعة',
    units:(f.units || []).filter(u => u.name && Number(u.factor) > 1).map(u => ({name:u.name.trim(), factor:Number(u.factor)})),
    costUSD:Number(f.costUSD) || 0, costPrice:Number(f.costPrice) || 0,
    salePrice:Number(f.salePrice) || 0, wholesalePrice:Number(f.wholesalePrice) || 0,
    wholesaleMinQty:Number(f.wholesaleMinQty) || 0, minStock:Number(f.minStock) || 0,
    taxable:f.taxable !== false, showOnline:f.showOnline === true,
    expiry:f.expiry || '', batch:f.batch || '', etaItemType:f.etaItemType || 'EGS',
    etaItemCode:f.etaItemCode || '', etaUnit:f.etaUnit || 'EA', custom:f.custom || {},
  });
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const saveItem = async () => {
    if (savingItem || !form || !editable) return;
    setFormError('');
    if (!hasPurchaseCost(form.costPrice)) { setFormError('أدخل سعر شراء أكبر من صفر من فاتورة المورد؛ لا يمكن اعتبار التكلفة المجهولة صفرًا.'); return; }
    const stockVal = Number(form.stock) || 0;
    if (!Number.isFinite(stockVal) || stockVal < 0) { setFormError('راجع كمية المخزون.'); return; }
    const base = fieldsFor(form);
    setSavingItem(true);
    try {
      const saved = await db.transaction('rw',[db.items,db.auditLog,db.syncQueue],async () => {
        if (form.id) {
          const existing = await db.items.get(form.id);
          if (!existing) throw new Error('الصنف لم يعد موجودًا. لم يتم الحفظ.');
          const original = fieldsFor(originalForm);
          const current = fieldsFor(existing);
          const patch = {};
          for (const [key,value] of Object.entries(base)) {
            if (same(value,original[key])) continue;
            if (!same(current[key],original[key]) && !same(current[key],value)) throw new Error('بيانات الصنف اتغيرت من جهاز آخر. افتحه من جديد قبل الحفظ.');
            patch[key] = value;
          }
          // Only a deliberate quantity edit may change stock, and never overwrite a newer count.
          if (stockVal !== (Number(originalForm.stock) || 0)) {
            if (stockOf(existing,activeBranch) !== (Number(originalForm.stock) || 0)) throw new Error('رصيد المخزون اتغير. افتح الصنف من جديد قبل تعديل الكمية.');
            patch.stocks = {...(existing.stocks || {}),[activeBranch]:stockVal};
            patch.branchUpdatedAt = {...(existing.branchUpdatedAt || {}),[activeBranch]:nowISO()};
          }
          if (Object.keys(patch).length) {
            // Stamp the actual write, not the timestamp from the original form.
            await db.items.update(form.id,{...patch,updatedAt:nowISO()});
            if (Object.hasOwn(patch,'costPrice')) await logAudit('edit','item',form.id,{
              userId:user.id,userName:user.name,branchId:activeBranch,
              extra:{field:'costPrice',before:existing.costPrice ?? null,after:patch.costPrice,reason:'تعديل سعر الشراء من المخزون'},
            });
            const updated = await db.items.get(form.id);
            await queueSync('items','update',updated);
          }
          const updated = await db.items.get(form.id);
          if (!hasPurchaseCost(updated.costPrice) || Number(updated.costPrice) !== Number(form.costPrice)) throw new Error('تعذّر التحقق من سعر الشراء بعد الحفظ.');
          return updated;
        }
        const id = await db.items.add({...base,stocks:{[activeBranch]:stockVal},createdAt:nowISO()});
        const updated = await db.items.get(id);
        await queueSync('items','add',updated);
        return updated;
      });
      setSaveNotice('تم حفظ سعر الشراء على هذا الجهاز: ' + saved.name + ' — ' + money(saved.costPrice) + '. المزامنة حسب حالة الاتصال.');
      setForm(null);
      setOriginalForm(null);
    } catch (error) {
      setFormError(error?.message || 'تعذّر حفظ الصنف. البيانات التي كتبتها ما زالت موجودة في النموذج.');
    } finally { setSavingItem(false); }
  };

  const missingCostCount = items.filter(it => !hasPurchaseCost(it.costPrice)).length;
  const lowCount = items.filter((it) => st(it) <= (it.minStock || 0)).length;

  // ---- multi-item barcode label sheet ----
  const toggleSel = (id) => setSel((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const allVisibleSelected = list.length > 0 && list.every((it) => sel.includes(it.id));
  const toggleSelAll = () => setSel(allVisibleSelected ? [] : list.map((it) => it.id));
  const printLabels = () => {
    const chosen = (sel.length ? list.filter((it) => sel.includes(it.id)) : list)
      .filter((it) => it.barcode || it.code);
    if (!chosen.length) { alert('لا توجد أصناف لها باركود/كود للطباعة'); return; }
    const esc = (s) => String(s == null ?'' : s).replace(/[&<>]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;' }[c]));
    const cards = chosen.map((it) =>`
      <div class="lbl">
        <div class="nm">${esc(it.name)}</div>
        <div class="pr">${esc(money(it.salePrice))}</div>
        ${barcodeSVG(it.barcode || it.code)}
      </div>`).join('');
    const w = window.open('','_blank');
    if (!w) { alert('اسمح بالنوافذ المنبثقة لطباعة الملصقات'); return; }
    w.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">
      <title>ملصقات باركود (${chosen.length})</title>
      <style>
        *{box-sizing:border-box;font-family:Cairo,Tahoma,Arial,sans-serif}
        body{margin:8px}
        .sheet{display:flex;flex-wrap:wrap;gap:6px}
        .lbl{width:150px;border:1px solid #ddd;border-radius:6px;padding:6px;text-align:center;page-break-inside:avoid}
        .nm{font-weight:700;font-size:12px;line-height:1.2;height:30px;overflow:hidden}
        .pr{font-size:13px;margin:2px 0}
        .lbl svg{max-width:100%;height:46px}
        @media print{body{margin:0}.lbl{border-color:#bbb}}
      </style></head><body>
      <div class="sheet">${cards}</div>
      <script>window.onload=function(){window.print();}</script>
      </body></html>`);
    w.document.close();
  };

  return (
    <>
      <div className="page-head">
        <h1>المخزون <span className="muted" style={{ fontSize: 14 }}>({items.length} صنف — {list.length} ظاهر)</span></h1>
        <div style={{ display:'flex', gap: 8, flexWrap:'wrap' }}>
          <button className="btn ghost" onClick={printLabels} title="طباعة ملصقات باركود للأصناف المحددة (أو الظاهرة كلها)"> <Tags size={15} /> ملصقات{sel.length ?` (${sel.length})` :''} </button>
          {editable && <>
            <NavLink to="/import" className="btn ghost" title="استيراد وتحديث الأصناف من ملف إكسل Excel"> <FileSpreadsheet size={15} /> استيراد إكسل </NavLink>
            {branches.length > 1 && (
              <NavLink to="/transfer" className="btn ghost" title="تحويل كميات بين الفروع"> <ArrowLeftRight size={15} /> تحويل فروع </NavLink>
            )}
            {can(user.role, 'invops') && (
              <NavLink to="/inventory-ops" className="btn ghost" title="جرد وتسوية المخزون"> <ClipboardCheck size={15} /> جرد وتسوية </NavLink>
            )}
            <button className="btn ghost" onClick={() => setShowPricer(true)}> <Percent size={15} /> تعديل الأسعار % </button>
            <button className="btn ghost" onClick={reprice}> <RefreshCw size={15} /> إعادة التسعير بالدولار </button>
            <button className="btn" onClick={() => openItem(null)}> <Plus size={16} /> صنف جديد </button>
          </>}
        </div>
      </div>

      {saveNotice && <p role="status" className="card" style={{color:'var(--green)'}}>{saveNotice}</p>}
      {showCost && missingCostCount > 0 && <div className="card" role="alert" style={{color:'var(--amber)'}}>
        {missingCostCount} صنف بدون سعر شراء صحيح. الربح وقيمة المخزون قد لا تكون مكتملة حتى مراجعة الفواتير الأصلية.
        {' '}<button className="btn ghost sm" onClick={() => setFilter('missingCost')}>عرض الأصناف الناقصة</button>
      </div>}
      <div className="list-tools">
        <input className="input" placeholder="بحث بالاسم / الكود / الباركود / الماركة..." value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" style={{ maxWidth: 160 }} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">كل الأصناف</option>
          <option value="low">نواقص ({lowCount})</option>
          {showCost && <option value="missingCost">بدون سعر شراء ({missingCostCount})</option>}
        </select>
        <select className="input" style={{ maxWidth: 140 }} value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
          <option value="">كل الماركات</option>
          {brands.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select className="input" style={{ maxWidth: 140 }} value={catFilter} onChange={(e) => setCatFilter(e.target.value)}>
          <option value="">كل الأنواع</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input className="input" style={{ maxWidth: 90 }} type="number" min="0" placeholder="سعر من" value={priceFrom} onChange={(e) => setPriceFrom(e.target.value)} />
        <input className="input" style={{ maxWidth: 90 }} type="number" min="0" placeholder="سعر لـ" value={priceTo} onChange={(e) => setPriceTo(e.target.value)} />
      </div>

      {list.length === 0 ? (
        <div className="card empty">
          <div className="big-ico" style={{ display:'flex', justifyContent:'center' }}>
            <Boxes size={40} color="var(--ink-soft)" strokeWidth={1.5} />
          </div>
          <p>لا توجد أصناف{editable ?' — أضف أول صنف' :''}</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 28 }}><input type="checkbox" checked={allVisibleSelected} onChange={toggleSelAll} title="تحديد الكل" /></th>
                <th className="clickable" onClick={() => toggleSort('code')}>الكود{sortIcon('code')}</th>
                <th className="clickable" onClick={() => toggleSort('name')}>الصنف{sortIcon('name')}</th>
                <th className="clickable" onClick={() => toggleSort('brand')}>الماركة{sortIcon('brand')}</th>
                <th>النوع</th>
                {showCost && <th className="clickable" onClick={() => toggleSort('costPrice')}>شراء{sortIcon('costPrice')}</th>}
                <th className="clickable" onClick={() => toggleSort('salePrice')}>بيع{sortIcon('salePrice')}</th>
                <th>جملة</th>
                {showCost && profitUnlocked && <th>ربح %</th>}
                <th className="clickable" onClick={() => toggleSort('stock')}>رصيد {branchName}{sortIcon('stock')}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.map((it) => {
                const low = st(it) <= (it.minStock || 0);
                return (
                  <tr key={it.id}>
                    <td><input type="checkbox" checked={sel.includes(it.id)} onChange={() => toggleSel(it.id)} /></td>
                    <td className="num muted">{it.code}</td>
                    <td><b>{it.name}</b></td>
                    <td>{it.brand ||'—'}</td>
                    <td>{it.category ||'—'}</td>
                    {showCost && <td className="num">{hasPurchaseCost(it.costPrice) ? fmt(it.costPrice) : <span className="badge red">غير محدد</span>}</td>}
                    <td className="num">{fmt(it.salePrice)}</td>
                    <td className="num muted">{it.wholesalePrice ? fmt(it.wholesalePrice) :'—'}{it.wholesaleMinQty ? <small> ({it.wholesaleMinQty}+)</small> :''}</td>
                    {showCost && profitUnlocked && (
                      <td className="num" style={{ color: marginPct(it.costPrice, it.salePrice) < 15 ?'var(--red)' :'var(--green)' }}>
                        {it.costPrice > 0 ? marginPct(it.costPrice, it.salePrice) +'%' :'—'}
                      </td>
                    )}
                    <td>
                      <span className={`badge ${low ?'red' :'green'}`}>{fmt(st(it))}</span>
                    </td>
                    <td style={{ display:'flex', gap: 6 }}>
                      <button className="btn ghost sm" title="باركود" onClick={() => setLabelFor(it)}></button>
                      <button className="btn ghost sm" onClick={() => setMovesFor(it)}>حركة</button>
                      {editable && <button className="btn ghost sm" onClick={() => openItem(it)}>تعديل</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal title={form.id ?`تعديل: ${form.name}` :'صنف جديد'} onClose={() => { if (!savingItem) setForm(null); }}>
          <div className="row">
            <div className="field"><label>كود الصنف</label>
              <input className="input" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
            <div className="field"><label>الباركود</label>
              <div style={{ display:'flex', gap: 6 }}>
                <input className="input" style={{ flex: 1 }} value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} placeholder="امسح أو ولّد باركود" />
                <button className="btn ghost sm" type="button" title="توليد باركود جديد" onClick={() => setForm({ ...form, barcode: genBarcode() })}> توليد</button>
              </div>
            </div>
          </div>
          <div className="field"><label>اسم الصنف *</label>
            <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="row">
            <div className="field"><label>الماركة</label>
              <input className="input" value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} /></div>
            <div className="field"><label>النوع</label>
              <input className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="شاشات / بطاريات..." /></div>
          </div>
          <div className="row">
            <div className="field"><label>التكلفة بالدولار $ (اختياري)</label>
              <input className="input" type="number" min="0" step="0.01" value={form.costUSD ||''} onChange={(e) => onUsdChange(e.target.value)}
                placeholder={Number(usdRate) > 0 ?`سعر الصرف: ${usdRate}` :'حددي سعر الصرف في الإعدادات'} /></div>
            <div className="field"><label htmlFor="item-purchase-cost">سعر الشراء (مطلوب)</label>
              <input id="item-purchase-cost" className="input" type="number" min="0" step="any" value={form.costPrice ?? ''} onChange={(e) => setForm({ ...form, costPrice: e.target.value })} /></div>
            <div className="field"><label>سعر البيع</label>
              <input className="input" type="number" min="0" value={form.salePrice} onChange={(e) => setForm({ ...form, salePrice: e.target.value })} /></div>
          </div>
          <div className="row">
            <div className="field"><label> سعر الجملة</label>
              <input className="input" type="number" min="0" value={form.wholesalePrice ||''} onChange={(e) => setForm({ ...form, wholesalePrice: e.target.value })}
                placeholder="سعر مختلف للجملة" /></div>
            <div className="field"><label>الحد الأدنى لكمية الجملة</label>
              <input className="input" type="number" min="0" value={form.wholesaleMinQty ||''} onChange={(e) => setForm({ ...form, wholesaleMinQty: e.target.value })}
                placeholder="مثال: 10" /></div>
          </div>
          <div className="row">
            <div className="field"><label>الرصيد في {branchName}</label>
              <input className="input" type="number" min="0" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} /></div>
            <div className="field"><label>الحد الأدنى للتنبيه</label>
              <input className="input" type="number" min="0" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: e.target.value })} /></div>
          </div>

          <div className="row">
            <div className="field"><label> تاريخ الصلاحية (اختياري)</label>
              <input className="input" type="date" value={form.expiry ||''} onChange={(e) => setForm({ ...form, expiry: e.target.value })} /></div>
            <div className="field"><label> رقم التشغيلة / اللوط (اختياري)</label>
              <input className="input" value={form.batch ||''} onChange={(e) => setForm({ ...form, batch: e.target.value })} placeholder="Batch/Lot" /></div>
          </div>
          <div className="row">
            <div className="field"><label>وحدة القياس الأساسية</label>
              <input className="input" value={form.baseUnit ||''} onChange={(e) => setForm({ ...form, baseUnit: e.target.value })} placeholder="قطعة / كيلو / متر" /></div>
            <div className="field"><label>الضريبة</label>
              <label style={{ display:'flex', alignItems:'center', gap: 8, cursor:'pointer', padding:'8px 0' }}>
                <input type="checkbox" checked={form.taxable !== false} onChange={(e) => setForm({ ...form, taxable: e.target.checked })} style={{ width: 18, height: 18 }} />
                خاضع للضريبة
              </label>
            </div>
            <div className="field"><label> الموقع الإلكتروني</label>
              <label style={{ display:'flex', alignItems:'center', gap: 8, cursor:'pointer', padding:'8px 0' }}>
                <input type="checkbox" checked={form.showOnline === true} onChange={(e) => setForm({ ...form, showOnline: e.target.checked })} style={{ width: 18, height: 18 }} />
                يظهر في موقع العملاء (بسعر البيع فقط)
              </label>
            </div>
          </div>
          {etaOn && (
            <div className="row">
              <div className="field"><label>نوع الكود الضريبي (ETA)</label>
                <select className="input" value={form.etaItemType || 'EGS'} onChange={(e) => setForm({ ...form, etaItemType: e.target.value })}>
                  {ETA_ITEM_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
                </select></div>
              <div className="field"><label>الكود الضريبي{form.etaItemType === 'GS1' ? ' (فارغ = الباركود)' : ''}</label>
                <input className="input" dir="ltr" value={form.etaItemCode || ''} onChange={(e) => setForm({ ...form, etaItemCode: e.target.value })}
                  placeholder={form.etaItemType === 'GS1' ? form.barcode || 'باركود GS1' : 'كود EGS'} /></div>
              <div className="field"><label>وحدة القياس (ETA)</label>
                <select className="input" value={form.etaUnit || 'EA'} onChange={(e) => setForm({ ...form, etaUnit: e.target.value })}>
                  {ETA_UNITS.map((u) => <option key={u.code} value={u.code}>{u.label}</option>)}
                </select></div>
            </div>
          )}
          <div className="field">
            <label> وحدات أكبر (اختياري) — مثال: كرتونة تحتوي 24 قطعة</label>
            {(form.units || []).map((u, i) => (
              <div key={i} style={{ display:'flex', gap: 6, marginBottom: 6 }}>
                <input className="input" style={{ flex: 1 }} placeholder="اسم الوحدة (كرتونة)" value={u.name}
                  onChange={(e) => { const units = [...form.units]; units[i] = { ...units[i], name: e.target.value }; setForm({ ...form, units }); }} />
                <input className="input" style={{ width: 130 }} type="number" min="2" placeholder="تحتوي كام؟" value={u.factor}
                  onChange={(e) => { const units = [...form.units]; units[i] = { ...units[i], factor: e.target.value }; setForm({ ...form, units }); }} />
                <button className="btn ghost sm" type="button" onClick={() => setForm({ ...form, units: form.units.filter((_, x) => x !== i) })}></button>
              </div>
            ))}
            <button className="btn ghost sm" type="button" onClick={() => setForm({ ...form, units: [...(form.units || []), { name:'', factor:'' }] })}>＋ إضافة وحدة</button>
          </div>

          {customFields.length > 0 && (
            <CustomFieldInputs
              fields={customFields}
              values={form.custom}
              onChange={(fid, v) => setForm({ ...form, custom: { ...(form.custom || {}), [fid]: v } })}
            />
          )}
          {form.id && originalForm && Number(form.costPrice) !== Number(originalForm.costPrice) && <p className="meta muted">اكتب التكلفة الفعلية من فاتورة الشراء. هذا يعدّل تكلفة الصنف الحالية فقط، ولا يعيد حساب الفواتير التاريخية أو قيود الأستاذ.</p>}
          {formError && <p role="alert" style={{color:'var(--red)'}}>{formError}</p>}
          <button className="btn block" onClick={saveItem} disabled={!form.name.trim() || savingItem}>{savingItem ? 'جاري الحفظ...' : 'حفظ'}</button>
        </Modal>
      )}

      {movesFor && <MovesModal item={movesFor} branchId={activeBranch} branchName={branchName} onClose={() => setMovesFor(null)} />}
      {labelFor && <BarcodeModal item={labelFor} onClose={() => setLabelFor(null)} />}
      {showPricer && <PriceModal list={list} onClose={() => setShowPricer(false)} />}
    </>
  );
}

function MovesModal({ item, branchId, branchName, onClose }) {
  const moves = useLiveQuery(
    () => db.stockMoves.where('itemId').equals(item.id).sortBy('createdAt')
      .then((a) => a.reverse().filter((m) => (m.branchId || 1) === branchId)),
    [item.id, branchId], []
  );
  let bal = stockOf(item, branchId);
  const rows = moves.map((m) => {
    const row = { ...m, balance: bal };
    bal += m.direction ==='in' ? -m.qty : m.qty;
    return row;
  });
  return (
    <Modal title={`حركة الصنف: ${item.name}`} onClose={onClose}>
      <p className="muted">رصيد {branchName}: <b>{fmt(stockOf(item, branchId))}</b> · التكلفة: {money(item.costPrice)}</p>
      {rows.length === 0 ? (
        <div className="empty">لا توجد حركة بعد</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>الحركة</th><th>الكمية</th><th>الرصيد</th><th>المرجع</th><th>التاريخ</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td>{m.direction ==='in' ? <span className="badge green">دخل</span> : <span className="badge red">خرج</span>}</td>
                  <td className="num">{fmt(m.qty)}</td>
                  <td className="num">{fmt(m.balance)}</td>
                  <td className="muted">{m.refNumber}{m.refType ==='cancel' ?' (إلغاء)' :''}</td>
                  <td className="muted">{fmtDate(m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

function BarcodeModal({ item, onClose }) {
  const value = item.barcode || item.code;
  const print = () => {
    if (!value) return;
    const svg = barcodeSVG(value);
    const w = window.open('','_blank','width=420,height=340');
    if (!w) { alert('اسمح بالنوافذ المنبثقة لطباعة الملصق'); return; }
    w.document.write('<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>باركود</title></head>' +'<body style="text-align:center;font-family:sans-serif;margin:14px">' +'<div style="font-weight:bold;font-size:15px">' + item.name +'</div>' +'<div style="font-size:14px;margin:2px 0">' + money(item.salePrice) +'</div>' +
      svg +'<scr' +'ipt>window.onload=function(){window.print();}</scr' +'ipt>' +'</body></html>'
    );
    w.document.close();
  };
  return (
    <Modal title={`باركود: ${item.name}`} onClose={onClose}>
      {value ? (
        <div style={{ textAlign:'center' }}>
          <Barcode value={value} height={70} />
          <div className="muted" style={{ marginTop: 4 }}>سعر البيع: {money(item.salePrice)}</div>
          <button className="btn block" style={{ marginTop: 12 }} onClick={print}> طباعة الملصق</button>
        </div>
      ) : (
        <div className="empty">لا يوجد باركود لهذا الصنف — افتح"تعديل" واضغط" توليد".</div>
      )}
    </Modal>
  );
}

function PriceModal({ list, onClose }) {
  const [dir, setDir] = useState('up');
  const [pct, setPct] = useState('');
  const [target, setTarget] = useState('sale');
  const [done, setDone] = useState(0);

  const apply = async () => {
    const p = Number(pct);
    if (!p || p <= 0) return;
    if (!confirm(`تأكيد: ${dir ==='up' ?'زيادة' :'خفض'} الأسعار بنسبة ${p}% على ${list.length} صنف؟`)) return;
    const factor = dir ==='up' ? 1 + p / 100 : 1 - p / 100;
    let n = 0;
    for (const it of list) {
      const patch = {};
      if ((target ==='sale' || target ==='both') && (it.salePrice || 0) > 0) patch.salePrice = Math.max(0, Math.round(it.salePrice * factor));
      if ((target ==='wholesale' || target ==='both') && (it.wholesalePrice || 0) > 0) patch.wholesalePrice = Math.max(0, Math.round(it.wholesalePrice * factor));
      if (Object.keys(patch).length) { await db.items.update(it.id, patch); await queueSync('items','update', { id: it.id, ...patch }); n++; }
    }
    setDone(n);
  };

  return (
    <Modal title="تعديل الأسعار بنسبة" onClose={onClose}>
      {done > 0 ? (
        <div className="empty"> تم تعديل أسعار {done} صنف.<div style={{ marginTop: 12 }}><button className="btn" onClick={onClose}>تمام</button></div></div>
      ) : (
        <>
          <p className="muted">هيتم التعديل على <b>{list.length}</b> صنف (حسب الفلتر الحالي في الصفحة). فلتر بالماركة أو النوع أولاً لو عايز تخصّص.</p>
          <div className="row">
            <div className="field"><label>النوع</label>
              <select className="input" value={dir} onChange={(e) => setDir(e.target.value)}>
                <option value="up"> زيادة</option>
                <option value="down"> خفض</option>
              </select></div>
            <div className="field"><label>النسبة %</label>
              <input className="input" type="number" min="0" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="مثال: 10" /></div>
          </div>
          <div className="field"><label>يطبّق على</label>
            <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="sale">سعر البيع</option>
              <option value="wholesale">سعر الجملة</option>
              <option value="both">البيع والجملة معاً</option>
            </select></div>
          <button className="btn block" onClick={apply} disabled={!Number(pct)}>تطبيق التعديل على {list.length} صنف</button>
        </>
      )}
    </Modal>
  );
}
