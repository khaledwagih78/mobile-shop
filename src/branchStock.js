// Per-branch quantity breakdown for display in the items list.
//
// An item keeps ONE master record; its quantity per branch lives in
// `item.stocks` ({ [branchId]: qty }). This helper turns that map into an
// ordered, display-ready list covering every known branch (quantity 0 when
// the item holds nothing there), so search results can show e.g.
// «الفرع الرئيسي: 5 · فرع المحل بجوار القدس: 3». Display only — it never
// changes item data or stock logic.

export function branchStockBreakdown(item, branches, activeBranchId, defaultBranchId = 1) {
  const list = Array.isArray(branches) ? branches.filter((b) => b && b.id != null) : [];
  const stocks = { ...((item && item.stocks) || {}) };
  // Legacy items may carry only the single total `stock` with no per-branch
  // map yet. That quantity belongs to the default (main) branch, matching
  // the safe-import merge rule.
  if (Object.keys(stocks).length === 0 && Number(item && item.stock)) {
    stocks[defaultBranchId] = Number(item.stock) || 0;
  }
  const rows = list.map((b) => ({
    id: b.id,
    name: b.name || 'فرع',
    qty: Number(stocks[b.id]) || 0,
    isActive: b.id === activeBranchId,
  }));
  const total = rows.reduce((sum, r) => sum + r.qty, 0);
  return { rows, total };
}
