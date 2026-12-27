import { useMemo, useState, useEffect } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { db, stockOf, getSetting, setSetting, queueSync, nowISO, dayOf } from'../db';
import { money, fmt, canUser } from'../utils';
import { useAuth } from'../auth';
import { Toast } from'../components/UI';
import { useProfitUnlocked, ProfitGate } from'../components/ProfitGate';
import { suggestPrices, normSettings, PRICING_DEFAULTS, STATUS, ROUND_MODES } from'../pricing';
import { TrendingUp, Check, RefreshCw, AlertTriangle, DollarSign } from'lucide-react';

const DAY = 86400000;
const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY) : null);
const dayStr = (n) => dayOf(new Date(Date.now() - n * DAY).toISOString());

// colour per status badge
const BADGE = {
  loss:'red', low:'amber', hot:'green', stale:'', ok:'', noCost:'',
};

export default function SmartPricing() {
  const { user, activeBranch } = useAuth();
  const items = useLiveQuery(() => db.items.toArray(), [], []);
  const invoices = useLiveQuery(() => db.invoices.where('type').equals('sale').toArray(), [], []);
  const stockMoves = useLiveQuery(() => db.stockMoves.toArray(), [], []);
  const defMargin = useLiveQuery(() => getSetting('defaultMargin', 0), [], 0);

  const [cfg, setCfg] = useState(PRICING_DEFAULTS);
  const [loadedCfg, setLoadedCfg] = useState(false);
  const [filter, setFilter] = useState('all');   // all | loss | low | hot | stale
  const [sel, setSel] = useState([]);            // selected item ids
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const notify = (m) => { setToast(m); setTimeout(() => setToast(''), 3000); };

  // load saved pricing config once; seed target margin from the shop's default margin
  useEffect(() => {
    (async () => {
      const saved = (await getSetting('pricingCfg', null)) || {};
      const seedTarget = Number(defMargin) > 0 && saved.targetMargin == null ? { targetMargin: Number(defMargin) } : {};
      setCfg(normSettings({ ...PRICING_DEFAULTS, ...saved, ...seedTarget }));
      setLoadedCfg(true);
    })();
  }, [defMargin]);

  const profitUnlocked = useProfitUnlocked();
  const canSeeCost = canUser(user,'viewCost');
  const canChange = canUser(user,'changePrice');
  // normalized config drives the maths (blank fields → safe defaults/clamps);
  // the raw `cfg` strings stay bound to the inputs for smooth editing.
  const nc = useMemo(() => normSettings(cfg), [cfg]);

  // total stock across all branches (price is per item, so velocity is all-branch too)
  const totalStock = (it) => (it.stocks ? Object.values(it.stocks).reduce((a, b) => a + (Number(b) || 0), 0) : (it.stock || 0));

  // sales velocity + last activity per item
  const stats = useMemo(() => {
    const windowStart = dayStr(nc.windowDays);
    const soldWin = {}, lastSale = {};
    for (const inv of invoices) {
      if (inv.status !=='active') continue;
      for (const l of (inv.lines || [])) {
        if (l.itemId == null) continue;
        const qty = (Number(l.qty) || 0) * (Number(l.factor) || 1);
        if ((inv.day ||'') >= windowStart) soldWin[l.itemId] = (soldWin[l.itemId] || 0) + qty;
        const t = inv.createdAt ||'';
        if (!lastSale[l.itemId] || t > lastSale[l.itemId]) lastSale[l.itemId] = t;
      }
    }
    const lastIn = {};
    for (const m of stockMoves) {
      if (m.refType !=='purchase') continue; // a restock
      const t = m.createdAt ||'';
      if (!lastIn[m.itemId] || t > lastIn[m.itemId]) lastIn[m.itemId] = t;
    }
    return { soldWin, lastSale, lastIn };
  }, [invoices, stockMoves, nc.windowDays]);

  const rows = useMemo(() => {
    const built = items.map((it) => {
      const lastActivity = [stats.lastSale[it.id], stats.lastIn[it.id], it.createdAt]
        .filter(Boolean).sort().slice(-1)[0] || null;
      return {
        id: it.id, name: it.name, cost: it.costPrice || 0, price: it.salePrice || 0,
        wholesale: it.wholesalePrice || 0, stock: totalStock(it),
        soldQty: stats.soldWin[it.id] || 0,
        idleDays: daysSince(lastActivity),
        priceChangedDays: daysSince(it.priceChangedAt),
        costUSD: it.costUSD || 0, // flagged: the $-reprice tool would overwrite this row
      };
    });
    return suggestPrices(built, nc).map((r, i) => ({ ...r, costUSD: built[i].costUSD }));
  }, [items, stats, nc]);

  const actionable = useMemo(
    () => rows.filter((r) => r.status !=='ok' && r.status !=='noCost' && r.suggested !== r.price),
    [rows]
  );
  const counts = useMemo(() => {
    const c = { loss: 0, low: 0, hot: 0, stale: 0 };
    for (const r of actionable) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  }, [actionable]);

  const shown = useMemo(
    () => (filter ==='all' ? actionable : actionable.filter((r) => r.status === filter)),
    [actionable, filter]
  );

  const toggle = (id) => setSel((s) => s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  const shownIds = shown.map((r) => r.id);
  const allShownSel = shownIds.length > 0 && shownIds.every((id) => sel.includes(id));
  const toggleAll = () => setSel(allShownSel ? sel.filter((id) => !shownIds.includes(id)) : [...new Set([...sel, ...shownIds])]);

  const saveCfg = async () => {
    const clean = normSettings(cfg);
    await setSetting('pricingCfg', clean);
    setCfg(clean);
    notify('تم حفظ إعدادات التسعير');
  };

  const applySelected = async () => {
    const chosen = shown.filter((r) => sel.includes(r.id) && r.suggested !== r.price);
    if (!chosen.length) return alert('اختر أصنافاً لتطبيق السعر المقترح');
    const anyUsd = chosen.some((r) => r.costUSD > 0);
    const warn = anyUsd ?'\n\n⚠ بعض الأصناف مسعّرة بالدولار — "إعادة التسعير بالدولار" في صفحة الأصناف ممكن تلغي التغيير لاحقاً.' :'';
    if (!confirm(`سيتم تحديث سعر البيع لـ ${chosen.length} صنف بالأسعار المقترحة. متابعة؟${warn}`)) return;
    setBusy(true);
    try {
      const stamp = nowISO();
      for (const r of chosen) {
        await db.items.update(r.id, { salePrice: r.suggested, priceChangedAt: stamp });
      }
      await queueSync('items','smartReprice', { count: chosen.length });
      setSel((s) => s.filter((id) => !chosen.some((r) => r.id === id)));
      notify(`تم تحديث أسعار ${chosen.length} صنف`);
    } finally {
      setBusy(false);
    }
  };

  if (!canSeeCost) {
    return (
      <div className="card empty" style={{ textAlign:'center' }}>
        <AlertTriangle size={22} style={{ color:'var(--amber)' }} />
        <p>التسعير الذكي بيعتمد على التكلفة وهامش الربح — محتاج صلاحية «عرض التكلفة».</p>
      </div>
    );
  }
  if (!profitUnlocked) return <ProfitGate message="التسعير الذكي بيعرض هوامش الربح وهي مخفية — أدخل كلمة سر الأرباح عشان تظهر." />;
  if (!loadedCfg) return <div className="card empty">جاري التحميل...</div>;

  const chip = (key, label, n) => (
    <button className={`btn sm ${filter === key ?'accent' :'ghost'}`} onClick={() => setFilter(key)}>
      {label}{n != null ?` (${n})` :''}
    </button>
  );
  const selCount = shown.filter((r) => sel.includes(r.id)).length;

  return (
    <>
      <div className="page-head">
        <h1><TrendingUp size={20} style={{ verticalAlign:'-3px' }} /> التسعير الذكي</h1>
      </div>

      {/* rules / controls */}
      <div className="card" style={{ marginBottom: 14 }}>
        <h2 style={{ fontSize: 16, marginTop: 0 }}>قواعد التسعير</h2>
        <div className="row" style={{ flexWrap:'wrap', gap: 10 }}>
          <div className="field"><label>هامش الربح المستهدف %</label>
            <input className="input" type="number" min="0" value={cfg.targetMargin}
              onChange={(e) => setCfg({ ...cfg, targetMargin: e.target.value })} /></div>
          <div className="field"><label>أقل هامش مقبول %</label>
            <input className="input" type="number" min="0" value={cfg.minMargin}
              onChange={(e) => setCfg({ ...cfg, minMargin: e.target.value })} /></div>
          <div className="field"><label>مدة الركود (يوم)</label>
            <input className="input" type="number" min="1" value={cfg.staleDays}
              onChange={(e) => setCfg({ ...cfg, staleDays: e.target.value })} /></div>
          <div className="field"><label>خصم الركود %</label>
            <input className="input" type="number" min="0" value={cfg.staleDiscount}
              onChange={(e) => setCfg({ ...cfg, staleDiscount: e.target.value })} /></div>
        </div>
        <div className="row" style={{ flexWrap:'wrap', gap: 10 }}>
          <div className="field"><label>زيادة الأصناف سريعة البيع %</label>
            <input className="input" type="number" min="0" value={cfg.hotMarkup}
              onChange={(e) => setCfg({ ...cfg, hotMarkup: e.target.value })} /></div>
          <div className="field"><label>نافذة حساب المبيعات (يوم)</label>
            <input className="input" type="number" min="1" value={cfg.windowDays}
              onChange={(e) => setCfg({ ...cfg, windowDays: e.target.value })} /></div>
          <div className="field"><label>تقريب السعر</label>
            <select className="input" value={cfg.roundMode} onChange={(e) => setCfg({ ...cfg, roundMode: e.target.value })}>
              {Object.entries(ROUND_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div className="field" style={{ alignSelf:'end' }}>
            <button className="btn" onClick={saveCfg}><Check size={15} /> حفظ القواعد</button>
          </div>
        </div>
      </div>

      {/* filter chips */}
      <div style={{ display:'flex', gap: 8, flexWrap:'wrap', marginBottom: 12 }}>
        {chip('all','الكل', actionable.length)}
        {chip('loss', STATUS.loss, counts.loss)}
        {chip('low', STATUS.low, counts.low)}
        {chip('hot', STATUS.hot, counts.hot)}
        {chip('stale', STATUS.stale, counts.stale)}
      </div>

      {shown.length === 0 ? (
        <div className="card empty" style={{ textAlign:'center' }}>
          <Check size={22} style={{ color:'var(--green)' }} />
          <p>لا توجد أصناف تحتاج تعديل سعر حسب القواعد الحالية. 👍</p>
        </div>
      ) : (
        <>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom: 8, flexWrap:'wrap', gap: 8 }}>
            <label style={{ display:'flex', alignItems:'center', gap: 6, cursor:'pointer' }}>
              <input type="checkbox" checked={allShownSel} onChange={toggleAll} /> تحديد الكل ({shown.length})
            </label>
            <button className="btn accent" disabled={busy || !canChange || selCount === 0} onClick={applySelected}>
              <RefreshCw size={15} /> تطبيق المقترح على المحدد{selCount ?` (${selCount})` :''}
            </button>
          </div>
          {!canChange && <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>عرض فقط — محتاج صلاحية «تغيير الأسعار» للتطبيق.</p>}

          <div className="table-wrap">
            <table>
              <thead><tr>
                <th></th><th>الصنف</th><th>المخزون</th><th>مبيعات {nc.windowDays}ي</th>
                <th>الحالة</th><th>التكلفة</th><th>السعر الحالي</th><th>المقترح</th><th>الفرق</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td><input type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} disabled={!canChange} /></td>
                    <td>
                      {r.name}
                      {r.costUSD > 0 && <span className="badge" title="مسعّر بالدولار" style={{ marginRight: 4 }}><DollarSign size={11} /></span>}
                      {r.suggested <= r.wholesale && r.wholesale > 0 &&
                        <span className="badge amber" title="السعر المقترح أقل من أو يساوي سعر الجملة — راجعه" style={{ marginRight: 4 }}>⚠ جملة</span>}
                    </td>
                    <td className="num">{fmt(r.stock)}</td>
                    <td className="num">{fmt(r.soldQty)}</td>
                    <td><span className={`badge ${BADGE[r.status] ||''}`}>{r.statusLabel}</span></td>
                    <td className="num muted">{money(r.cost)}</td>
                    <td className="num">{money(r.price)}<br /><small className="muted">{fmt(Math.round(r.margin))}%</small></td>
                    <td className="num" style={{ fontWeight: 800 }}>{money(r.suggested)}<br /><small className="muted">{fmt(Math.round(r.newMargin))}%</small></td>
                    <td className="num" style={{ color: r.delta > 0 ?'var(--green)' : r.delta < 0 ?'var(--red)' :'inherit' }}>
                      {r.delta > 0 ?'+' :''}{money(r.delta)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
        الاقتراحات مبنية على التكلفة وهامش الربح وسرعة البيع — راجعها قبل التطبيق. مفيش سعر بيتغيّر إلا لما تضغط «تطبيق».
      </p>

      {toast && <Toast msg={toast} />}
    </>
  );
}
