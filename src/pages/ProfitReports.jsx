import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, today } from '../db';
import { fmt } from '../utils';
import { useAuth } from '../auth';
import { isProfitUnlocked } from '../profitGate';
import { Modal } from '../components/UI';
import { addDays } from '../analytics';
import { buildBusinessReport, CHANNELS } from '../businessReport';
import { BusinessNotes, ReportKpis, SourceInvoices, CustomerCollections, reportMoney, reportPercent } from '../components/BusinessReport';
import { useProfitUnlocked, ProfitGate, ProfitLockButton } from '../components/ProfitGate';

const dateParam = (value, fallback) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return fallback;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10)===value ? value : fallback;
};
const TABS = { item: 'حسب الصنف', customer: 'حسب العميل', docs: 'الفواتير والمرتجعات' };
const csvCell = cell => {
  // Escape Excel spreadsheet formulas for text originating from customer/item names.
  const value = cell == null ? '' : String(cell);
  const safe = typeof cell === 'string' && /^[\s]*[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
};

export default function ProfitReports() {
  const { activeBranch, user } = useAuth();
  const [params] = useSearchParams();
  const [from, setFrom] = useState(() => params.get('period') === 'today' ? today() : dateParam(params.get('from'),addDays(today(), -29)));
  const [to, setTo] = useState(()=>dateParam(params.get('to'),today()));
  const [tab, setTab] = useState(() => (params.get('period') === 'today' || params.get('view') === 'docs') ? 'docs' : 'item');
  const [channel, setChannel] = useState('all');
  const [source, setSource] = useState(null);
  const [priceItem, setPriceItem] = useState(null);
  const profitUnlocked = useProfitUnlocked();
  const allowed = user?.role === 'admin';
  const inputs = useLiveQuery(async () => {
    if (!allowed) return null;
    const [invoices, expenses, payslips, payments] = await Promise.all([
      db.invoices.toArray(), db.expenses.toArray(), db.payslips.toArray(), db.payments.toArray(),
    ]);
    return { invoices, expenses, payslips, payments };
  }, [allowed], null);
  const data = useMemo(() => inputs && buildBusinessReport({ ...inputs, from, to, branchId: activeBranch, channel }),
    [inputs, from, to, activeBranch, channel]);
  if (!allowed) return <div className="card empty">التقرير يحتاج صلاحية «عرض الربح».</div>;
  if (!profitUnlocked && tab !== 'docs') return <ProfitGate message="تقرير الأرباح مخفي — أدخل كلمة سر الأرباح عشان يظهر." />;
  const rows = data ? [...(tab === 'item' ? data.items : data.customers)]
    .sort((a, b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity) || b.revenue - a.revenue) : [];
  const sources = !source || !data ? data?.docs : data.docs.filter(d => source.type === 'item'
    ? d.lines.some(l => (l.itemId ?? 'other:' + l.name) === source.id)
    : (d.invoice.partyId ?? 'cash') === source.id);
  const headers = tab === 'item'
    ? ['الصنف أو الخدمة', 'صافي الكمية (الوحدة الأساسية)', 'متوسط سعر البيع', 'صافي المبيعات', 'التكلفة', 'مجمل الربح', 'هامش الربح']
    : ['العميل', 'بيع / مرتجع', 'صافي المبيعات', 'التكلفة', 'مجمل الربح', 'هامش الربح'];
  const exportCsv = () => {
    if (!isProfitUnlocked(user)) return;
    const csvRows = rows.map(r => [r.name, tab === 'item' ? r.qty : r.sales + ' / ' + r.returns,
      ...(tab === 'item' ? [r.avgPrice] : []), r.revenue, r.cost, r.profit, r.margin == null ? null : Number(r.margin.toFixed(2))]);
    const csv = [headers, ...csvRows].map(row => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: 'ارباح-' + tab + '-' + from + '_' + to + '.csv' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  return <>
    <div className="page-head"><h1>تقارير الأرباح</h1><ProfitLockButton /></div>
    <div className="list-tools" style={{ marginBottom: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <label className="field" style={{ margin: 0 }}>من
        <input className="input" type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
      <label className="field" style={{ margin: 0 }}>إلى
        <input className="input" type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
      <label className="field" style={{ margin: 0 }}>قناة البيع
        <select className="input" value={channel} onChange={e => { setChannel(e.target.value); setSource(null); }}>
          {Object.entries(CHANNELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {tab !== 'docs' && <button className="btn ghost" disabled={!rows.length} onClick={exportCsv}>تصدير CSV</button>}
    </div>
    {!data ? <p role="status">جاري احتساب التقرير…</p> : <>
      <ReportKpis report={data} channel={channel} />
      {profitUnlocked && <BusinessNotes report={data} channel={channel} />}
      <div className="tabs" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '12px 0' }}>
        {Object.entries(TABS).filter(([key])=>profitUnlocked || key === 'docs').map(([key, label]) => <button key={key} aria-pressed={tab === key}
          className={'btn ' + (tab === key ? '' : 'ghost')} onClick={() => { setTab(key); setSource(null); }}>{label}</button>)}
      </div>
      {tab === 'docs' ? <>
        {source && <p>فواتير: <b>{source.name}</b> <button className="btn ghost sm" onClick={() => setSource(null)}>إظهار الكل</button></p>}
        <SourceInvoices docs={sources} />
      </> : <div className="table-wrap"><table>
        <thead><tr>{headers.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}>
          <td><button className="btn ghost sm" title="عرض الفواتير المرتبطة" onClick={() => {
            setSource({ type: tab, id: r.id, name: r.name }); setTab('docs');
          }}>{r.name}</button></td><td className="num">{tab === 'item' ? fmt(r.qty) : fmt(r.sales) + ' / ' + fmt(r.returns)}</td>
          {tab === 'item' && <td className="num">{r.avgPrice == null ? '—' : <button className="btn ghost sm"
            title="عرض سعر البيع في كل يوم" onClick={() => setPriceItem(r)}>{reportMoney(r.avgPrice)}</button>}</td>}
          <td className="num">{reportMoney(r.revenue)}</td><td className="num">{reportMoney(r.cost)}</td>
          <td className="num">{reportMoney(r.profit)}</td><td className="num">{reportPercent(r.margin)}</td>
        </tr>)}</tbody>
      </table>{!rows.length && <p className="empty">لا توجد مبيعات أو مرتجعات في هذه الفترة.</p>}</div>}
      {priceItem && <Modal title={'أسعار بيع: ' + priceItem.name} onClose={() => setPriceItem(null)}>
        <p className="muted">كل سطر في الفاتورة محفوظ لوحده. السعر هنا للوحدة الأساسية قبل الخصم، والمتوسط مرجّح بالكمية.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>اليوم</th><th>سعر الوحدة</th><th>الكمية</th><th>الفواتير</th></tr></thead>
          <tbody>{priceItem.priceHistory.map(h => <tr key={h.day + '|' + h.price}>
            <td>{h.day}</td><td className="num">{reportMoney(h.price)}</td><td className="num">{fmt(h.qty)}</td>
            <td>{h.numbers.join('، ')}</td></tr>)}</tbody>
          <tfoot><tr><th>المتوسط</th><th className="num">{reportMoney(priceItem.avgPrice)}</th>
            <th className="num">{fmt(priceItem.priceHistory.reduce((t, h) => t + h.qty, 0))}</th><th /></tr></tfoot>
        </table></div>
        <div style={{ marginTop: 12 }}><button className="btn ghost" onClick={() => setPriceItem(null)}>إغلاق</button></div>
      </Modal>}
      {channel === 'all' && <CustomerCollections report={data} initiallyOpen={params.get('view') === 'collections'} />}
    </>}
  </>;
}
