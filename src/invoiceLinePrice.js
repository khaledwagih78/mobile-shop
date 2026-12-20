// Invoice-line prices are per selected unit; the comparison is per base unit.
export function invoiceItemAverages(lines = []) {
  const byItem = new Map();
  for (const line of lines) {
    if (line.itemId == null) continue;
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const factor = Number(line.factor ?? 1);
    const amount = Number(line.price) * qty;
    const valid = Number.isFinite(factor) && factor > 0 && line.price != null
      && String(line.price).trim() !== '' && Number.isFinite(amount) && amount >= 0;
    const item = byItem.get(line.itemId) ?? {
      id: line.itemId, name: line.name, code: line.code, rows: 0, units: 0, amount: 0, complete: true,
    };
    item.rows++;
    if (valid) {
      item.units += qty * factor;
      item.amount += amount;
    } else item.complete = false;
    byItem.set(line.itemId, item);
  }
  return [...byItem.values()].filter(item => item.rows > 1).map(item => ({
    ...item, average: item.complete && item.units > 0 ? item.amount / item.units : null,
  }));
}
