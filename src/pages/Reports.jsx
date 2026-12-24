import { useMemo, useState } from'react';
import { NavLink } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, today } from'../db';
import { money, fmt, fmtDate, monthOf, canUser } from'../utils';
import { useAuth } from'../auth';
import { buildBusinessReport } from '../businessReport';
import { ReportKpis, BusinessNotes, SourceInvoices, reportMoney, reportPercent } from '../components/BusinessReport';
import { useProfitUnlocked, ProfitLockButton } from '../components/ProfitGate';

const TABS = [
  { id:'daily', label:'مبيعات يومية' },
  { id:'monthly', label:'مبيعات شهرية' },
  { id:'byItem', label:'أرباح الأصناف' },
  { id:'byCustomer', label:'أرباح العملاء' },
  { id:'top', label:'الأكثر مبيعاً' },
  { id:'moves', label:'حركة المخزون' },
  { id:'debts', label:'الديون والآجل' },
];

export default function Reports() {
  const { user, branches, activeBranch } = useAuth();
  const isAdmin = user.role ==='admin';
  const profitUnlocked = useProfitUnlocked();
  const canSeeProfit = canUser(user, 'viewProfit') && profitUnlocked;
  const [tab, setTab] = useState('daily');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [month, setMonth] = useState(monthOf(today()));
  const [branchFilter, setBranchFilter] = useState(isAdmin ?'all' : activeBranch);
  const matchBranch = (r) => branchFilter ==='all' || (r.branchId || 1) === Number(branchFilter);

  const inputs = useLiveQuery(async () => {
    const [invoices, expenses, payments, payslips] = await Promise.all([
      db.invoices.toArray(), db.expenses.toArray(), db.payments.toArray(), db.payslips.toArray(),
    ]);
    return { invoices, expenses, payments, payslips };
  }, [], null);
  const moves = useLiveQuery(() => db.stockMoves.orderBy('createdAt').reverse().limit(500).toArray(), [], []);
  const customers = useLiveQuery(() => db.customers.toArray(), [], []);

  const range = tab ==='monthly'
    ? { from: month +'-01', to: month +'-31' }
    : { from, to };

  const data = useMemo(() => inputs && buildBusinessReport({
    ...inputs, ...range, branchId: branchFilter === 'all' ? null : Number(branchFilter),
  }), [inputs, range.from, range.to, branchFilter]);
  const byItem = data?.items || [];
  const byCustomer = [...(data?.customers || [])].sort((a, b) => b.revenue - a.revenue);
  const debtors = customers.filter((c) => (c.balance || 0) > 0).sort((a, b) => b.balance - a.balance);

  return (
    <>
      <div className="page-head">
        <h1>التقارير</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canUser(user, 'viewProfit') && <ProfitLockButton />}
          {canSeeProfit && <NavLink to="/profit-reports" className="btn ghost" title="تحليل وهوامش الأرباح">تحليل الأرباح المفصل</NavLink>}
          {isAdmin && (
            <>
              <NavLink to="/report-builder" className="btn ghost" title="تخصيص وإنشاء تقارير">منشئ التقارير</NavLink>
              <NavLink to="/audit" className="btn ghost" title="سجل الرقابة والعمليات">سجل الرقابة</NavLink>
            </>
          )}
        </div>
      </div>

      <div className="list-tools">
        <select className="input" style={{ maxWidth: 200 }} value={tab} onChange={(e) => setTab(e.target.value)}>
          {TABS.filter(t => isAdmin || !['byItem', 'byCustomer'].includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
        {branches.length > 1 && (
          <select className="input" style={{ maxWidth: 170 }} value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} disabled={!isAdmin}>
            {isAdmin && <option value="all"> كل الفروع</option>}
            {branches.filter((b) => isAdmin || b.id === activeBranch).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {tab ==='monthly' ? (
          <input className="input" style={{ maxWidth: 170 }} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        ) : tab !=='moves' && tab !=='debts' ? (
          <>
            <input className="input" style={{ maxWidth: 170 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input className="input" style={{ maxWidth: 170 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        ) : null}
      </div>

      {!data && !['moves', 'debts'].includes(tab) && <p role="status">جاري احتساب التقرير…</p>}
      {data && (tab ==='daily' || tab ==='monthly') && (
        <>
          <ReportKpis report={data} canSeeProfit={canSeeProfit} />
          {canSeeProfit && <BusinessNotes report={data} />}
          <SourceInvoices docs={data.docs} canSeeProfit={canSeeProfit} />
        </>
      )}

      {data && isAdmin && tab ==='byItem' && (
        <ReportTable
          head={['الصنف أو الخدمة','صافي الكمية','صافي المبيعات',...(canSeeProfit ? ['التكلفة','مجمل الربح','هامش الربح'] : [])]}
          rows={[...byItem].sort((a, b) => canSeeProfit ? (b.profit ?? -Infinity) - (a.profit ?? -Infinity) : b.revenue-a.revenue).map((r) => [r.name, fmt(r.qty), money(r.revenue), ...(canSeeProfit ? [reportMoney(r.cost), reportMoney(r.profit), reportPercent(r.margin)] : [])])}
        />
      )}

      {data && isAdmin && tab ==='byCustomer' && (
        <ReportTable
          head={['العميل','بيع / مرتجع','صافي المبيعات',...(canSeeProfit ? ['مجمل الربح'] : [])]}
          rows={byCustomer.map((r) => [r.name, fmt(r.sales) + ' / ' + fmt(r.returns), money(r.revenue), ...(canSeeProfit ? [reportMoney(r.profit)] : [])])}
        />
      )}

      {data && tab ==='top' && (
        <ReportTable
          head={['#','الصنف','صافي الكمية','صافي المبيعات']}
          rows={byItem.filter(r => r.itemId != null && r.qty > 0).sort((a, b) => b.qty - a.qty).slice(0, 20).map((r, i) => [i + 1, r.name, fmt(r.qty), money(r.revenue)])}
        />
      )}

      {tab ==='moves' && (
        <ReportTable
          head={['الصنف','الحركة','الكمية','المرجع','التاريخ']}
          rows={moves.filter(matchBranch).map((m) => [m.itemName, m.direction ==='in' ?'دخل ⬇' :'خرج ⬆', fmt(m.qty), m.refNumber, fmtDate(m.createdAt)])}
        />
      )}

      {tab ==='debts' && (
        <>
          <div className="kpis">
            <div className="kpi tone-red">
              <div className="label">إجمالي الديون الآجلة</div>
              <div className="value">{money(debtors.reduce((s, c) => s + c.balance, 0))}</div>
              <div className="sub">{debtors.length} عميل</div>
            </div>
          </div>
          <ReportTable
            head={['العميل','الهاتف','المديونية']}
            rows={debtors.map((c) => [c.name, c.phone ||'—', money(c.balance)])}
          />
        </>
      )}
    </>
  );
}

function ReportTable({ head, rows }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0 ? (
            <tr><td colSpan={head.length} className="empty">لا توجد بيانات</td></tr>
          ) : rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={j > 0 ?'num' :''}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
