import { describe, it, expect } from 'vitest';
import { branchStockBreakdown } from '../src/branchStock.js';

const branches = [
  { id: 1, name: 'الفرع الرئيسي' },
  { id: 2, name: 'فرع المحل بجوار القدس' },
];

describe('branchStockBreakdown', () => {
  it('shows the quantity in every branch and marks the active one', () => {
    const { rows, total } = branchStockBreakdown({ stocks: { 1: 5, 2: 3 } }, branches, 1);
    expect(rows).toEqual([
      { id: 1, name: 'الفرع الرئيسي', qty: 5, isActive: true },
      { id: 2, name: 'فرع المحل بجوار القدس', qty: 3, isActive: false },
    ]);
    expect(total).toBe(8);
  });

  it('reports 0 for a branch holding none of the item', () => {
    const { rows, total } = branchStockBreakdown({ stocks: { 2: 7 } }, branches, 2);
    expect(rows.map((r) => r.qty)).toEqual([0, 7]);
    expect(rows[1].isActive).toBe(true);
    expect(total).toBe(7);
  });

  it('handles an item with no stocks map and no stock', () => {
    const { rows, total } = branchStockBreakdown({}, branches, 1);
    expect(rows.map((r) => r.qty)).toEqual([0, 0]);
    expect(total).toBe(0);
  });

  it('attributes a legacy single stock to the default branch', () => {
    const { rows, total } = branchStockBreakdown({ stock: 9 }, branches, 2);
    expect(rows.map((r) => r.qty)).toEqual([9, 0]);
    expect(total).toBe(9);
  });

  it('does not mutate the item', () => {
    const item = { stock: 4 };
    branchStockBreakdown(item, branches, 1);
    expect(item).toEqual({ stock: 4 });
  });

  it('tolerates missing branches', () => {
    expect(branchStockBreakdown({ stocks: { 1: 5 } }, null, 1)).toEqual({ rows: [], total: 0 });
    expect(branchStockBreakdown(null, branches, 1).total).toBe(0);
  });
});
