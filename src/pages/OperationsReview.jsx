import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { db, recordOperationReviewed } from '../db';
import { combineReviewEvents, PRIMARY_REVIEW_KEY, reviewAccountKey, reviewReceipts, isEventReviewed } from '../operationReview';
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
  const [legacyReviewed] = useState(() => read(receiptKey, {}));
  const [reviewError, setReviewError] = useState('');
  const [filter, setFilter] = useState('new');
  const [query, setQuery] = useState('');
  const data = useLiveQuery(async () => ({
    rows:await db.syncQueue.toArray(), audit:await db.auditLog.toArray(), users:await db.users.toArray(),
  }), []);
  const list = useMemo(() => data ? combineReviewEvents(data.rows,data.audit) : [], [data]);
  const receipts = useMemo(() => reviewReceipts(data?.audit || []), [data]);
  const reviewed = e => isEventReviewed(e, receipts);
  if (user?.role !== 'admin') return <p role="alert">المراجعة من حساب المدير فقط.</p>;
  const choosePrimary = () => { localStorage.setItem(key, JSON.stringify(true)); setPrimary(true); };
  const mark = async event => {
    setReviewError('');
    try { await recordOperationReviewed(event.id, user, event.conflict || null); }
    catch (error) { setReviewError(error?.message || 'تعذّر حفظ المراجعة.'); }
  };
  const selected = list.filter(e => (filter === 'all' || (filter === 'new' ? !reviewed(e) : reviewed(e)))
    && (!query.trim() || String(e.details?.number || e.entityId || '').toLowerCase().includes(query.trim().toLowerCase())));
  const pendingCount = list.filter(e => !reviewed(e)).length;
  const recordedUsers = new Map((data?.users || []).map(u=>[u.id,u.name]));
  return <>
    <div className="page-head"><h1>مراجعة العمليات</h1></div>
    <p>المبيعات العادية لا تستنى مراجعة. تعديل أو إلغاء فاتورة مُرحّلة يحتاج اعتماد المدير قبل التنفيذ. المراجعة هنا لا تغيّر الفاتورة أو الرصيد.</p>
    <p className="muted">اختيار جهاز المراجعة محلي. إثبات المراجعة يُحفظ في سجل النشاطات ويُرسل مع المزامنة. حماية التعديلات على السيرفر والتحقق من هوية كل موظف لم يُعتمدا بعد؛ جرب على بيانات اختبار فقط.</p>
    {!primary ? <button className="btn" onClick={choosePrimary}>اختيار هذا الجهاز للمراجعة التجريبية</button> : <>
      <p role="status">بانتظار المراجعة: {pendingCount}</p>
      {reviewError && <p role="alert">{reviewError}</p>}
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
          {event.details?.reason && <><br/>السبب: {event.details.reason}</>}
          {event.details?.approval?.managerName && <><br/>اعتماد: {event.details.approval.managerName} · {fmtDate(event.details.approval.approvedAt)}</>}
          {event.details?.lineCount != null && <details><summary>بنود الفاتورة بعد العملية ({event.details.lineCount})</summary>
            <ul>{event.details.lines.map((line,i)=><li key={i}>صنف {line.itemId || 'خدمة'}: كمية {line.qty ?? '—'}، سعر {line.price ?? '—'}</li>)}</ul>
            {event.details.lineCount > event.details.lines.length && <p className="muted">معاينة أول ٤٠ بندًا؛ التفاصيل الكاملة للتعديلات في سجل النشاطات.</p>}</details>}
          {event.details?.before?.lines && <details><summary>بنود قبل العملية ({event.details.before.lineCount})</summary>
            <ul>{event.details.before.lines.map((line,i)=><li key={i}>صنف {line.itemId || 'خدمة'}: كمية {line.qty ?? '—'}، سعر {line.price ?? '—'}</li>)}</ul></details>}
        </td>
        <td>{event.userName || recordedUsers.get(event.userId) || 'غير محدد'}<br/>جهاز {event.device || 'غير محدد'}</td>
        <td>{branches.find(b=>b.id===event.branchId)?.name || String(event.branchId)}<br/>{fmtDate(event.createdAt)}</td>
        <td>{event.localOnly && <div className="muted">محفوظ هنا؛ الرفع مش مؤكّد</div>}
          {event.conflict === 'server_archive' && <div role="alert">التعديل لم يُرفع: السجل مؤرشف. نسخته محفوظة للمراجعة.</div>}
          {reviewed(event) ? <span>تمت المراجعة<br/>{receipts.filter(r => r.operationId === event.id && (r.observedConflict || null) === (event.conflict || null)).map(r =>
            <small key={r.id}>{r.userName} · {fmtDate(r.createdAt)}{data.rows.some(q => q.table === 'auditLog' && q.payload?.id === r.id && q.synced === 0) ? ' — بانتظار الرفع' : ''}<br/></small>
          )}</span> : <>{legacyReviewed[event.id] && <small>مراجعة محلية قديمة؛ سجّل اعتماد المراجعة للحفظ بالمزامنة.</small>}<button className="btn ghost" onClick={()=>mark(event)}>تمت المراجعة</button></>}
        </td>
      </tr>)}</tbody></table></div>}
    </>}
  </>;
}
