import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { db } from '../db';
import { combineReviewEvents, PRIMARY_REVIEW_KEY, reviewAccountKey } from '../operationReview';
import { fmtDate } from '../utils';

const tables = { invoices:'فاتورة', payments:'دفعة', expenses:'مصروف', items:'مخزون / صنف',
  stockMoves:'حركة مخزون', suppliers:'مورد', customers:'عميل', branches:'فرع',
  journalEntries:'قيد يدوي', cashCloses:'تقفيل اليومية', users:'مستخدم', deliveries:'توصيل' };
const ops = { add:'إضافة', update:'تعديل', delete:'حذف', cancel:'إلغاء', restore:'استرجاع', transfer:'تحويل' };
const types = { sale:'بيع', purchase:'شراء', sale_return:'مرتجع بيع', purchase_return:'مرتجع شراء' };
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
export default function OperationsReview() {
  const { user, branches } = useAuth();
  const key = PRIMARY_REVIEW_KEY + ':' + reviewAccountKey();
  const receiptKey = key + ':receipts';
  const [primary, setPrimary] = useState(() => read(key, false) === true);
  const [reviewed, setReviewed] = useState(() => read(receiptKey, {}));
  const [filter, setFilter] = useState('new');
  const [query, setQuery] = useState('');
  const data = useLiveQuery(async () => ({
    rows:await db.syncQueue.toArray(), audit:await db.auditLog.toArray(), users:await db.users.toArray(),
  }), []);
  const list = useMemo(() => data ? combineReviewEvents(data.rows,data.audit) : [], [data]);
  if (user?.role !== 'admin') return <p role="alert">المراجعة من حساب المدير فقط.</p>;
  const choosePrimary = () => { localStorage.setItem(key, JSON.stringify(true)); setPrimary(true); };
  const mark = id => {
    const next = { ...read(receiptKey, {}), [id]:new Date().toISOString() };
    localStorage.setItem(receiptKey, JSON.stringify(next)); setReviewed(next);
  };
  const selected = list.filter(e => (filter === 'all' || (filter === 'new' ? !reviewed[e.id] : Boolean(reviewed[e.id])))
    && (!query.trim() || String(e.details?.number || e.entityId || '').toLowerCase().includes(query.trim().toLowerCase())));
  const pendingCount = list.filter(e => !reviewed[e.id]).length;
  const recordedUsers = new Map((data?.users || []).map(u=>[u.id,u.name]));
  return <>
    <div className="page-head"><h1>مراجعة العمليات</h1></div>
    <p>المراجعة تحصل بعد التنفيذ. العملية لا تستنى موافقة، ومراجعتها هنا لا تغيّر الفاتورة أو الرصيد.</p>
    <p className="muted">نسخة اختبار: اختيار الجهاز وحالة المراجعة محفوظان على هذا الجهاز فقط. لا تدخل بيانات حقيقية.</p>
    {!primary ? <button className="btn" onClick={choosePrimary}>اختيار هذا الجهاز للمراجعة التجريبية</button> : <>
      <p role="status">بانتظار المراجعة: {pendingCount}</p>
      <div className="list-tools">
        <select className="input" aria-label="حالة المراجعة" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="new">بانتظار المراجعة</option><option value="done">تمت مراجعتها</option><option value="all">كل العمليات</option>
        </select>
        <input className="input" aria-label="رقم الفاتورة" placeholder="بحث برقم الفاتورة" value={query} onChange={e=>setQuery(e.target.value)} />
      </div>
      {!data ? <p>جاري تحميل العمليات…</p> : selected.length === 0 ? <p>لا توجد عمليات في هذا العرض.</p> : <div className="table-wrap"><table><thead><tr>
        <th>العملية</th><th>الموظف والجهاز</th><th>الفرع والوقت</th><th>الحالة</th>
      </tr></thead><tbody>{selected.map(event => <tr key={event.id}>
        <td><b>{ops[event.action] || event.action} {types[event.details?.type] || tables[event.entityType] || event.entityType}</b>
          {event.entityType === 'invoices' && event.entityId != null && <><br/><Link to={'/invoices/'+event.entityId}>{event.details?.number || 'عرض الفاتورة'}</Link></>}
          {event.details?.total != null && <><br/>الإجمالي: {event.details.total}{event.details.before?.total != null && <> (كان {event.details.before.total})</>}</>}
          {event.details?.lineCount != null && <details><summary>بنود الفاتورة ({event.details.lineCount})</summary>
            <ul>{event.details.lines.map((line,i)=><li key={i}>صنف {line.itemId || 'خدمة'}: كمية {line.qty ?? '—'}، سعر {line.price ?? '—'}</li>)}</ul></details>}
        </td>
        <td>{event.userName || recordedUsers.get(event.userId) || 'غير محدد'}<br/>جهاز {event.device || 'غير محدد'}</td>
        <td>{branches.find(b=>b.id===event.branchId)?.name || String(event.branchId)}<br/>{fmtDate(event.createdAt)}</td>
        <td>{event.localOnly && <div className="muted">محفوظ هنا؛ الرفع مش مؤكّد</div>}
          {event.conflict === 'server_archive' && <div role="alert">التعديل لم يُرفع: السجل مؤرشف. نسخته محفوظة للمراجعة.</div>}
          {reviewed[event.id] ? <span>تمت المراجعة</span> : <button className="btn ghost" onClick={()=>mark(event.id)}>تمت المراجعة</button>}
        </td>
      </tr>)}</tbody></table></div>}
    </>}
  </>;
}
