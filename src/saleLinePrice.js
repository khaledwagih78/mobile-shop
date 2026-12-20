// Price selection for a new sale only. The suggestion never changes the catalog.
export const DEFAULT_SALE_MARKUP_PERCENT = 30;

const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const usable = (value, min) =>
  value != null && String(value).trim() !== '' &&
  Number.isFinite(Number(value)) && Number(value) >= min;

export function getSaleLinePrice({ customerPrice, salePrice, costPrice, factor = 1 } = {}) {
  const pieces = Number.isFinite(Number(factor)) && Number(factor) > 0 ? Number(factor) : 1;
  if (usable(customerPrice, 0)) return { price: roundMoney(Number(customerPrice) * pieces), priceSuggested: false };
  if (usable(salePrice, Number.MIN_VALUE)) return { price: roundMoney(Number(salePrice) * pieces), priceSuggested: false };
  if (usable(costPrice, Number.MIN_VALUE)) {
    const perPiece = roundMoney(Number(costPrice) * (1 + DEFAULT_SALE_MARKUP_PERCENT / 100));
    if (perPiece > 0) return { price: roundMoney(perPiece * pieces), priceSuggested: true };
  }
  return { price: '', priceSuggested: false };
}
