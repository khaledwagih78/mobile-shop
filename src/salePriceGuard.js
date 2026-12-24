// Sale-only validation. No catalog mutation; each price stays on its own line.
// Apply the invoice-wide discount proportionally to the line amount before tax,
// consistent with InvoiceEditor / accounting. A rounded cent of difference is
// not interpreted as a loss. Unknown/zero cost is flagged, not assumed free.
const moneyRound = value => Math.round((value + Number.EPSILON) * 100) / 100;
export const isExplicitNumber = value => (typeof value === 'string' || typeof value === 'number') && String(value).trim() !== '' && Number.isFinite(Number(value));

export function inspectSalePrices(lines = [], discount = 0) {
  const errors = [], exceptions = [], unknownCosts = [];
  if (!Array.isArray(lines) || lines.length === 0) return { errors: ['أضف بند بيع واحدًا على الأقل.'], exceptions, unknownCosts };
  let subtotal = 0;
  for (const [index, line] of lines.entries()) {
    const name = line.name || `بند ${index + 1}`;
    if (!isExplicitNumber(line.price) || Number(line.price) < 0) errors.push(`حدّد سعر البيع بشكل صالح: ${name}`);
    if (!isExplicitNumber(line.qty) || Number(line.qty) <= 0) errors.push(`حدّد كمية صالحة: ${name}`);
    if (line.factor != null && (!isExplicitNumber(line.factor) || Number(line.factor) <= 0)) errors.push(`حدّد وحدة صالحة: ${name}`);
    subtotal += Number(line.price) * Number(line.qty);
  }
  if (!Number.isFinite(subtotal)) errors.push('إجمالي سعر البيع غير صالح.');
  const disc = discount == null ? 0 : Number(discount);
  if (!Number.isFinite(disc) || disc < 0 || moneyRound(disc) > moneyRound(subtotal)) {
    errors.push('خصم البيع غير صالح أو أكبر من الإجمالي.');
  }
  if (errors.length) return { errors, exceptions, unknownCosts };
  const discountFactor = subtotal > 0 ? Math.max(0, (subtotal - disc) / subtotal) : 1;
  for (const [index, line] of lines.entries()) {
    const name = line.name || `بند ${index + 1}`;
    const net = moneyRound(Number(line.qty) * Number(line.price) * discountFactor);
    const knownCost = isExplicitNumber(line.cost) && Number(line.cost) > 0;
    const cost = knownCost ? moneyRound(Number(line.qty) * Number(line.cost)) : 0;
    if (line.itemId != null && !knownCost) unknownCosts.push({ index, name });
    if (net <= 0) exceptions.push({ index, name, kind: 'zero' });
    else if (knownCost && net < cost) exceptions.push({ index, name, kind: 'belowCost' });
  }
  return { errors, exceptions, unknownCosts };
}

export function pricingExceptionMessage(inspection) {
  if (inspection.errors.length) return inspection.errors[0];
  const label = values => values.slice(0, 4).join('، ') + (values.length > 4 ? ` … و${values.length - 4} بنود` : '');
  const zero = inspection.exceptions.filter(x => x.kind === 'zero').map(x => x.name);
  const below = inspection.exceptions.filter(x => x.kind === 'belowCost').map(x => x.name);
  return [
    zero.length ? 'سعر بيع صفر بعد الخصم: ' + label(zero) : '',
    below.length ? 'سعر بيع أقل من التكلفة بعد الخصم: ' + label(below) : '',
  ].filter(Boolean).join(' · ');
}
