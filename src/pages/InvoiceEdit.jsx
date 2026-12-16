import { Link, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../auth';
import { db } from '../db';
import InvoiceEditor from '../components/InvoiceEditor';

export default function InvoiceEdit() {
  const { id } = useParams();
  const { user } = useAuth();
  const invoice = useLiveQuery(async () => {
    if (user?.role !== 'admin' || !Number.isSafeInteger(Number(id))) return null;
    return await db.invoices.get(Number(id)) || null;
  }, [id, user?.role]);
  if (user?.role !== 'admin') return <p role="alert" className="card">تعديل الفواتير للمدير فقط.</p>;
  if (invoice === undefined) return <p className="card">جاري تحميل الفاتورة…</p>;
  if (!invoice || invoice.status !== 'active' || !['sale', 'purchase'].includes(invoice.type)) {
    return <div className="card"><p role="alert">يمكن تعديل فواتير البيع والشراء النشطة فقط.</p>
      <Link to="/invoices">رجوع للفواتير</Link></div>;
  }
  return <InvoiceEditor key={invoice.id} type={invoice.type} editing={invoice} />;
}
