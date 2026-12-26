// A blank or zero cost is UNKNOWN, not free inventory. Never invent a price.
import { isExplicitNumber } from './salePriceGuard';
export const hasPurchaseCost = value => isExplicitNumber(value) && Number(value) > 0;
export function missingPurchasePrice(lines = []) {
  return lines.filter(line => !hasPurchaseCost(line.price));
}
export function missingSaleCost(lines = []) {
  return lines.filter(line => line.itemId != null && !hasPurchaseCost(line.cost));
}
export function requirePurchasePrices(lines) {
  if (!Array.isArray(lines) || !lines.length) throw new Error('أضف بند شراء واحدًا على الأقل.');
  const missing = missingPurchasePrice(lines);
  if (missing.length) throw new Error(costMessage(missing, 'أدخل سعر شراء أكبر من صفر'));
  for (const l of lines) {
    if (!hasPurchaseCost(l.qty) || !hasPurchaseCost(l.factor ?? 1)) throw new Error('راجع الكمية ووحدة الصنف: ' + (l.name || 'صنف'));
  }
}
export function costMessage(lines, prefix='تكلفة الشراء غير محددة') {
  return prefix + ': ' + lines.slice(0,5).map(l => l.name || 'صنف').join('، ') + (lines.length > 5 ? ' وغيرها' : '');
}
