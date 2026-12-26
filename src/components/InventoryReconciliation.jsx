import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, today, DEFAULT_BRANCH_ID } from '../db';
import { canUser, fmt, money } from '../utils';
import { useAuth } from '../auth';
import { reconcileInventory } from '../inventoryReconciliation';

const refLabels = {
  opening: 'رصيد افتتاحي', invoice: 'فاتورة', return: 'مرتجع',
  cancel: 'إلغاء', restore: 'استرجاع', invoice_edit: 'تعديل فاتورة',
  invoice_edit_reverse: 'عكس تعديل', adjust: 'جرد', damage: 'هالك',
  landed: 'تكاليف إضافية', manual: 'قيد يدوي',
};
const invoiceRefs = new Set(['invoice', 'return', 'cancel', 'restore', 'invoice_edit', 'invoice_edit_reverse']);
const PAGE_SIZE = 50;
const showMoney = value => value == null ? 'غير متاح' : money(value);

function JournalRows({ rows, branchName, label, invoiceRefsById, allowInvoiceLink }) {
  const [requestedPage, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(requestedPage, pageCount - 1);
  return <section style={{ marginTop: 14 }}>
    <h4>{label} ({fmt(rows.length)})</h4>
    {rows.length === 0 ? <p className="muted">لا توجد قيود محملة في هذا النطاق.</p> :
      <div className="table-wrap">
        <table>
          <thead><tr><th>تاريخ القيد</th><th>القيد</th><th>الفرع</th><th>البيان والمرجع</th><th>مدين</th><th>دائن</th><th>الرصيد المتراكم</th></tr></thead>
          <tbody>
            {rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r, i) => {
              const e = r.entry;
              const source = invoiceRefsById.get(String(e.refId));
              const verifiedLink = allowInvoiceLink && invoiceRefs.has(e.refType) && source &&
                e.refNumber && source.number === e.refNumber && String(source.branchId || DEFAULT_BRANCH_ID) === String(r.branchId);
              return <tr key={e.id ?? `${e.number}-${i}`}>
                <td>{r.day}</td><td>{e.number || '—'}</td>
                <td>{branchName(r.branchId)} {r.legacyBranch && <small className="muted">(افتراضي)</small>}</td>
                <td>
                  <div>{e.description || '—'}</div>
                  <small className="muted">
                    {refLabels[e.refType] || e.refType || 'غير محدد'}
                    {' · '}
                    {verifiedLink ?
                      <Link to={`/invoices/${encodeURIComponent(String(e.refId))}`}>{e.refNumber}</Link> :
                      (e.refNumber || (e.refId != null ? String(e.refId) : '—'))}
                  </small>
                </td>
                <td className="num">{money(r.debit)}</td>
                <td className="num">{money(r.credit)}</td>
                <td className="num" style={{ fontWeight: 700 }}>{money(r.running)}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
    {pageCount > 1 && <div className="list-tools" style={{ marginTop: 8 }}>
      <button className="btn ghost sm" disabled={page === 0} onClick={() => setPage(page - 1)}>السابق</button>
      <span>{fmt(page + 1)} / {fmt(pageCount)}</span>
      <button className="btn ghost sm" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>التالي</button>
    </div>}
  </section>;
}

function IssueItems({ title, rows }) {
  if (rows.length === 0) return null;
  return <details style={{ margin: '8px 0' }}>
    <summary>{title}: {fmt(rows.length)}</summary>
    <ul>
      {rows.slice(0, 20).map((r, i) => <li key={r.id ?? i}>
        {r.name}
        {' · '}رصيد {Number.isFinite(r.qty) ? fmt(r.qty) : 'غير صالح'}
      </li>)}
    </ul>
    {rows.length > 20 && <p className="muted">معروض أول 20 صنفًا؛ راجع الباقي من صفحة الأصناف.</p>}
  </details>;
}

export default function InventoryReconciliation() {
  const { user, activeBranch, branches = [] } = useAuth();
  const currentDay = today();
  const allowed = canUser(user, 'accounting') && canUser(user, 'viewCost');
  const isAdmin = user?.role === 'admin';
  const [chosenBranch, setBranch] = useState(String(activeBranch || DEFAULT_BRANCH_ID));
  const [from, setFrom] = useState(currentDay.slice(0, 7) + '-01');
  const [to, setTo] = useState(currentDay);
  // A nonadmin permitted to reconcile may never choose another branch.
  const branchId = isAdmin ? (chosenBranch === 'all' ? null : chosenBranch) : String(user?.branchId || activeBranch || DEFAULT_BRANCH_ID);

  // One read-only local transaction, so the snapshot is not assembled from
  // separate live queries that may reflect different writes.
  const snapshot = useLiveQuery(async () => {
    if (!allowed) return null;
    try {
      return await db.transaction('r', [db.accounts, db.items, db.journalEntries, db.stockMoves, db.invoices], async () => {
        const [accounts, items, entries, stockMoves] = await Promise.all([
          db.accounts.toArray(), db.items.toArray(), db.journalEntries.toArray(), db.stockMoves.toArray(),
        ]);
        // Check actual source identity (id, human invoice number and branch)
        // rather than navigating to a different invoice if a reference is stale.
        const refIds = [...new Set(entries.filter(e => invoiceRefs.has(e.refType) &&
          ((typeof e.refId === 'number' && Number.isFinite(e.refId)) ||
            (typeof e.refId === 'string' && e.refId !== ''))).map(e => e.refId))];
        const referenced = refIds.length ? await db.invoices.bulkGet(refIds) : [];
        const invoiceRefsById = new Map(referenced.filter(Boolean).map(i => [String(i.id), {
          number: i.number, branchId: i.branchId,
        }]));
        return { accounts, items, entries, stockMoves, invoiceRefsById };
      });
    } catch {
      return { error: true };
    }
  }, [allowed], undefined);
  const result = useMemo(() => snapshot && !snapshot.error ? reconcileInventory({
    ...snapshot, branchId, from, to, currentDay, defaultBranchId: DEFAULT_BRANCH_ID,
  }) : null, [snapshot, branchId, from, to, currentDay]);

  if (!allowed) return <div className="card empty">مطابقة المخزون تحتاج صلاحية المحاسبة وعرض التكلفة.</div>;

  const branchName = id => branches.find(b => String(b.id) === String(id))?.name ||
    (String(id) === String(DEFAULT_BRANCH_ID) ? 'الفرع الرئيسي' : `فرع ${id}`);
  const scopeLabel = branchId == null ? 'كل الفروع (حسب البيانات المحملة)' : branchName(branchId);
  const ledger = result?.ledger;
  const rangeKey = `${branchId}-${from}-${to}`;
  const branchOptions = new Map([[String(activeBranch || DEFAULT_BRANCH_ID), branchName(activeBranch || DEFAULT_BRANCH_ID)],
    ...branches.map(b => [String(b.id), b.name])]);
  if (chosenBranch !== 'all' && !branchOptions.has(chosenBranch)) branchOptions.set(chosenBranch, branchName(chosenBranch));

  return <div className="card" data-testid="inventory-reconciliation">
    <h3 style={{ marginTop: 0 }}>مطابقة المخزون مع حساب الأستاذ</h3>
    <p className="muted">تقرير تشخيصي للقراءة فقط؛ لا يسجل قيدًا ولا يعدل تكلفة أو رصيدًا.</p>
    <div className="list-tools" style={{ flexWrap: 'wrap' }}>
      {isAdmin ? <label>الفرع{' '}
        <select className="input" aria-label="فرع المطابقة" value={chosenBranch} onChange={e => setBranch(e.target.value)}>
          {[...branchOptions].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          <option value="all">كل الفروع</option>
        </select>
      </label> : <span>{scopeLabel}</span>}
      <label>من{' '}<input className="input" aria-label="تاريخ بداية المطابقة" type="date" max={currentDay} value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى{' '}<input className="input" aria-label="تاريخ نهاية المطابقة" type="date" max={currentDay} value={to} onChange={e => setTo(e.target.value)} /></label>
    </div>
    {snapshot === undefined && <p role="status">جاري قراءة البيانات المحلية...</p>}
    {snapshot?.error && <p role="alert">تعذر قراءة البيانات المحلية؛ لا يمكن المطابقة الآن.</p>}
    {result?.status === 'invalidDate' && <p role="alert">اختر فترة صحيحة، لا تتجاوز اليوم.</p>}
    {result?.status === 'invalidAccount' && <p role="alert">
      حساب المخزون النظامي (دور inventory) غير متاح بشكل محدد. راجع دليل الحسابات قبل الاعتماد على المطابقة.
    </p>}
    {ledger && <>
      <p className="muted">النطاق: {scopeLabel} · {ledger.from} إلى {ledger.to} · حساب {ledger.account.code} — {ledger.account.name}</p>
      <div className="totals">
        <div className="trow"><span>رصيد حساب المخزون قبل بداية الفترة</span><span className="num" data-testid="inventory-opening">{money(ledger.openingBalance)}</span></div>
        <div className="trow"><span>حركة مدينة خلال الفترة</span><span className="num">{money(ledger.periodDebit)}</span></div>
        <div className="trow"><span>حركة دائنة خلال الفترة</span><span className="num">{money(ledger.periodCredit)}</span></div>
        <div className="trow"><span>صافي حركة الفترة</span><span className="num" data-testid="inventory-movement">{money(ledger.periodMovement)}</span></div>
        <div className="trow grand"><span>رصيد حساب الأستاذ حتى تاريخ النهاية</span><span className="num" data-testid="inventory-ledger-closing">{money(ledger.closingBalance)}</span></div>
        <div className="trow">
          <span>قيمة المخزون الحالية (الكمية × تكلفة الصنف الحالية)</span>
          <span className="num" data-testid="inventory-current">{showMoney(result.current?.value)}</span>
        </div>
        <div className="trow grand">
          <span>فرق استرشادي (قيمة المخزون − رصيد الأستاذ)</span>
          <span className="num" data-testid="inventory-gap">{showMoney(result.delta)}</span>
        </div>
      </div>
      {result.historical && <p role="alert">
        لا توجد في البيانات الحالية لقطات تقييم تاريخية موثوقة لكل فرع. قيمة المخزون والفرق غير متاحين عند نهاية يوم سابق؛ رصيد الأستاذ التاريخي معروض فقط.
      </p>}
      <p className="muted">
        أسس المطابقة: قيمة المخزون هي نفس أساس الرئيسية بالنسبة للفرع (الكميات الحالية × تكلفة الصنف الحالية)،
        وليست تكلفة تاريخية أو جردًا فعليًا. قيود الأستاذ تحتفظ بمبالغ الترحيل وقت العملية، ومشتريات المخزون تُرحّل بالإجمالي ناقص الضريبة.
        البيانات من هذا الجهاز وقد توجد عمليات لم تتزامن. ظهور فرق لا يثبت خسارة أو عجزًا نقديًا، وحتى الفرق صفر لا يثبت اكتمال القيود.
      </p>

      <h4>نقاط للتحقق من الفرق (ليست أسبابًا مؤكدة)</h4>
      <ul>
        <li>القيود الافتتاحية حتى النهاية: {fmt(ledger.explicitOpeningCount)}، صافيها {money(ledger.explicitOpeningAmount)} (مدرجة بالفعل في رصيد الأستاذ).</li>
        {ledger.explicitOpeningCount === 0 && <li>لا يوجد قيد افتتاحي للمخزون في النطاق حتى النهاية؛ راجع مصدر أرصدة البداية قبل أي تسوية.</li>}
        {result.transferMoveCount > 0 && branchId != null &&
          <li>{fmt(result.transferMoveCount)} حركة تحويل مخزون مسجلة حتى النهاية في هذا الفرع. راجع أثر التحويلات على حساب الأستاذ بالفرع؛ التحويل الكمي قد لا يصحبه قيد فرعي.</li>}
        {ledger.quality.legacyBranch > 0 && <li>{fmt(ledger.quality.legacyBranch)} قيد بلا فرع صريح: نُسب للفرع الرئيسي وفق قاعدة البيانات القديمة.</li>}
        {ledger.quality.legacyStatus > 0 && <li>{fmt(ledger.quality.legacyStatus)} قيد قديم بلا حالة ترحيل؛ مُدرج استرشاديًا ويحتاج تحققًا.</li>}
        {ledger.quality.excludedStatus > 0 && <li>{fmt(ledger.quality.excludedStatus)} قيد غير مرحّل استُبعد من الرصيد.</li>}
        {ledger.quality.invalidEntry > 0 && <li role="alert">{fmt(ledger.quality.invalidEntry)} قيد ذو تاريخ أو مبلغ غير صالح استُبعد؛ رصيد الأستاذ جزئي والفرق غير متاح.</li>}
      </ul>
      {result.current && <div>
        <IssueItems title="أصناف لها كمية وتكلفتها صفر أو غير مسجلة (حُسبت صفرًا)" rows={result.current.issues.zeroOrMissingCost} />
        <IssueItems title="أصناف بكمية سالبة في فرع" rows={result.current.issues.negativeQuantity} />
        <IssueItems title="أصناف لها تكلفة أو كمية غير صالحة: القيمة والفرق غير متاحين" rows={result.current.issues.invalidCostOrQuantity} />
      </div>}

      <JournalRows key={rangeKey + '-period'} rows={ledger.periodRows} branchName={branchName} label="قيود المخزون خلال الفترة" invoiceRefsById={snapshot.invoiceRefsById} allowInvoiceLink={canUser(user, "invoices")} />
      <details>
        <summary>راجع القيود قبل بداية الفترة لتفسير الرصيد المحمول</summary>
        <JournalRows key={rangeKey + '-carry'} rows={ledger.carryRows} branchName={branchName} label="القيود قبل بداية الفترة" invoiceRefsById={snapshot.invoiceRefsById} allowInvoiceLink={canUser(user, "invoices")} />
      </details>
    </>}
  </div>;
}
