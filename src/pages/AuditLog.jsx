import { Icon } from'../components/Icon';
import { useMemo, useState } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { db } from'../db';
import { useAuth } from'../auth';
import { fmtDate } from'../utils';

const ACTION_LABELS = {
  create: { label:'إنشاء', color:'var(--green)' },
  update: { label:'تعديل', color:'var(--amber)' },
  cancel: { label:'إلغاء', color:'var(--red)' },
  restore: { label:'استرجاع', color:'var(--green)' },
  reviewed: { label:'مراجعة', color:'var(--primary)' },
  delete: { label:'حذف', color:'var(--red)' },
  payment: { label:'دفعة', color:'var(--primary)' },
};

const ENTITY_LABELS = {
  invoice:'فاتورة',
  item:'صنف',
  customer:'عميل',
  supplier:'مورد',
  expense:'مصروف',
  employee:'موظف',
  user:'مستخدم',
};

// Audit detail UI is not a profit report. Never expose internal unit costs
// or credentials through the generic detail viewer (including its search).
const auditText = details => typeof details === 'string' ? details : JSON.stringify(details,
  (key, value) => /^(cost|costPrice|profit|pin|password|opPassword|token)$/i.test(key) ? undefined : value, 2);
export default function AuditLog() {
  const { user, branches = [] } = useAuth();
  const admin = user?.role === 'admin';
  const logs = useLiveQuery(() => admin ? db.auditLog.orderBy('createdAt').reverse().toArray() : [], [admin], []);
  const [q, setQ] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');

  const filtered = useMemo(() => {
    let l = logs || [];
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((r) =>
      (r.userName ||'').toLowerCase().includes(t) ||
      (r.entityType ||'').includes(t) ||
      (r.action ||'').includes(t) ||
      (auditText(r.details || '') || '').toLowerCase().includes(t)
    );
    if (entityFilter) l = l.filter((r) => r.entityType === entityFilter);
    if (actionFilter) l = l.filter((r) => r.action === actionFilter);
    return l;
  }, [logs, q, entityFilter, actionFilter]);

  const entities = useMemo(() => [...new Set((logs || []).map((r) => r.entityType))].filter(Boolean), [logs]);

  if (!admin) return <p role="alert">سجل النشاطات من حساب المدير فقط.</p>;
  return (
    <>
      <div className="page-head">
        <h1>سجل النشاطات <span className="muted" style={{ fontSize: 14 }}>({logs?.length || 0})</span></h1>
      </div>

      <div className="list-tools">
        <input className="input" placeholder="بحث..." value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" style={{ maxWidth: 140 }} value={entityFilter} onChange={(e) => setEntityFilter(e.target.value)}>
          <option value="">كل الأنواع</option>
          {entities.map((e) => <option key={e} value={e}>{ENTITY_LABELS[e] || e}</option>)}
        </select>
        <select className="input" style={{ maxWidth: 140 }} value={actionFilter} onChange={(e) => setActionFilter(e.target.value)}>
          <option value="">كل العمليات</option>
          {Object.entries(ACTION_LABELS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty"><div className="big-ico" style={{ display:'flex', justifyContent:'center' }}><Icon name="History" size={40} color="var(--ink-soft)" strokeWidth={1.5} /></div><p>لا توجد نشاطات بعد</p></div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>التاريخ</th><th>العملية</th><th>النوع</th><th>المستخدم والجهاز</th><th>الفرع</th><th>التفاصيل</th></tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const act = ACTION_LABELS[r.action] || { label: r.action, color:'var(--text)' };
                return (
                  <tr key={r.id}>
                    <td className="muted" style={{ whiteSpace:'nowrap' }}>{fmtDate(r.createdAt)}</td>
                    <td><span className="badge" style={{ background: act.color, color:'#fff' }}>{act.label}</span></td>
                    <td>{ENTITY_LABELS[r.entityType] || r.entityType} {r.entityId ? <span className="muted">#{r.entityId}</span> :''}</td>
                    <td>{r.userName ||'—'}<br/><small>جهاز {r.device || '—'}</small></td>
                    <td>{r.branchId == null ? '—' : branches.find(b=>b.id===r.branchId)?.name || r.branchId}</td>
                    <td className="muted" style={{ fontSize: 12, maxWidth: 320 }}>
                      {r.details && typeof r.details !== 'string'
                        ? <details><summary>{r.details.reason || 'عرض تفاصيل العملية'}</summary>
                          <pre style={{ whiteSpace:'pre-wrap', overflowWrap:'anywhere', maxHeight:320, overflow:'auto' }}>{auditText(r.details)}</pre>
                        </details> : r.details || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
