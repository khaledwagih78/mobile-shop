import { useMemo, useRef, useState, useEffect, useLayoutEffect } from'react';
import { useNavigate, useSearchParams } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, editSavedInvoice, invoiceRevision, saveInvoice, saveQuote, saveReturn, savePurchaseOrder, nowISO, stockOf, getSetting, validateCoupon, redeemCoupon } from'../db';
import { invoiceDraftKey, readInvoiceDraft, writeInvoiceDraft, removeInvoiceDraft, newInvoiceDraftId } from '../invoiceDraft';
import { money, fmt, normAr, canUser } from'../utils';
import { useAuth } from'../auth';
import { getSaleLinePrice } from'../saleLinePrice';
import { inspectSalePrices, pricingExceptionMessage } from '../salePriceGuard';
import SalePriceWarning from './SalePriceWarning';
import { hasPurchaseCost, missingPurchasePrice, missingSaleCost, costMessage } from '../purchaseCostGuard';
import { Modal, Toast } from'./UI';
import InvoiceApproval from './InvoiceApproval';
import InvoicePriceAverages from './InvoicePriceAverages';
import { useProfitUnlocked } from './ProfitGate';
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
  const { user, activeBranch } = useAuth();
  const [reset, setReset] = useState(0);
  const draftEnabled = !editing && (type === 'sale' || type === 'purchase');
  const draftKey = draftEnabled ? invoiceDraftKey(type, activeBranch, user?.id) : null;
  return <InvoiceForm key={`${type}:${draftKey ?? activeBranch}:${reset}`}
    type={type} editing={editing} draftKey={draftKey} draftEnabled={draftEnabled}
    resetDraft={() => setReset(n => n + 1)} />;
}

function InvoiceForm({ type, editing, draftKey, draftEnabled, resetDraft }) {
  const isSale = type ==='sale' || type ==='quote' || type ==='sale_return';
  const newSale = type === 'sale' && !editing;
  const stickySearch = type === 'sale' || type === 'purchase';
  const isQuote = type ==='quote';
  const isPO = type ==='po';
  const isReturn = type ==='sale_return' || type ==='purchase_return';
  const nav = useNavigate();
  const [params] = useSearchParams();
  const needsSupplier = !editing && (type === 'purchase' || type === 'po');
  const { user, activeBranch } = useAuth();
  const profitUnlocked = useProfitUnlocked();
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

  const [initialDraft] = useState(() => readInvoiceDraft(draftKey));
  const [draftId] = useState(() => initialDraft?.id ?? newInvoiceDraftId());
  const [draftWriteFailed, setDraftWriteFailed] = useState(draftEnabled && !draftKey);
  const draftFinalized = useRef(false);
  const draftStarted = useRef(!!initialDraft);
  const [q, setQ] = useState(initialDraft?.q ?? '');
  const [{ lines, reveal }, setLineState] = useState(() => ({
    lines: (initialDraft?.lines ?? (editing?.lines || []).map((l, i) => ({ ...l, uid: 'existing-' + i })))
      .map((l, i) => ({ ...l, uid: l.uid ?? `restored-${i}` })),
    reveal: null,
  }));
  const setLines = (update) => setLineState(prev => ({
    ...prev,
    lines: applyWholesaleTiers(typeof update === 'function' ? update(prev.lines) : update),
  }));
  const revealedRow = useRef(null);
  useLayoutEffect(() => {
    if (reveal) revealedRow.current?.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'auto' });
  }, [reveal]);
  const restoredLineUids = useRef(new Set((initialDraft?.lines ?? []).map((l, i) => l.uid ?? `restored-${i}`)));
  const [editBaseRevision] = useState(() => editing && invoiceRevision(editing));
  const [reason, setReason] = useState('');
  const [pricingExceptionReason, setPricingExceptionReason] = useState('');
  const [editError, setEditError] = useState('');
  const [approvalChanges, setApprovalChanges] = useState(null);
  const [partyId, setPartyId] = useState(() => initialDraft?.partyId ?? (editing?.partyId ? String(editing.partyId) : needsSupplier ? (params.get('supplier') || '') : ''));
  const [partyQ, setPartyQ] = useState('');
  const [partyOpen, setPartyOpen] = useState(false);
  const [saleChannel, setSaleChannel] = useState(initialDraft?.saleChannel ?? '');
  const [discount, setDiscount] = useState(() => initialDraft?.discount ?? (editing?.discount == null ? '' : String(editing.discount)));
  const [paid, setPaid] = useState(() => initialDraft?.paid ?? (editing?.paid == null ? '' : String(editing.paid)));
  const [paidTouched, setPaidTouched] = useState(initialDraft?.paidTouched ?? !!editing);
  const [dueDate, setDueDate] = useState(() => initialDraft?.dueDate ?? (editing?.dueDate == null ? '' : String(editing.dueDate)));
  const [dueTouched, setDueTouched] = useState(initialDraft?.dueTouched ?? !!editing?.dueDate);
  const [showNewParty, setShowNewParty] = useState(false);
  const [newParty, setNewParty] = useState({ name:'', phone:'', address:'' });
  const [toast, setToast] = useState('');
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [couponCode, setCouponCode] = useState(initialDraft?.couponCode ?? '');
  const [coupon, setCoupon] = useState(initialDraft?.coupon ?? null);
  const [couponMsg, setCouponMsg] = useState(initialDraft?.couponMsg ?? '');
  const [pointsRedeem, setPointsRedeem] = useState(initialDraft?.pointsRedeem ?? '');

  const draftHasData = lines.length > 0 || !!(q || partyId || saleChannel || discount || paidTouched || dueTouched || couponCode || pointsRedeem);
  useLayoutEffect(() => {
    if (!draftKey || draftFinalized.current || (!draftHasData && !draftStarted.current)) return;
    draftStarted.current = true;
    setDraftWriteFailed(!writeInvoiceDraft(draftKey, {
      id: draftId, q, lines, partyId, saleChannel, discount, paid, paidTouched, dueDate, dueTouched,
      couponCode, coupon, couponMsg, pointsRedeem,
    }));
  }, [draftKey, draftId, draftHasData, q, lines, partyId, saleChannel, discount, paid, paidTouched, dueDate, dueTouched,
    couponCode, coupon, couponMsg, pointsRedeem]);

  const discardDraft = () => {
    if (!window.confirm('تمسح المسودة دي؟ الفواتير المحفوظة مش هتتأثر.')) return;
    if (!removeInvoiceDraft(draftKey, draftId)) {
      setDraftWriteFailed(true);
      return;
    }
    draftFinalized.current = true;
    resetDraft();
  };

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

  // Every add in sales, purchases and purchase orders is its own editable line.
  // Keep the original merge behavior elsewhere (e.g. quotes and returns).
  // This is a data rule tied to the invoice type, not to the sticky-search layout.
  const allowDupLines = type === 'sale' || type === 'purchase' || isPO;
  const newUid = () => (globalThis.crypto?.randomUUID?.() || `L${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);

  const newSalePricing = (it, factor = 1) => getSaleLinePrice({
    customerPrice: priceList?.prices?.[it.itemId ?? it.id],
    salePrice: it.salePrice,
    costPrice: it.costPrice,
    factor,
  });

  // Wholesale is decided on the item's TOTAL quantity in the invoice (base units, across all
  // of its lines), so 5 + 5 reaches a wholesale minimum of 10. Lines whose price was typed by
  // hand are left alone; a line switched to wholesale goes back to its normal price if the
  // total later drops below the minimum. Each line still keeps its own price.
  const applyWholesaleTiers = (ls) => {
    if (!newSale) return ls;
    const totals = new Map();
    for (const l of ls) if (l.itemId != null) {
      totals.set(l.itemId, (totals.get(l.itemId) || 0) + (Number(l.qty) || 0) * (l.factor || 1));
    }
    return ls.map((l) => {
      if (l.itemId == null || l.priceOverridden) return l;
      const min = Number(l.wholesaleMinQty) || 0;
      const wholesale = Number(l.wholesalePrice) || 0;
      if (min > 0 && wholesale > 0 && totals.get(l.itemId) >= min) {
        const price = Math.round((wholesale * (l.factor || 1) + Number.EPSILON) * 100) / 100;
        return l.onWholesale && l.price === price ? l : { ...l, price, priceSuggested: false, onWholesale: true };
      }
      return l.onWholesale ? { ...l, ...newSalePricing(l, l.factor || 1), onWholesale: false } : l;
    });
  };

  const addItem = (it) => {
    const uid = newUid();
    setLineState(({ lines: ls, reveal }) => {
      if (!allowDupLines) {
        const ex = ls.find((l) => l.itemId === it.id);
        if (ex) return { lines: ls.map((l) => (l.uid === ex.uid ? { ...l, qty: l.qty + 1 } : l)), reveal };
      }
      return { reveal: stickySearch ? { uid } : reveal, lines: applyWholesaleTiers([
        ...ls,
        {
          uid,
          itemId: it.id,
          name: it.name,
          code: it.code,
          qty: 1,
          ...(newSale ? newSalePricing(it) : {
            price: isSale
              ? (priceList && priceList.prices && priceList.prices[it.id] != null ? Number(priceList.prices[it.id]) : (it.salePrice || 0))
              : it.costPrice || 0,
          }),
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
      ]) };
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
      if (newSale && Object.prototype.hasOwnProperty.call(patch, 'price')) {
        updated.priceOverridden = true;
        updated.priceSuggested = false;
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
    const pricing = newSale
      ? l.priceOverridden ? { price: l.price === '' ? '' : roundMoney(l.price / priorFactor * factor) } : newSalePricing(l, factor)
      : { price: editing ? l.price / priorFactor * factor : (isSale ? l.salePrice : l.costPrice) * factor };
    return { ...l, unit: u.name, factor, ...pricing,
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

  const pricingAssessment = useMemo(() => {
    if (type !== 'sale' || !lines.length) return null;
    const byId = new Map(items.map(it => [it.id, it]));
    return inspectSalePrices(lines.map(l => {
      const current = !editing && byId.get(l.itemId);
      return { ...l, cost: Math.max(Number(l.cost) || 0, current ? (Number(current.costPrice) || 0) * (l.factor || 1) : 0) };
    }), disc);
  }, [type, lines, items, editing, disc]);
  // An approval note belongs to the prices/quantities just reviewed, not
  // a later changed invoice, even when the new prices are also exceptional.
  useEffect(() => setPricingExceptionReason(''), [pricingAssessment, partyId]);
  const purchaseCostIssues = (type === 'purchase' || type === 'po') ? missingPurchasePrice(lines) : [];
  const saleCostIssues = type === 'sale' ? missingSaleCost(lines) : [];
  const refreshMissingCosts = async () => {
    // This is an explicit refresh of unsaved lines only. Keep prices and quantities
    // exactly as entered; never apply current costs to a historical invoice.
    if (editing || type !== 'sale') return;
    let live;
    try { live = await db.items.bulkGet([...new Set(saleCostIssues.map(l=>l.itemId))]); }
    catch { setToast('تعذّر تحديث التكلفة. جرّب مرة أخرى.'); return; }
    const byId = new Map(live.filter(Boolean).map(it => [it.id,it]));
    setLineState(prev => ({...prev,lines:prev.lines.map(l => {
      const item = byId.get(l.itemId);
      return l.itemId != null && !hasPurchaseCost(l.cost) && hasPurchaseCost(item?.costPrice)
        ? {...l,costPrice:Number(item.costPrice),cost:Number(item.costPrice)*(l.factor || 1)} : l;
    })}));
  };
  const pricingIssues = new Map((pricingAssessment?.exceptions || []).map(issue => [issue.index, issue.kind]));

  const save = async () => {
    if (lines.length === 0 || saving) return;
    if (draftKey) {
      let existing;
      try {
        existing = await db.invoices.where('localDraftId').equals(draftId)
          .filter(inv => inv.type === type && inv.branchId === invoiceBranch && inv.userId === user.id).first();
      } catch {
        setToast('تعذّر التحقق من المسودة. جرّب الحفظ تاني من غير ما تمسحها.');
        return;
      }
      if (existing) {
        if (existing.couponId != null || existing.couponCode) {
          try {
            let couponId = existing.couponId;
            if (couponId == null && existing.couponCode) {
              const code = String(existing.couponCode).trim().toLowerCase();
              couponId = (await db.coupons.toArray()).find(c => String(c.code || '').trim().toLowerCase() === code)?.id;
            }
            if (couponId == null) throw new Error('coupon missing');
            await redeemCoupon(couponId, existing.id);
            if (!(await db.invoices.get(existing.id))?.couponRedeemed) throw new Error('coupon redemption pending');
          } catch {
            setToast('الفاتورة محفوظة، لكن تعذّر تسجيل استهلاك الكوبون. المسودة محفوظة؛ جرّب الحفظ مرة أخرى.');
            return;
          }
        }
        draftFinalized.current = true;
        removeInvoiceDraft(draftKey, draftId);
        nav('/invoices/' + existing.id, { replace: true });
        return;
      }
    }
    if (pricingAssessment && (pricingAssessment.errors.length ||
        (pricingAssessment.exceptions.length && (!canSellBelowCost || !pricingExceptionReason.trim())))) {
      const message = pricingExceptionMessage(pricingAssessment) + (pricingAssessment.errors.length ? '' :
        canSellBelowCost ? ' — اكتب سبب الاستثناء.' : ' — صلاحية المدير أو مستخدم مخوّل فقط.');
      if (editing) setEditError(message);
      setToast(message); setTimeout(() => setToast(''), 3500);
      return;
    }
    if (purchaseCostIssues.length || saleCostIssues.length) {
      const message = purchaseCostIssues.length ? costMessage(purchaseCostIssues, 'أدخل سعر شراء أكبر من صفر') : costMessage(saleCostIssues) + ' — راجع المخزون ثم أعد اختيار الصنف.';
      if (editing) setEditError(message);
      setToast(message); setTimeout(() => setToast(''), 5000);
      return;
    }
    if (editing) {
      setEditError('');
      // Snapshot the exact proposed changes before asking the manager to approve.
      setApprovalChanges({
        lines: lines.map(l => ({ ...l })), paid: paidTouched ? Number(paid) : total,
        discount: Number(discount), dueDate: dueDate || null, reason, pricingExceptionReason,
      });
      return;
    }
    if (needsApproval) {
      setToast(`الخصم يتجاوز ${discountApprovalPct}% — يتطلب موافقة المدير`);
      setTimeout(() => setToast(''), 3000);
      return;
    }
    // (A) لا يُباع الصنف إلا بالرصيد المتاح (منع البيع بالسالب)
    if (type ==='sale' && preventOversell) {
      const short = lines.filter((l) => {
        if (l.itemId == null) return false;
        const current = items.find(it => it.id === l.itemId);
        return current && (Number(l.qty) || 0) * (l.factor || 1) > stockOf(current, invoiceBranch);
      });
      if (short.length) {
        setToast(`الرصيد لا يكفي: ${short.map((l) => l.name).join('، ')} — لا يمكن البيع بأكثر من المتاح`);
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
      ...(type === 'sale' ? { pricingExceptionReason } : {}),
      ...(draftKey ? { localDraftId: draftId } : {}),
      branchId: activeBranch,
      partyId: party ? party.id : null,
      partyName: party ? party.name : null,
      lines: lines.map(({ uid, stock, wholesalePrice, wholesaleMinQty, baseUnit, salePrice, costPrice, units, priceSuggested, priceOverridden, separatePriceLine, onWholesale, ...l }) => ({ ...l, qty: Number(l.qty) || 0, price: Number(l.price) || 0, factor: Number(l.factor) || 1 })),
      subtotal,
      discount: disc,
      pointsRedeemed: isSale ? redeemPts : 0,
      pointsValue: isSale ? pointDisc : 0,
      couponCode: coupon ? coupon.code : null,
      couponId: coupon?.id ?? null,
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
      if (coupon) {
        try {
          await redeemCoupon(coupon.id, res.id);
          if (!(await db.invoices.get(res.id))?.couponRedeemed) throw new Error('coupon redemption pending');
        } catch {
          setToast('تم حفظ الفاتورة، لكن تعذّر تسجيل استهلاك الكوبون. المسودة محفوظة؛ جرّب الحفظ مرة أخرى.');
          setTimeout(() => setToast(''), 5000);
          return;
        }
      }
      if (draftKey) {
        draftFinalized.current = true;
        removeInvoiceDraft(draftKey, draftId);
      }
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
  const previousParty = useRef(partyId);
  useEffect(() => {
    if (previousParty.current !== partyId) setPointsRedeem('');
    previousParty.current = partyId;
  }, [partyId]);

  const preserveRestoredPricing = useRef(!!initialDraft);
  useEffect(() => {
    if (partyId !== (initialDraft?.partyId ?? '')) preserveRestoredPricing.current = false;
  }, [partyId, initialDraft]);

  // A restored draft may be old: refresh stock/cost/catalog prices from the live item
  // (quantity and the price the cashier set are kept) so cost checks and profit stay correct.
  const refreshedRestored = useRef(!initialDraft);
  useEffect(() => {
    if (refreshedRestored.current || items.length === 0) return;
    refreshedRestored.current = true;
    setLines((ls) => ls.map((l) => {
      const cur = l.itemId != null && restoredLineUids.current.has(l.uid) ? items.find((it) => it.id === l.itemId) : null;
      if (!cur) return l;
      return {
        ...l,
        stock: stockOf(cur, invoiceBranch),
        cost: (cur.costPrice || 0) * (l.factor || 1),
        costPrice: cur.costPrice || 0,
        salePrice: cur.salePrice || 0,
        wholesalePrice: cur.wholesalePrice || 0,
        wholesaleMinQty: cur.wholesaleMinQty || 0,
      };
    }));
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  // re-price sale lines when the customer's price list changes
  useEffect(() => {
    if (!isSale || editing) return;
    setLines((ls) => ls.map((l) => {
      if (newSale) {
        if (preserveRestoredPricing.current && restoredLineUids.current.has(l.uid)) return l;
        return l.priceOverridden ? l : { ...l, ...newSalePricing(l, l.factor) };
      }
      const lp = priceList && priceList.prices && priceList.prices[l.itemId];
      return { ...l, price: lp != null ? Number(lp) : (l.salePrice || l.price) };
    }));
  }, [priceList, partyId]); // eslint-disable-line react-hooks/exhaustive-deps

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
          {results.map((it) => {
            const preview = newSale ? newSalePricing(it) : { price: isSale ? it.salePrice : it.costPrice };
            return (
            <button key={it.id} type="button" className="search-item invoice-search-option" onClick={() => addItem(it)}>
              <span>
                <b>{it.name}</b>
                <span className="meta">{it.code} · {it.brand ||'—'}</span>
              </span>
              <span style={{ textAlign:'left' }}>
                <b className="num">{preview.price === '' ? 'سعر البيع غير محدد' : money(preview.price)}{preview.priceSuggested ? ' (مقترح)' : ''}</b>
                <span className="meta">رصيد: {fmt(stockOf(it, invoiceBranch))}</span>
              </span>
            </button>
            );
          })}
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

      {draftEnabled && draftWriteFailed && <p role="alert">
        تعذّر حفظ المسودة على الجهاز. ما تقفلش الفاتورة قبل ما تحفظها.
      </p>}
      {draftKey && !draftWriteFailed && (draftHasData || draftStarted.current) && <div className="card">
        <span role="status">{initialDraft ? 'تم استرجاع المسودة من الجهاز' : 'المسودة بتتحفظ تلقائيًا على الجهاز'}</span>
        {' '}<button type="button" className="btn ghost" onClick={discardDraft} disabled={saving}>مسح المسودة</button>
      </div>}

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
                {lines.map((l, index) => (
                  <div key={l.uid}
                    ref={reveal?.uid === l.uid ? revealedRow : null}
                    className={'cart-line' + (reveal?.uid === l.uid ? ' invoice-line-recent' : '')}>
                    <div className="name">
                      {l.name}
                      <small>
                        {l.code}
                        {!editing && isSale && l.qty * (l.factor || 1) > l.stock && (
                          <span style={{ color:'var(--red)', fontWeight: 700 }}> · الرصيد {fmt(l.stock)} فقط!</span>
                        )}
                        {newSale && l.priceSuggested && <span className="muted"> · سعر مقترح</span>}
                        {newSale && l.price === '' && <span style={{ color:'var(--red)' }}> · سعر البيع غير محدد</span>}
                        {pricingIssues.has(index) && (
                          <span style={{ color:'var(--red)', fontWeight: 700 }}> · {pricingIssues.get(index) === 'zero' ? 'سعر صفر' : 'أقل من التكلفة' } بعد الخصم!</span>
                        )}
                        {isSale && l.wholesaleMinQty > 0 && !l.onWholesale && lines.reduce((t, x) => t + (x.itemId === l.itemId ? (Number(x.qty) || 0) * (x.factor || 1) : 0), 0) < l.wholesaleMinQty && (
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
                      onChange={(e) => setLine(l.uid, { price: ['sale','purchase','po'].includes(type) && e.target.value === '' ? '' : Number(e.target.value) })} />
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
            {isSale && canUser(user,'viewProfit') && profitUnlocked && (
              <div className="trow" style={{ color:'var(--green)' }}>
                <span>ربح الفاتورة</span><span className="num">{money(profit)}</span>
              </div>
            )}
            <div className="trow grand"><span>الصافي</span><span className="num">{money(total)}</span></div>
          </div>
          {stickySearch && <InvoicePriceAverages lines={lines} />}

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
          {purchaseCostIssues.length > 0 && <p role="alert" style={{ color:'var(--red)' }}>{costMessage(purchaseCostIssues, 'أدخل سعر شراء أكبر من صفر')}</p>}
          {saleCostIssues.length > 0 && <div role="alert" style={{ color:'var(--red)' }}>
            {costMessage(saleCostIssues)} — راجع المخزون.
            {!editing && <button className="btn ghost sm" type="button" onClick={refreshMissingCosts}>تحديث التكلفة الناقصة من المخزون</button>}
          </div>}
          {pricingAssessment && <SalePriceWarning assessment={pricingAssessment} allowed={canSellBelowCost}
            reason={pricingExceptionReason} setReason={setPricingExceptionReason} />}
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

      {approvalChanges && <InvoiceApproval title={'اعتماد تعديل فاتورة ' + editing.number}
        message={'قبل التنفيذ — السبب: ' + approvalChanges.reason + '؛ الإجمالي الجديد: ' + money(total) + '؛ المدفوع: ' + money(approvalChanges.paid)}
        actor={user} requireReason={false}
        onClose={() => setApprovalChanges(null)}
        onConfirm={async credentials => {
          const { id } = await editSavedInvoice(editing.id, approvalChanges, user, editBaseRevision, credentials);
          nav('/invoices/' + id + '?edited=1', { replace: true });
        }} />}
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
