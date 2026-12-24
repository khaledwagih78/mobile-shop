import { useMemo, useState } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { db, today } from'../db';
import AnalysisWorkbench from '../components/AnalysisWorkbench';
import { useSyncStatus } from '../sync';
import { IS_SAAS } from '../supabase';
import { money, fmt, fmtDay, canUser } from'../utils';
import { useAuth } from'../auth';
import { comparePeriods, itemMovement, quietCustomers, earlyWarnings, addDays } from'../analytics';
import { reportMoney, reportPercent } from '../components/BusinessReport';
import { useProfitUnlocked, ProfitLockButton } from '../components/ProfitGate';
import { BarChart3, TrendingUp, TrendingDown, AlertTriangle, ArrowUp, ArrowDown, Minus } from'lucide-react';

const PRESETS = [
  { id:'7', label:'آخر 7 أيام', days: 7 },
  { id:'30', label:'آخر 30 يوم', days: 30 },
  { id:'90', label:'آخر 90 يوم', days: 90 },
  { id:'month', label:'هذا الشهر' },
  { id:'custom', label:'مخصّص' },
];

export default function Analytics() {
  const { user, activeBranch } = useAuth();
  const invoices = useLiveQuery(() => db.invoices.where('type').anyOf(['sale', 'sale_return']).toArray(), [], null);
  const items = useLiveQuery(() => db.items.toArray(), [], null);
  const pending = useLiveQuery(() => db.syncQueue.where('synced').anyOf([0,2]).count(), [], 0);
  const sync = useSyncStatus();
  const [preset, setPreset] = useState('30');
  const t = today();
  const [from, setFrom] = useState(addDays(t, -29));
  const [to, setTo] = useState(t);

  // resolve the active range from the preset
  const range = useMemo(() => {
    if (preset ==='custom') return { from: from || t, to: to || t };
    if (preset ==='month') return { from: t.slice(0, 8) +'01', to: t };
    const p = PRESETS.find((x) => x.id === preset);
    return { from: addDays(t, -(p.days - 1)), to: t };
  }, [preset, from, to, t]);

  const profitUnlocked = useProfitUnlocked();
  const canSeeProfit = user?.role === 'admin';

  const cmp = useMemo(() => comparePeriods(invoices || [], range.from, range.to, activeBranch), [invoices, range, activeBranch]);
  const moves = useMemo(() => itemMovement(invoices || [], range, cmp.prevRange, activeBranch, 5), [invoices, range, cmp.prevRange, activeBranch]);
  const quiet = useMemo(() => quietCustomers(invoices || [], range, cmp.prevRange, activeBranch, 0, 8), [invoices, range, cmp.prevRange, activeBranch]);
  const warnings = useMemo(() => earlyWarnings(cmp, { quiet }).filter(w => profitUnlocked || w.key !== 'margin'), [cmp, quiet, profitUnlocked]);

  if (!canSeeProfit) {
    return (
      <div className="card empty" style={{ textAlign:'center' }}>
        <AlertTriangle size={22} style={{ color:'var(--amber)' }} />
        <p>التحليلات المتقدمة بتعرض الأرباح — محتاج صلاحية «عرض الربح».</p>
      </div>
    );
  }


  if (invoices == null) return <p role="status">جاري احتساب التحليلات…</p>;

  const Delta = ({ d, invert }) => {
    if (!d || d.cur == null || d.prev == null) return <span className="muted">—</span>;
    if (d.pct == null) return <span className="muted" style={{ fontSize: 12 }}>— جديد</span>;
    const good = invert ? d.dir ==='down' : d.dir ==='up';
    const color = d.dir ==='flat' ?'var(--muted)' : good ?'var(--green)' :'var(--red)';
    const Arrow = d.dir ==='up' ? ArrowUp : d.dir ==='down' ? ArrowDown : Minus;
    return (
      <span style={{ color, fontSize: 12, fontWeight: 700, display:'inline-flex', alignItems:'center', gap: 2 }}>
        <Arrow size={12} /> {Math.abs(d.pct)}%
      </span>
    );
  };

  const Card = ({ label, value, d, prev, invert }) => (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className="value num">{value}</div>
      <div className="sub" style={{ display:'flex', gap: 8, alignItems:'center' }}>
        <Delta d={d} invert={invert} />
        <span className="muted">السابق: {prev}</span>
      </div>
    </div>
  );

  const c = cmp.current, p = cmp.previous, d = cmp.deltas;
  const marginColor = d.marginPts > 0 ?'var(--green)' : d.marginPts < 0 ?'var(--red)' :'var(--muted)';

  return (
    <>
      <div className="page-head"><h1><BarChart3 size={20} style={{ verticalAlign:'-3px' }} /> التحليلات المتقدمة</h1><ProfitLockButton /></div>

      {/* period controls */}
      <div className="list-tools" style={{ marginBottom: 6, flexWrap:'wrap', gap: 6 }}>
        {PRESETS.map((pz) => (
          <button key={pz.id} className={`btn sm ${preset === pz.id ?'accent' :'ghost'}`} onClick={() => setPreset(pz.id)}>{pz.label}</button>
        ))}
      </div>
      {preset ==='custom' && (
        <div className="list-tools" style={{ marginBottom: 6, alignItems:'flex-end' }}>
          <div className="field" style={{ margin: 0 }}><label>من</label>
            <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field" style={{ margin: 0 }}><label>إلى</label>
            <input className="input" type="date" value={to} min={from} max={t} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
      )}
      <p className="muted" style={{ fontSize: 12, margin:'2px 0 12px' }}>
        الفترة: {fmtDay(range.from)} → {fmtDay(range.to)} · مقارنة بالفترة السابقة: {fmtDay(cmp.prevRange.from)} → {fmtDay(cmp.prevRange.to)}
      </p>

      {/* early warnings */}
      {warnings.length > 0 && (
        <div className="card" style={{ borderColor:'var(--amber)', marginBottom: 14 }}>
          <b style={{ display:'flex', alignItems:'center', gap: 6, color:'var(--amber)' }}>
            <AlertTriangle size={16} /> <span>إنذار مبكر</span>
          </b>
          <div style={{ marginTop: 8, display:'flex', flexDirection:'column', gap: 6 }}>
            {warnings.map((w) => (
              <div key={w.key} style={{ fontSize: 13, display:'flex', alignItems:'center', gap: 6 }}>
                <span style={{ color: w.level ==='high' ?'var(--red)' :'var(--amber)' }}>●</span> {w.text}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* KPI comparison */}
      <div className="kpis">
        <Card label="صافي المبيعات قبل الضريبة" value={money(c.sales)} d={d.sales} prev={money(p.sales)} />
        {profitUnlocked && <><Card label="مجمل الربح" value={reportMoney(c.profit)} d={d.profit} prev={reportMoney(p.profit)} />
        <div className="kpi">
          <div className="label">هامش الربح</div>
          <div className="value num">{reportPercent(c.margin)}</div>
          <div className="sub" style={{ display:'flex', gap: 8, alignItems:'center' }}>
            <span style={{ color: marginColor, fontSize: 12, fontWeight: 700 }}>
              {d.marginPts == null ? '—' : (d.marginPts > 0 ? '+' : '') + fmt(d.marginPts) + ' نقطة'}
            </span>
            <span className="muted">السابق: {reportPercent(p.margin)}</span>
          </div>
        </div>
        </>}
        <Card label="عدد الفواتير" value={fmt(c.orders)} d={d.orders} prev={fmt(p.orders)} />
        <Card label="متوسط الفاتورة" value={money(c.avgOrder)} d={d.avgOrder} prev={money(p.avgOrder)} />
        <Card label="عملاء اشتروا" value={fmt(c.customers)} d={d.customers} prev={fmt(p.customers)} />
      </div>

      {items && <AnalysisWorkbench invoices={invoices} items={items} cmp={cmp} branchId={activeBranch} today={t}
        profitUnlocked={profitUnlocked} incomplete={IS_SAAS && (pending > 0 || sync.state !== 'ok')} />}

      {/* risers / fallers */}
      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="card">
          <b style={{ display:'flex', alignItems:'center', gap: 6, color:'var(--green)' }}><TrendingUp size={16} /> الأكثر صعوداً</b>
          {moves.risers.length === 0 ? <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>لا يوجد</p> : (
            <div style={{ marginTop: 8 }}>
              {moves.risers.map((r) => (
                <div key={r.id} style={{ display:'flex', justifyContent:'space-between', fontSize: 13, padding:'3px 0', borderBottom:'1px solid var(--line)' }}>
                  <span>{r.name}</span><b className="num" style={{ color:'var(--green)' }}>+{money(r.change)}</b>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card">
          <b style={{ display:'flex', alignItems:'center', gap: 6, color:'var(--red)' }}><TrendingDown size={16} /> الأكثر هبوطاً</b>
          {moves.fallers.length === 0 ? <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>لا يوجد</p> : (
            <div style={{ marginTop: 8 }}>
              {moves.fallers.map((r) => (
                <div key={r.id} style={{ display:'flex', justifyContent:'space-between', fontSize: 13, padding:'3px 0', borderBottom:'1px solid var(--line)' }}>
                  <span>{r.name}</span><b className="num" style={{ color:'var(--red)' }}>{money(r.change)}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* quiet customers */}
      {quiet.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <b>عملاء وقفوا الشراء ({quiet.length})</b>
          <p className="muted" style={{ fontSize: 12, margin:'2px 0 8px' }}>اشتروا في الفترة السابقة ومفيش شراء في الفترة دي — فرصة لمتابعتهم.</p>
          {quiet.map((q) => (
            <div key={q.id} style={{ display:'flex', justifyContent:'space-between', fontSize: 13, padding:'3px 0', borderBottom:'1px solid var(--line)' }}>
              <span>{q.name ||'—'}</span><span className="muted num">اشترى بـ {money(q.prevRev)} سابقاً</span>
            </div>
          ))}
        </div>
      )}

      <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
        المبيعات بعد الخصومات والمرتجعات وقبل الضريبة. مجمل الربح قبل المصروفات وبالتكلفة المسجّلة في المستند؛ تكلفة المرتجع قد تختلف عن تكلفة البيع الأصلي. متوسط الفاتورة يحسب فواتير البيع قبل طرح المرتجعات.
      </p>
    </>
  );
}
