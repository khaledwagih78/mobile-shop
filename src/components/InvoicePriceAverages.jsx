import { invoiceItemAverages } from '../invoiceLinePrice';
import { fmt, money } from '../utils';

export default function InvoicePriceAverages({ lines }) {
  const averages = invoiceItemAverages(lines);
  if (!averages.length) return null;
  return (
    <section className="card invoice-price-averages" aria-label="متوسط سعر الصنف في الفاتورة" style={{ marginTop: 14 }}>
      <h3 style={{ margin: '0 0 6px' }}>متوسط سعر الصنف في الفاتورة</h3>
      <p className="muted" style={{ margin: '0 0 6px' }}>لكل وحدة أساسية، قبل الخصم والضريبة.</p>
      <ul style={{ margin: 0, paddingInlineStart: 20 }}>
        {averages.map(item => (
          <li key={item.id}>
            <b>{item.name}</b>{item.code ? ' · ' + item.code : ''}:
            {' '}<span className="num">{item.average == null ? 'أكمل سعر كل سطر' : money(item.average)}</span>
            {item.average != null && <span className="muted"> · الكمية {fmt(item.units)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
