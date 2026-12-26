import { Link } from 'react-router-dom';
import { CHANNELS, saleChannel } from '../businessReport';
import { fmt, fmtDay, money } from '../utils';
import { useProfitUnlocked } from './ProfitGate';

export const reportMoney = value => value == null ? '—' : money(value);
export const reportPercent = value => value == null ? '—' : fmt(Math.round(value * 10) / 10) + '%';

export function BusinessNotes({ report, channel = 'all' }) {
  return <div className="muted" style={{ fontSize: 12, margin: '8px 0 12px' }}>
    <p>المبيعات بعد الخصم والمرتجعات وقبل الضريبة. التكلفة كما سُجّلت في كل مستند، وقد تختلف تكلفة المرتجع عن تكلفة البيع الأصلي.</p>
    {channel === 'all'
      ? <p>الربح التشغيلي هنا بعد المصروفات والرواتب المسجّلة فقط، وليس صافي الربح المحاسبي النهائي.</p>
      : <p>التحصيلات المنفصلة والمصروفات العامة غير موزّعة على قنوات البيع.</p>}
    {report.missingCost > 0 && <p role="status">تكلفة غير مكتملة في {fmt(report.missingCost)} فاتورة أو مرتجع؛ الربح المتأثر غير معروض.</p>}
    {report.unclassified > 0 && <p>{fmt(report.unclassified)} فاتورة أو مرتجع غير مصنّف؛ الفواتير القديمة لا تُنسب للجملة أو القطاعي بالتخمين.</p>}
  </div>;
}

const Metric = ({ label, value, detail, tone = '' }) => <div className={'kpi ' + tone}>
  <div className="label">{label}</div><div className="value num">{reportMoney(value)}</div>
  {detail && <div className="sub">{detail}</div>}
</div>;

export function ReportKpis({ report, channel = 'all', canSeeProfit: allowed = true }) {
  const profitUnlocked = useProfitUnlocked();
  const canSeeProfit = allowed && profitUnlocked;
  return <div className="kpis">
    <Metric label="صافي المبيعات قبل الضريبة" value={report.revenue}
      detail={fmt(report.sales.length) + ' بيع · ' + fmt(report.returns.length) + ' مرتجع'} />
    {canSeeProfit && <>
      <Metric label="تكلفة المبيعات بعد المرتجعات" value={report.cost} />
      <Metric label="مجمل الربح" value={report.grossProfit} tone="tone-green" />
    </>}
    {canSeeProfit && channel === 'all' && <>
      <Metric label="المصروفات والرواتب المسجّلة" value={report.expenseTotal} tone="tone-red" />
      <Metric label="ربح التشغيل المسجّل" value={report.operatingProfit} tone="tone-accent" />
      <Metric label="المتحصّل من العملاء" value={report.cashIn} detail="مدفوعات الفواتير + تحصيل الديون، قبل أي ردّ أو صرف. ليس رصيد الدرج" />
    </>}
  </div>;
}

export function SourceInvoices({ docs, canSeeProfit: allowed = true }) {
  const profitUnlocked = useProfitUnlocked();
  const canSeeProfit = allowed && profitUnlocked;
  return <div className="table-wrap"><table>
    <thead><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>القناة</th><th>المبيعات قبل الضريبة</th>
      {canSeeProfit && <th>مجمل الربح</th>}</tr></thead>
    <tbody>{docs.map(d => {
      const i = d.invoice;
      return <tr key={i.id}>
        <td><Link to={'/invoices/' + i.id}>{i.number || i.id}</Link> {d.sign < 0 && <span className="badge amber">مرتجع</span>}</td>
        <td>{fmtDay(i.day)}</td><td>{i.partyName || '—'}</td><td>{CHANNELS[saleChannel(i)]}</td>
        <td className="num">{reportMoney(d.revenue)}</td>{canSeeProfit && <td className="num">{reportMoney(d.profit)}</td>}
      </tr>;
    })}</tbody>
  </table>{docs.length === 0 && <p className="empty">لا توجد فواتير بيع أو مرتجعات في الفترة.</p>}</div>;
}

export function CustomerCollections({ report, initiallyOpen = false }) {
  return <details className="card" id="collections" open={initiallyOpen || undefined} style={{ marginTop: 12 }}>
    <summary>تفاصيل المبالغ المتحصّلة من العملاء</summary>
    <p className="muted">مدفوعات الفواتير: {reportMoney(report.paidSales)} · تحصيلات مسجّلة منفصلة: {reportMoney(report.collectedPayments)}</p>
    <p className="muted">قبل أي ردّ أو صرف، ولا يمثل رصيد الدرج أو وسيلة دفع بعينها.</p>
    <div className="table-wrap"><table>
      <thead><tr><th>المصدر</th><th>التاريخ</th><th>العميل</th><th>المبلغ المسجّل</th></tr></thead>
      <tbody>
        {report.sales.filter(d => Number(d.invoice.paid) > 0).map(({ invoice: i }) => <tr key={'sale-' + i.id}>
          <td><Link to={'/invoices/' + i.id}>{i.number || i.id}</Link></td><td>{fmtDay(i.day)}</td>
          <td>{i.partyName || '—'}</td><td className="num">{reportMoney(Number(i.paid))}</td></tr>)}
        {report.customerPayments.map(p => <tr key={'payment-' + p.id}><td>تحصيل منفصل</td>
          <td>{fmtDay(p.day)}</td><td>{p.partyName || '—'}</td><td className="num">{p.amount == null ? '—' : reportMoney(Number(p.amount))}</td></tr>)}
      </tbody>
    </table></div>
  </details>;
}
