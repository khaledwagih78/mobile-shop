import { useLiveQuery } from 'dexie-react-hooks';
import { salesOf } from '../returnLink';
import { money, fmt, fmtDate } from '../utils';

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export default function ReturnSalePrices({ line, partyId, onPick }) {
  const sales = useLiveQuery(() => salesOf(line.itemId), [line.itemId]);
  if (!sales) return null;

  const own = partyId ? sales.filter((s) => s.partyId === Number(partyId)) : sales;
  const shown = own.filter((s) => s.left > 0 || s.id === line.saleInvoiceId).slice(0, 20);
  const factor = line.factor || 1;

  if (!shown.length) {
    return (
      <div style={{ color: 'var(--red)', fontSize: 12, marginTop: 4 }}>
        {partyId ? 'مفيش كمية متاحة للمرتجع من فواتير العميل ده' : 'مفيش فاتورة بيع متاح منها مرتجع'}
      </div>
    );
  }

  return (
    <details style={{ marginTop: 6, fontSize: 12 }} open={!line.saleInvoiceId}>
      <summary style={{ cursor: 'pointer', fontWeight: 700, color: line.saleInvoiceId ? 'var(--green)' : 'var(--red)' }}>
        {line.saleInvoiceId ? `مربوط بالفاتورة ${line.saleNumber}` : 'اختار فاتورة البيع'}
      </summary>
      {shown.map((s) => (
        <div key={s.id} style={{ borderBottom: '1px solid var(--line)', padding: '4px 0' }}>
          <div>{s.number} · {fmtDate(s.createdAt)} · {s.partyName}</div>
          <div>
            اتباع {fmt(s.sold)} · متاح {fmt(s.left)} · <b>{money(round(s.unitNet * factor))}</b>
            <button type="button" className="btn ghost sm" style={{ marginInlineStart: 6 }}
              onClick={(e) => { e.currentTarget.closest('details').open = false; onPick(s, round(s.unitNet * factor)); }}>
              اختار
            </button>
          </div>
        </div>
      ))}
    </details>
  );
}
