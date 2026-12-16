import { useMemo, useRef, useState, useEffect } from'react';
import { useNavigate, useSearchParams } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, editSavedInvoice, invoiceRevision, saveInvoice, saveQuote, saveReturn, savePurchaseOrder, nowISO, stockOf, getSetting, validateCoupon, redeemCoupon } from'../db';
import { money, fmt, normAr, canUser } from'../utils';
import { useAuth } from'../auth';
import { Modal, Toast } from'./UI';
import MicButton from'./MicButton';
import BarcodeScanner from'./BarcodeScanner';
import { Camera, ShoppingCart, Save, AlertTriangle, Lock } from'lucide-react';

const TITLES = {
  sale:'فاتورة بيع جديدة',
  purchase:'فاتورة شراء جديدة',
  quote:'عرض سعر جديد',
  po:'طلب شراء جديد',
  sale_return:'مرتجع بيع',
  purchase_return:'مرتجع شراء',
};

export default function InvoiceEditor({ type, editing = null }) {
  const isSale = type ==='sale' || type ==='quote' || type ==='sale_return';
  const stickySearch = type === 'sale' || type === 'purchase';
  const isQuote = type ==='quote';
  const isPO = type ==='po';
  const isReturn = type ==='sale_return' || type ==='purchase_return';
  const nav = useNavigate();
  const [params] = useSearchParams();
  const needsSupplier = !editing && (type === 'purchase' || type === 'po');
  const { user, activeBranch } = useAuth();
  const invoiceBranch = editing?.branchId || activeBranch;
  const searchRef = useRef(null);

  const items = useLiveQuery(() => db.items.toArray(), [], []);
  const parties = useLiveQuery(
    () => (isSale ? db.customers.toArray() : db.suppliers.toArray()),
    [isSale], []
  );
  const taxEnabled = useLiveQuery(() => getSetting('taxEnabled', false), [], false);
  const taxRateSetting = useLiveQuery(() => getSetting('taxRate', 0), [], 0);
  const currentTaxName = useLiveQuery(() => getSetting('taxName','ضريبة القيمة المضافة'), [],'ضريبة القيمة المضافة');
  const taxName = editing ? editing.taxName : currentTaxName;
  const discountApprovalPct = useLiveQuery(() => getSetting('discountApprovalPct', 0), [], 0);
  const creditDays = useLiveQuery(() => getSetting('creditDays', 30), [], 30);
  const pointEGP = useLiveQuery(() => getSetting('pointEGP', 1), [], 1);
  const preventOversell = useLiveQuery(() => getSetting('preventOversell', true), [], true);
  const canDeleteLine = canUser(user,'deleteLine');
  const canSellBelowCost = canUser(user,'sellBelowCost');

  const [q, setQ] = useState('');
  const [lines, setLines] = useState(() => (editing?.lines || []).map((l, i) => ({ ...l, uid: 'existing-' + i })));
  const [editBaseRevision] = useState(() => editing && invoiceRevision(editing));
  const [reason, setReason] = useState('');
  const [editError, setEditError] = useState('');
  const [partyId, setPartyId] = useState(() => editing?.partyId ? String(editing.partyId) : needsSupplier ? (params.get('supplier') || '') : '');
  const [partyQ, setPartyQ] = useState('');
  const [partyOpen, setPartyOpen] = useState(false);
  const [saleChannel, setSaleChannel] = useState('');
  const [discount, setDiscount] = useState(() => editing?.discount == null ? '' : String(editing.discount));
  const [paid, setPaid] = useState(() => editing?.paid == null ? '' : String(editing.paid));
  const [paidTouched, setPaidTouched] = useState(!!editing);
  const [dueDate, setDueDate] = useState(() => editing?.dueDate == null ? '' : String(editing.dueDate));
  const [dueTouched, setDueTouched] = useState(!!editing?.dueDate);
  const [showNewParty, setShowNewParty] = useState(false);
  const [newParty, setNewParty] = useState({ name:'', phone:'', address:'' });
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [couponCode, setCouponCode] = useState('');
  const [coupon, setCoupon] = useState(null);
  const [couponMsg, setCouponMsg] = useState('');
  const [pointsRedeem, setPointsRedeem] = useState('');

  // price list bound to the selected customer (sales only)
  const priceList = useLiveQuery(async () => {
    const p = parties.find((x) => x.id === Number(partyId));
    if (isSale && p && p.priceListId) return db.priceLists.get(p.priceListId);
    return null;
  }, [partyId, parties, isSale], null);

  const results = useMemo(() => {
    const t = normAr(q);
    if (!t) return [];
    const raw = q.trim();
    return items
      .filter((it) =>
        normAr(it.name).includes(t) ||
        normAr(it.code).includes(t) ||
        (it.brand && normAr(it.brand).includes(t)) ||
        (it.barcode ||'') === raw
      )
      .slice(0, 12);
  }, [q, items]);

  const selectedParty = parties.find((p) => p.id === Number(partyId));
  const partyResults = useMemo(() => {
    const t = normAr(partyQ);
    const list = t
      ? parties.filter((p) => normAr(p.name).includes(t) || (p.phone ||'').includes(partyQ.trim()))
      : parties;
    return list.slice(0, 8);
  }, [partyQ, parties]);

  // في الشراء يُسمح بتكرار نفس الصنف بأسعار مختلفة (يُحتسب متوسطها عند الحفظ)
  const allowDupLines = type ==='purchase' || type ==='po';
  const newUid = () => (globalThis.crypto?.randomUUID?.() || `L${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

  const addItem = (it) => {
    setLines((ls) => {
      if (!allowDupLines) {
        const ex = ls.find((l) => l.itemId === it.id);
        if (ex) return ls.map((l) => (l.itemId === it.id ? { ...l, qty: l.qty + 1 } : l));
      }
      return [
        ...ls,
        {
          uid: newUid(),
          itemId: it.id,
          name: it.name,
          code: it.code,
          qty: 1,
          price: isSale
            ? (priceList && priceList.prices && priceList.prices[it.id] != null ? Number(priceList.prices[it.id]) : (it.salePrice || 0))
            : it.costPrice || 0,
          cost: it.costPrice || 0,
          stock: stockOf(it, invoiceBranch),
          wholesalePrice: it.wholesalePrice || 0,
          wholesaleMinQty: it.wholesaleMinQty || 0,
          unit: it.baseUnit ||'قطعة',
          factor: 1,
          baseUnit: it.baseUnit ||'قطعة',
          salePrice: it.salePrice || 0,
          costPrice: it.costPrice || 0,
          units: it.units || [],
          taxable: it.taxable !== false,
        },
      ];
    });
    setQ('');
    searchRef.current?.focus({ preventScroll: true });
  };

  const onSearchEnter = () => {
    const exact = items.find((it) => it.barcode === q.trim() || it.code === q.trim());
    if (exact) return addItem(exact);
    if (results.length === 1) addItem(results[0]);
  };

  const setLine = (uid, patch) =>
    setLines((ls) => ls.map((l) => {
      if (l.uid !== uid) return l;
      const updated = { ...l, ...patch };
      // auto-switch to wholesale price when qty reaches threshold
      if (!editing && isSale && updated.wholesaleMinQty > 0 && updated.wholesalePrice > 0 && updated.qty >= updated.wholesaleMinQty) {
        updated.price = updated.wholesalePrice;
      }
      return updated;
    }));
  const removeLine = (uid) => setLines((ls) => ls.filter((l) => l.uid !== uid));

  const changeUnit = (uid, unitName) => setLines((ls) => ls.map((l) => {
    if (l.uid !== uid) return l;
    const item = editing && items.find(it => it.id === l.itemId);
    const all = [{ name: l.baseUnit || item?.baseUnit ||'قطعة', factor: 1 }, ...(l.units || item?.units || [])];
    const u = all.find((x) => x.name === unitName) || all[0];
    const factor = Number(u.factor) || 1;
    const priorFactor = l.factor || 1;
    return { ...l, unit: u.name, factor, price: editing ? l.price / priorFactor * factor : (isSale ? l.salePrice : l.costPrice) * factor,
      cost: editing ? (l.cost || 0) / priorFactor * factor : (l.costPrice || 0) * factor };
  }));

  const roundMoney = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const rawSubtotal = lines.reduce((s, l) => s + l.qty * l.price, 0);
  const subtotal = editing ? roundMoney(rawSubtotal) : rawSubtotal;
  const manualDisc = editing ? roundMoney(Number(discount) || 0) : Number(discount) || 0;
  // loyalty redemption (sales only): N points × pointEGP, capped by balance & amount
  const egpPerPoint = Number(pointEGP) || 0;
  const partyPoints = (isSale && selectedParty && selectedParty.points) || 0;
  const maxRedeemPts = egpPerPoint > 0
    ? Math.max(0, Math.min(partyPoints, Math.floor(Math.max(0, subtotal - manualDisc) / egpPerPoint)))
    : 0;
  const redeemPts = Math.max(0, Math.min(Math.floor(Number(pointsRedeem) || 0), maxRedeemPts));
  const pointDisc = redeemPts * egpPerPoint;
  const disc = manualDisc + pointDisc; // effective discount used everywhere below
  const taxRate = editing ? Number(editing.taxRate) || 0 : (taxEnabled && !isQuote && !isPO) ? Number(taxRateSetting) || 0 : 0;
  // tax on taxable lines only, after allocating the invoice discount proportionally
  const discFactor = subtotal > 0 ? (subtotal - disc) / subtotal : 1;
  const taxableBase = lines.reduce((s, l) => s + (l.taxable !== false ? l.qty * l.price : 0), 0) * discFactor;
  const tax = taxRate > 0 ? (editing ? roundMoney(taxableBase * taxRate / 100) : Math.round(taxableBase * taxRate) / 100) : 0;
  const total = Math.max(0, editing ? roundMoney(subtotal - disc + tax) : subtotal - disc + tax);
  const paidNum = paidTouched ? Number(paid) || 0 : total;
  const remaining = Math.max(0, total - paidNum);
  // due date for credit sales: user override, else today + creditDays
  const defaultDue = new Date(Date.now() + (Number(creditDays) || 0) * 86400000).toISOString().slice(0, 10);
  const effDueDate = dueTouched && dueDate ? dueDate : defaultDue;
  const profit = isSale ? lines.reduce((s, l) => s + l.qty * (l.price - l.cost), 0) - disc : 0;
  const discountPct = subtotal > 0 ? (manualDisc / subtotal) * 100 : 0;
  const needsApproval = isSale && Number(discountApprovalPct) > 0 && discountPct > Number(discountApprovalPct) && user.role !=='admin';

  const save = async () => {
    if (lines.length === 0 || saving) return;
    if (editing) {
      setSaving(true);
      setEditError('');
      try {
        const { id } = await editSavedInvoice(editing.id, {
          lines, paid: paidTouched ? Number(paid) : total, discount: Number(discount),
          dueDate: dueDate || null, reason,
        }, user, editBaseRevision);
        nav('/invoices/' + id + '?edited=1', { replace: true });
      } catch (err) {
        setEditError(err?.message || 'تعذّر حفظ تعديل الفاتورة.');
      } finally {
        setSaving(false);
      }
      return;
    }
    if (needsApproval) {
      setToast(`الخصم يتجاوز ${discountApprovalPct}% — يتطلب موافقة المدير`);
      setTimeout(() => setToast(''), 3000);
      return;
    }
    // (A) لا يُباع الصنف إلا بالرصيد المتاح (منع البيع بالسالب)
    if (type ==='sale' && preventOversell) {
      const short = lines.filter((l) => l.itemId != null && (Number(l.qty) || 0) * (l.factor || 1) > (Number(l.stock) || 0));
      if (short.length) {
        setToast(`الرصيد لا يكفي: ${short.map((l) => l.name).join('، ')} — لا يمكن البيع بأكثر من المتاح`);
        setTimeout(() => setToast(''), 3500);
        return;
      }
    }
    // (B) لا يُباع بأقل من التكلفة إلا لمن يملك الصلاحية (المدير افتراضياً)
    if (type ==='sale' && !canSellBelowCost) {
      const below = lines.filter((l) => l.itemId != null && Number(l.price) < Number(l.cost || 0));
      if (below.length) {
        setToast(`سعر أقل من التكلفة: ${below.map((l) => l.name).join('، ')} — صلاحية المدير فقط`);
        setTimeout(() => setToast(''), 3500);
        return;
      }
    }
    if (needsSupplier && !selectedParty) {
      setToast('اختار موردًا قبل الحفظ، حتى لو الدفع نقدي.');
      setTimeout(() => setToast(''), 3000);
      return;
    }
    if (!isQuote && !isPO && remaining > 0 && !selectedParty) {
      setToast(isSale ?'البيع الآجل يحتاج اختيار عميل' :'الشراء الآجل يحتاج اختيار مورد');
      setTimeout(() => setToast(''), 2500);
      return;
    }
    setSaving(true);
    const party = parties.find((p) => p.id === Number(partyId));
    const payload = {
      type,
      branchId: activeBranch,
      partyId: party ? party.id : null,
      partyName: party ? party.name : null,
      lines: lines.map(({ uid, stock, wholesalePrice, wholesaleMinQty, baseUnit, salePrice, costPrice, units, ...l }) => ({ ...l, qty: Number(l.qty) || 0, price: Number(l.price) || 0, factor: Number(l.factor) || 1 })),
      subtotal,
      discount: disc,
      pointsRedeemed: isSale ? redeemPts : 0,
      pointsValue: isSale ? pointDisc : 0,
      couponCode: coupon ? coupon.code : null,
      ...((type === 'sale' || type === 'sale_return') && saleChannel ? { saleChannel } : {}),
      priceListId: party ? (party.priceListId || null) : null,
      tax,
      taxRate,
      taxName,
      total,
      paid: paidNum,
      remaining,
      dueDate: isSale && !isQuote && !isPO && remaining > 0 ? effDueDate : null,
      profit,
      userId: user.id,
      userName: user.name,
    };
    try {
      const res = isQuote ? await saveQuote(payload) : isPO ? await savePurchaseOrder(payload) : isReturn ? await saveReturn(payload) : await saveInvoice(payload);
      if (coupon) await redeemCoupon(coupon.id).catch(() => {});
      const wantSend = (type === 'sale' || type === 'quote') && party && (party.phone || '').trim();
      nav('/invoices/' + res.id + '?new=1' + (wantSend ? '&send=1' : ''));
    } catch (err) {
      setToast(err?.message || 'تعذّر حفظ الفاتورة.');
      setTimeout(() => setToast(''), 3500);
    } finally {
      setSaving(false);
    }
  };

  const saveNewParty = async () => {
    if (!newParty.name.trim()) return;
    const table = isSale ? db.customers : db.suppliers;
    const id = await table.add({ ...newParty, balance: 0, points: 0, totalSpent: 0, createdAt: nowISO() });
    setPartyId(String(id));
    setShowNewParty(false);
    setNewParty({ name:'', phone:'', address:'' });
  };

  // reset loyalty redemption when the selected customer changes
  useEffect(() => { setPointsRedeem(''); }, [partyId]);

  // re-price sale lines when the customer's price list changes
  useEffect(() => {
    if (!isSale || editing) return;
    setLines((ls) => ls.map((l) => {
      const lp = priceList && priceList.prices && priceList.prices[l.itemId];
      return { ...l, price: lp != null ? Number(lp) : (l.salePrice || l.price) };
    }));
  }, [priceList]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyCoupon = async () => {
    const res = await validateCoupon(couponCode, subtotal);
    if (res.ok) {
      setCoupon(res.coupon);
      setDiscount(String(res.discount));
      setCouponMsg(`خصم ${res.coupon.type ==='percent' ? res.coupon.value +'%' : res.discount} مطبّق`);
    } else {
      setCoupon(null);
      setCouponMsg(res.reason);
    }
  };

  const onBarcodeDetected = (code) => {
    setScanning(false);
    const it = items.find((i) => i.barcode === code || i.code === code);
    if (it) {
      addItem(it);
      setToast(`تم إضافة: ${it.name}`);
    } else {
      setToast(`لم يتم العثور على صنف بالكود: ${code}`);
    }
    setTimeout(() => setToast(''), 2500);
  };

  const lineUnits = l => {
    const item = editing && l.itemId != null ? items.find(it => it.id === l.itemId) : null;
    const base = l.baseUnit || item?.baseUnit || 'قطعة';
    const extra = l.units || item?.units || [];
    const list = [{ name: base, factor: 1 }, ...extra];
    if (editing && l.unit && !list.some(u => u.name === l.unit)) list.push({ name: l.unit, factor: l.factor || 1 });
    return list;
  };

  const searchToolbar = (
    <div className="search-results" role="search" aria-label="بحث أصناف الفاتورة">
      <div className="invoice-search-controls">
        <input
          ref={searchRef}
          className="input lg"
          aria-label="ابحث عن صنف بالاسم أو الكود"
          placeholder="ابحث بالاسم أو الكود أو امسح الباركود..."
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key ==='Enter' && onSearchEnter()}
          autoFocus
          style={{ flex: 1, minWidth: 0 }}
        />
        {navigator.mediaDevices && (
          <button className="btn" onClick={() => setScanning(true)} title="مسح باركود بالكاميرا">
            <Camera size={18} />
          </button>
        )}
        <MicButton size={44} title="ابحث عن منتج بصوتك" onResult={(t) => { setQ(t); searchRef.current?.focus({ preventScroll: true }); }} />
      </div>
      {results.length > 0 && (
        <div className="search-drop">
          {results.map((it) => (
            <button key={it.id} type="button" className="search-item invoice-search-option" onClick={() => addItem(it)}>
              <span>
                <b>{it.name}</b>
                <span className="meta">{it.code} · {it.brand ||'—'}</span>
              </span>
              <span style={{ textAlign:'left' }}>
                <b className="num">{money(isSale ? it.salePrice : it.costPrice)}</b>
                <span className="meta">رصيد: {fmt(stockOf(it, invoiceBranch))}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>{editing ? 'تعديل فاتورة ' + editing.number : TITLES[type] || 'فاتورة'}</h1>
        {editing && <button type="button" className="btn ghost" onClick={() => nav('/invoices/' + editing.id)}>رجوع للفاتورة</button>}
      </div>

      <div className={'pos-grid' + (stickySearch ? ' invoice-pos-grid' : '')}>
        {stickySearch && <div className="card invoice-search-sticky">{searchToolbar}</div>}
        <div className="card invoice-lines">
          {!stickySearch && searchToolbar}

          <div style={{ marginTop: 14 }}>
            {lines.length === 0 ? (
              <div className="empty">
                <div className="big-ico" style={{ display:'flex', justifyContent:'center' }}>
                  <ShoppingCart size={42} strokeWidth={1.5} color="var(--ink-soft)" />
                </div>
                <p>ابحث عن صنف لإضافته للفاتورة</p>
              </div>
            ) : (
              <>
                <div className="cart-line" style={{ borderBottom:'2px solid var(--line)' }}>
                  <b className="muted">الصنف</b>
                  <b className="muted" style={{ textAlign:'center' }}>الكمية</b>
                  <b className="muted" style={{ textAlign:'center' }}>السعر</b>
                  <b className="muted" style={{ textAlign:'center' }}>الإجمالي</b>
                  <span />
                </div>
                {lines.map((l) => (
                  <div key={l.uid} className="cart-line">
                    <div className="name">
                      {l.name}
                      <small>
                        {l.code}
                        {!editing && isSale && l.qty * (l.factor || 1) > l.stock && (
                          <span style={{ color:'var(--red)', fontWeight: 700 }}> · الرصيد {fmt(l.stock)} فقط!</span>
                        )}
                        {type ==='sale' && !canSellBelowCost && Number(l.price) < Number(l.cost || 0) && (
                          <span style={{ color:'var(--red)', fontWeight: 700 }}> · أقل من التكلفة!</span>
                        )}
                        {isSale && l.wholesaleMinQty > 0 && l.qty < l.wholesaleMinQty && (
                          <span style={{ color:'var(--amber)', fontSize: 11 }}> · جملة({l.wholesaleMinQty}+) {money(l.wholesalePrice)}</span>
                        )}
                      </small>
                      {lineUnits(l).length > 1 && (
                        <select
                          value={l.unit}
                          onChange={(e) => changeUnit(l.uid, e.target.value)}
                          style={{ marginTop: 4, fontSize: 12, padding:'2px 4px', maxWidth: 150 }}
                        >
                          {lineUnits(l).map((u) => (
                            <option key={u.name} value={u.name}>{u.name}{Number(u.factor) > 1 ?` (${u.factor})` :''}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input type="number" min="0" step="any" value={l.qty}
                      onChange={(e) => setLine(l.uid, { qty: Number(e.target.value) })} />
                    <input type="number" min="0" step="any" value={l.price} readOnly={!canUser(user,'changePrice')}
                      onChange={(e) => setLine(l.uid, { price: Number(e.target.value) })} />
                    <div className="num" style={{ textAlign:'center' }}>{fmt(l.qty * l.price)}</div>
                    {canDeleteLine
                      ? <button className="x" onClick={() => removeLine(l.uid)}></button>
                      : <span className="x" title="حذف بند يتطلب صلاحية المدير" style={{ opacity: 0.25, cursor:'not-allowed' }} />}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="card">
          <div className="field">
            <label>{isSale ? 'العميل' : needsSupplier ? 'المورد (مطلوب)' : 'المورد'}</label>
            {editing ? <div className="input">{editing.partyName || 'فاتورة نقدية بدون اسم'}</div> : selectedParty ? (
              <div style={{ display:'flex', gap: 8, alignItems:'center' }}>
                <div className="input" style={{ flex: 1, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                  <b>{selectedParty.name}</b>
                  <span className="muted" style={{ fontSize: 12 }}>{selectedParty.phone ||''}{selectedParty.points ?` · ⭐${selectedParty.points}` :''}</span>
                </div>
                <button className="btn ghost sm" title="تغيير" onClick={() => { setPartyId(''); setPartyQ(''); setPartyOpen(false); }}></button>
              </div>
            ) : (
              <div style={{ position:'relative' }}>
                <div style={{ display:'flex', gap: 8 }}>
                  <input
                    className="input" style={{ flex: 1 }} value={partyQ}
                    aria-label={isSale ? 'ابحث عن عميل' : 'ابحث عن مورد'}
                    placeholder={isSale ?'ابحث عن عميل (أو اتركه نقدي)' :'ابحث عن مورد'}
                    onChange={(e) => { setPartyQ(e.target.value); setPartyOpen(true); }}
                    onFocus={() => setPartyOpen(true)}
                  />
                  <MicButton title={isSale ?'ابحث عن عميل بصوتك' :'ابحث عن مورد بصوتك'} onResult={(t) => { setPartyQ(t); setPartyOpen(true); }} />
                  <button className="btn ghost sm" onClick={() => setShowNewParty(true)}>＋ جديد</button>
                </div>
                {partyOpen && partyResults.length > 0 && (
                  <div className="search-drop">
                    {partyResults.map((p) => (
                      <button type="button" key={p.id} className="search-item invoice-search-option" onClick={() => { setPartyId(String(p.id)); setPartyOpen(false); }}>
                        <b>{p.name}</b>
                        <span className="meta">{p.phone ||'—'}{p.points ?` · رصيد نقاط: ${p.points}` :''}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {!editing && (type === 'sale' || type === 'sale_return') && (
            <label className="field">قناة البيع (اختياري)
              <select className="input" value={saleChannel} onChange={e => setSaleChannel(e.target.value)}>
                <option value="">غير مصنّف</option>
                <option value="wholesale">جملة</option>
                <option value="retail">قطاعي</option>
              </select>
            </label>
          )}
          {needsSupplier && <p className="meta muted">فاتورة واحدة لكل مورد. الصنف يُضاف إلى نفس رصيد المخزون بالفرع.</p>}
          {!editing && type === 'sale' && <p className="meta muted">الكمية المتاحة هي إجمالي رصيد الصنف في هذا الفرع من كل الموردين.</p>}

          {!editing && isSale && partyId && selectedParty && selectedParty.points > 0 && (
            <div className="card" style={{ background:'var(--bg)', marginBottom: 12, padding: 10, fontSize: 13 }}>
              <div>نقاط العميل: <b>{selectedParty.points}</b> · إجمالي مشتريات: {money(selectedParty.totalSpent || 0)}</div>
              {egpPerPoint > 0 && maxRedeemPts > 0 && (
                <div style={{ display:'flex', gap: 6, alignItems:'center', marginTop: 8, flexWrap:'wrap' }}>
                  <span>استخدم نقاط:</span>
                  <input className="input" type="number" min="0" max={maxRedeemPts} style={{ width: 90 }}
                    value={pointsRedeem}
                    onChange={(e) => setPointsRedeem(e.target.value)} placeholder="0" />
                  <button className="btn ghost sm" type="button" onClick={() => setPointsRedeem(String(maxRedeemPts))}>استخدم الكل ({maxRedeemPts})</button>
                  {redeemPts > 0 && <span style={{ color:'var(--green)' }}>= خصم {money(pointDisc)}</span>}
                  <span className="muted" style={{ fontSize: 11 }}>(النقطة = {money(egpPerPoint)})</span>
                </div>
              )}
            </div>
          )}

          {!editing && isSale && !isReturn && (
            <div className="field">
              <label>كوبون خصم</label>
              <div style={{ display:'flex', gap: 6 }}>
                <input className="input" style={{ flex: 1 }} value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value)} placeholder="أدخل كود الكوبون" />
                <button className="btn ghost" type="button" onClick={applyCoupon} disabled={!couponCode.trim()}>تطبيق</button>
              </div>
              {couponMsg && <div style={{ fontSize: 12, color: coupon ?'var(--green)' :'var(--amber)', marginTop: 4 }}>{couponMsg}</div>}
            </div>
          )}

          <div className="row">
            <div className="field">
              <label>الخصم{coupon ?` (كوبون ${coupon.code})` :''}</label>
              <input className="input" type="number" min="0" value={discount}
                onChange={(e) => { setDiscount(e.target.value); setCoupon(null); setCouponMsg(''); }} placeholder="0" />
            </div>
            <div className="field">
              <label>المدفوع</label>
              <input className="input" type="number" min="0"
                value={paidTouched ? paid : total ||''}
                onChange={(e) => { setPaidTouched(true); setPaid(e.target.value); }}
                placeholder={String(total)} />
            </div>
          </div>

          <div className="totals">
            <div className="trow"><span>الإجمالي قبل الخصم</span><span className="num">{money(subtotal)}</span></div>
            {manualDisc > 0 && <div className="trow"><span>الخصم</span><span className="num">- {money(manualDisc)}</span></div>}
            {pointDisc > 0 && <div className="trow"><span>خصم النقاط ({redeemPts} نقطة)</span><span className="num">- {money(pointDisc)}</span></div>}
            {manualDisc === 0 && pointDisc === 0 && <div className="trow"><span>الخصم</span><span className="num">- {money(0)}</span></div>}
            {tax > 0 && (
              <div className="trow"><span>{taxName} ({fmt(taxRate)}%)</span><span className="num">+ {money(tax)}</span></div>
            )}
            {remaining > 0 && (
              <div className="trow" style={{ color:'var(--amber)' }}>
                <span>المتبقي (آجل)</span><span className="num">{money(remaining)}</span>
              </div>
            )}
            {isSale && canUser(user,'viewProfit') && (
              <div className="trow" style={{ color:'var(--green)' }}>
                <span>ربح الفاتورة</span><span className="num">{money(profit)}</span>
              </div>
            )}
            <div className="trow grand"><span>الصافي</span><span className="num">{money(total)}</span></div>
          </div>

          {isSale && !isQuote && !isPO && remaining > 0 && (
            <div className="field" style={{ marginTop: 12 }}>
              <label>تاريخ استحقاق السداد (الآجل)</label>
              <input
                className="input"
                type="date"
                value={editing ? dueDate : effDueDate}
                onChange={(e) => { setDueDate(e.target.value); setDueTouched(true); }}
              />
              <span className="meta muted">{editing ? 'تقدر تسيب تاريخ الاستحقاق الأصلي كما هو.' : 'افتراضي بعد ' + fmt(creditDays) + ' يوم من اليوم.'}</span>
            </div>
          )}

          {!editing && isSale && !isQuote && selectedParty && (selectedParty.creditLimit || 0) > 0 &&
            ((selectedParty.balance || 0) + remaining) > selectedParty.creditLimit && (
            <div className="card" style={{ borderColor:'var(--amber)', color:'var(--amber)', fontWeight: 700, marginTop: 12, padding: 10, fontSize: 13, display:'flex', alignItems:'center', gap: 6 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              <div>
                تنبيه: هذه الفاتورة تتجاوز الحد الائتماني للعميل ({money(selectedParty.creditLimit)}).
                الرصيد بعد البيع سيكون {money((selectedParty.balance || 0) + remaining)}.
              </div>
            </div>
          )}
          {needsApproval && (
            <div className="card" style={{ borderColor:'var(--red)', color:'var(--red)', fontWeight: 700, marginTop: 12, padding: 10, fontSize: 13, display:'flex', alignItems:'center', gap: 6 }}>
              <Lock size={16} style={{ flexShrink: 0 }} />
              <div>
                الخصم ({fmt(Math.round(discountPct))}%) يتجاوز الحد المسموح ({fmt(discountApprovalPct)}%) — يتطلب موافقة/دخول المدير لإتمام الفاتورة.
              </div>
            </div>
          )}
          {editing && <div className="field" style={{ marginTop: 12 }}>
            <label htmlFor="invoice-edit-reason">سبب التعديل</label>
            <textarea id="invoice-edit-reason" className="input" value={reason} maxLength={250}
              onChange={e => setReason(e.target.value)} placeholder="مثلاً: تصحيح كمية صنف" required />
            <span className="meta muted">رقم الفاتورة وتاريخها والعميل أو المورد لا يتغيرون. يُحفظ سجل للتعديل.</span>
          </div>}
          {editError && <div role="alert" className="card" style={{ color:'var(--red)' }}>{editError}</div>}
          <button className="btn accent big block" style={{ marginTop: 14 }}
            onClick={save} disabled={lines.length === 0 || saving || needsApproval || !!editing && !reason.trim()}>
            <Save size={18} />
            {saving ?'...جاري الحفظ' : editing ? 'حفظ التعديل' : isQuote ?'حفظ عرض السعر' : isPO ?'حفظ طلب الشراء' : isReturn ?'حفظ المرتجع' :'حفظ الفاتورة'}
          </button>
        </div>
      </div>

      {showNewParty && (
        <Modal title={isSale ?'عميل جديد' :'مورد جديد'} onClose={() => setShowNewParty(false)}>
          <div className="field">
            <label>الاسم *</label>
            <input className="input" value={newParty.name}
              onChange={(e) => setNewParty({ ...newParty, name: e.target.value })} autoFocus />
          </div>
          <div className="field">
            <label>الهاتف</label>
            <input className="input" inputMode="tel" value={newParty.phone}
              onChange={(e) => setNewParty({ ...newParty, phone: e.target.value })} />
          </div>
          <div className="field">
            <label>العنوان</label>
            <input className="input" value={newParty.address}
              onChange={(e) => setNewParty({ ...newParty, address: e.target.value })} />
          </div>
          <button className="btn block" onClick={saveNewParty} disabled={!newParty.name.trim()}>حفظ</button>
        </Modal>
      )}

      {scanning && <BarcodeScanner onDetected={onBarcodeDetected} onClose={() => setScanning(false)} />}

      <Toast msg={toast} />
    </>
  );
}
