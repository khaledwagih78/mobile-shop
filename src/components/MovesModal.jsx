import { NavLink } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, stockOf } from '../db';
import { money, fmt, fmtDate, can, canUser } from '../utils';
import { useAuth } from '../auth';
import { Modal } from './UI';

const INVOICE_REFS = ['sale', 'purchase', 'sale_return', 'purchase_return', 'invoice_edit', 'cancel'];

// The move's invoice: by id, checked against the number; otherwise by number.
async function findInvoice(move) {
  if (!INVOICE_REFS.includes(move.refType)) return null;
  const byId = move.refId != null ? await db.invoices.get(move.refId) : null;
  if (byId && byId.number === move.refNumber) return byId;
  if (!move.refNumber) return null;
  return (await db.invoices.where('number').equals(move.refNumber).first()) || null;
}

export default function MovesModal({ item, branchId, branchName, onClose }) {
  const { user } = useAuth();
  const showCost = canUser(user, 'viewCost');
  const canOpen = can(user.role, 'invoices');

  const moves = useLiveQuery(
    async () => {
      const all = await db.stockMoves.where('itemId').equals(item.id).sortBy('createdAt');
      const mine = all.reverse().filter((m) => (m.branchId || 1) === branchId);
      return Promise.all(mine.map(async (m) => ({ ...m, invoice: await findInvoice(m) })));
    },
    [item.id, branchId], []
  );

  let bal = stockOf(item, branchId);
  const rows = moves.map((m) => {
    const row = { ...m, balance: bal };
    bal += m.direction === 'in' ? -m.qty : m.qty;
    return row;
  });

  const priceOf = (inv) => {
    if (!inv) return '—';
    // Purchase prices are cost: only for users allowed to see cost.
    if (['purchase', 'purchase_return'].includes(inv.type) && !showCost) return 'مخفي';
    const prices = (inv.lines || [])
      .filter((l) => l.itemId === item.id)
      .map((l) => `${money(l.price)}${(l.factor || 1) !== 1 ? ` / ${l.unit}` : ''}`);
    return [...new Set(prices)].join(' ، ') || '—';
  };

  return (
    <Modal title={`حركة الصنف: ${item.name}`} onClose={onClose}>
      <p className="muted">
        رصيد {branchName}: <b>{fmt(stockOf(item, branchId))}</b>
        {showCost ? ` · التكلفة: ${money(item.costPrice)}` : ''}
      </p>
      {rows.length === 0 ? (
        <div className="empty">لا توجد حركة بعد</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>الحركة</th><th>الكمية</th><th>سعر الوحدة</th><th>الرصيد</th><th>المرجع</th><th>التاريخ</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td>{m.direction === 'in' ? <span className="badge green">دخل</span> : <span className="badge red">خرج</span>}</td>
                  <td className="num">{fmt(m.qty)}</td>
                  <td className="num">{priceOf(m.invoice)}</td>
                  <td className="num">{fmt(m.balance)}</td>
                  <td className="muted">
                    {m.invoice && canOpen
                      ? <NavLink to={`/invoices/${m.invoice.id}`} style={{ textDecoration: 'underline' }}>{m.refNumber}</NavLink>
                      : m.refNumber}
                    {m.refType === 'cancel' ? ' (إلغاء)' : m.refType === 'invoice_edit' ? ' (تعديل)' : ''}
                  </td>
                  <td className="muted">{fmtDate(m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
