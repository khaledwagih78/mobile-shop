import { useMemo, useState } from'react';
import { Link, useNavigate, useSearchParams } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { db, today } from'../db';
import { money, fmt, fmtDate } from'../utils';
import { Files } from'lucide-react';
import { useProfitUnlocked, ProfitLockButton } from'../components/ProfitGate';
import { useAuth } from'../auth';

export default function Invoices() {
  const profitUnlocked = useProfitUnlocked();
  const admin = useAuth()?.user?.role === 'admin';
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const typeFilter = params.get('type') || 'all';
  const supplierFilter = typeFilter === 'purchase' ? (params.get('supplier') || '') : '';
  const suppliers = useLiveQuery(() => db.suppliers.orderBy('name').toArray(), [], []);
  const invoiceSuppliers = useMemo(() => new Map(suppliers.map(s => [String(s.id), s.name])), [suppliers]);
  const setTypeFilter = type => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (type === 'all') next.delete('type'); else next.set('type', type);
    if (type !== 'purchase') next.delete('supplier');
    return next;
  });
  const setSupplierFilter = supplier => setParams(prev => {
    const next = new URLSearchParams(prev);
    next.set('type', 'purchase');
    if (supplier) next.set('supplier', supplier); else next.delete('supplier');
    return next;
  });
  const [statusFilter, setStatusFilter] = useState('all');
  const [from, setFrom] = useState(today().slice(0, 7) +'-01');
  const [to, setTo] = useState(today());
  const [q, setQ] = useState('');

  const invoices = useLiveQuery(
    () => db.invoices.orderBy('createdAt').reverse().toArray(),
    [], []
  );

  const filtered = useMemo(() => {
    let list = invoices.filter((i) => i.day >= from && i.day <= to);
    if (typeFilter !=='all') list = list.filter((i) => i.type === typeFilter);
    if (supplierFilter) list = list.filter(i => supplierFilter === 'unassigned' ? !i.partyId : String(i.partyId) === supplierFilter);
    if (statusFilter !=='all') list = list.filter((i) => i.status === statusFilter);
    const t = q.trim().toLowerCase();
    if (t) list = list.filter(
      (i) => (i.number ||'').toLowerCase().includes(t) || (i.partyName ||'').toLowerCase().includes(t)
    );
    return list;
  }, [invoices, typeFilter, supplierFilter, statusFilter, from, to, q]);

  const activeSales = filtered.filter((i) => i.type ==='sale' && i.status ==='active');
  const activePurchases = filtered.filter((i) => i.type ==='purchase' && i.status ==='active');
  const totSales = activeSales.reduce((s, i) => s + i.total, 0);
  const totPurchases = activePurchases.reduce((s, i) => s + i.total, 0);
  const totProfit = activeSales.reduce((s, i) => s + (i.profit || 0), 0);

  return (
    <>
      <div className="page-head"><h1>{supplierFilter && supplierFilter !== 'unassigned' ? 'مشتريات: ' + (invoiceSuppliers.get(supplierFilter) || 'المورد') : 'الفواتير'}</h1>
        {supplierFilter && invoiceSuppliers.has(supplierFilter) && <Link className="btn ghost" to={'/purchase?supplier=' + supplierFilter}>فاتورة شراء لهذا المورد</Link>}
      </div>

      <div className="kpis">
        <div className="kpi">
          <div className="label">إجمالي المبيعات</div>
          <div className="value">{money(totSales)}</div>
          <div className="sub">{activeSales.length} فاتورة</div>
        </div>
        <div className="kpi">
          <div className="label">إجمالي المشتريات</div>
          <div className="value">{money(totPurchases)}</div>
          <div className="sub">{activePurchases.length} فاتورة</div>
        </div>
        {admin && <div className="kpi tone-green">
          <div className="label">مجمل ربح فواتير البيع</div>
          <div className="value">{profitUnlocked ? money(totProfit) : 'مخفي'}</div>
          <div className="sub"><ProfitLockButton className="btn ghost sm" /></div>
        </div>}
      </div>

      <div className="list-tools">
        <input
          className="input"
          placeholder="بحث برقم الفاتورة أو اسم الطرف..."
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ maxWidth: 260 }}
        />
        <select aria-label="نوع الفاتورة" className="input" style={{ maxWidth: 150 }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="all">كل الأنواع</option>
          <option value="sale">مبيعات</option>
          <option value="purchase">مشتريات</option>
          <option value="quote">عروض أسعار</option>
          <option value="po">طلبات شراء</option>
          <option value="sale_return">مرتجع بيع</option>
          <option value="purchase_return">مرتجع شراء</option>
        </select>
        {(typeFilter === 'all' || typeFilter === 'purchase') && (
          <select aria-label="فلترة فواتير الشراء حسب المورد" className="input" style={{ maxWidth: 220 }}
            value={supplierFilter} onChange={e => setSupplierFilter(e.target.value)}>
            <option value="">كل الموردين</option>
            <option value="unassigned">فواتير قديمة بدون مورد</option>
            {supplierFilter && supplierFilter !== 'unassigned' && !invoiceSuppliers.has(supplierFilter) && <option value={supplierFilter}>مورد غير موجود</option>}
            {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        <select className="input" style={{ maxWidth: 150 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">كل الحالات</option>
          <option value="active">فعّالة</option>
          <option value="cancelled">ملغاة</option>
        </select>
        <input className="input" style={{ maxWidth: 155 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input className="input" style={{ maxWidth: 155 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>

      {filtered.length === 0 ? (
        <div className="card empty">
          <div className="big-ico" style={{ display:'flex', justifyContent:'center' }}>
            <Files size={40} color="var(--ink-soft)" strokeWidth={1.5} />
          </div>
          <p>لا توجد فواتير في هذه الفترة</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>رقم</th>
                <th>النوع</th>
                <th>الطرف</th>
                <th>الإجمالي</th>
                <th>الحالة</th>
                <th>بواسطة</th>
                <th>التاريخ</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((inv) => (
                <tr key={inv.id} className="clickable" onClick={() => nav(`/invoices/${inv.id}`)}>
                  <td className="num">{inv.number}</td>
                  <td>
                    {inv.type ==='sale' ? <span className="badge primary">بيع</span>
                      : inv.type ==='purchase' ? <span className="badge gray">شراء</span>
                      : inv.type ==='quote' ? <span className="badge amber">عرض سعر</span>
                      : inv.type ==='po' ? <span className="badge amber">طلب شراء</span>
                      : inv.type ==='sale_return' ? <span className="badge red">مرتجع بيع</span>
                      : inv.type ==='purchase_return' ? <span className="badge red">مرتجع شراء</span>
                      : <span className="badge gray">{inv.type}</span>}
                  </td>
                  <td>{inv.partyName || (inv.type === 'purchase' ? 'بدون مورد' : 'نقدي')}</td>
                  <td className="num">{money(inv.total)}</td>
                  <td>
                    {inv.status ==='cancelled' ? <span className="badge red">ملغاة</span>
                      : inv.status ==='quote' ? <span className="badge amber">عرض</span>
                      : inv.status ==='po' ? <span className="badge amber">طلب</span>
                      : inv.status ==='converted' ? <span className="badge green">محوّل</span>
                      : inv.remaining > 0
                        ? <span className="badge amber">آجل {money(inv.remaining)}</span>
                        : <span className="badge green">مدفوعة</span>}
                  </td>
                  <td className="muted">{inv.userName}</td>
                  <td className="muted">{fmtDate(inv.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted" style={{ padding:'8px 14px' }}>
            إجمالي النتائج: {fmt(filtered.length)} فاتورة
          </p>
        </div>
      )}
    </>
  );
}
