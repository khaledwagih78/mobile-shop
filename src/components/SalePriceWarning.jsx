import { pricingExceptionMessage } from '../salePriceGuard';

// Warning never exposes actual purchase costs or profits. Approval is checked
// again by the transactional posting code.
export default function SalePriceWarning({ assessment, allowed, reason, setReason }) {
  if (!assessment) return null;
  const risky = assessment.exceptions.length > 0;
  return <>
    {assessment.unknownCosts.length > 0 && <p className="muted" role="status">
      راجع تكلفة الأصناف غير المسجلة ({assessment.unknownCosts.length})؛ السعر الموجب لا يثبت وجود هامش ربح.
    </p>}
    {(assessment.errors.length > 0 || risky) && <div role="alert" className="card" style={{ marginTop: 10, borderColor:'var(--red)' }}>
      <p style={{ color:'var(--red)', marginTop:0 }}>{pricingExceptionMessage(assessment)}</p>
      {!assessment.errors.length && (allowed ? (
        <div className="field">
          <label htmlFor="pricing-exception-reason">سبب استثناء سعر البيع (هدية / عرض معتمد)</label>
          <textarea id="pricing-exception-reason" className="input" value={reason} maxLength={250}
            onChange={e => setReason(e.target.value)} placeholder="اكتب السبب للمراجعة الداخلية" required />
          <small className="muted">سيُسجل اسم المستخدم والوقت والسبب والبنود المستثناة مع الفاتورة.</small>
        </div>
      ) : <p>تحتاج صلاحية البيع بأقل من التكلفة. راجع المدير قبل الحفظ.</p>)}
    </div>}
  </>;
}
