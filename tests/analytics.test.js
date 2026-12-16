import { describe, it, expect } from 'vitest';
import {
  addDays, previousPeriod, periodMetrics, comparePeriods,
  itemMovement, quietCustomers, earlyWarnings,
} from '../src/analytics';

const inv = (over) => ({ type: 'sale', status: 'active', branchId: 1, lines: [], ...over });

describe('date helpers', () => {
  it('addDays crosses month boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('previousPeriod is the equal-length window just before', () => {
    expect(previousPeriod('2026-11-01', '2026-11-30')).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(previousPeriod('2026-11-28', '2026-11-28')).toEqual({ from: '2026-11-27', to: '2026-11-27' });
  });
});

describe('periodMetrics', () => {
  const data = [
    inv({ day: '2026-11-10', partyId: 1, partyName: 'أحمد', lines: [{ itemId: 1, name: 'شاشة', qty: 2, price: 100, cost: 60, factor: 1 }] }),
    inv({ day: '2026-11-12', partyId: 2, lines: [{ itemId: 2, name: 'شاحن', qty: 3, price: 50, cost: 40, factor: 1 }, { itemId: null, name: 'مصنعية', qty: 1, price: 30, cost: 0 }] }),
    inv({ day: '2026-11-12', partyId: 1, status: 'cancelled', lines: [{ itemId: 1, qty: 9, price: 100, cost: 60 }] }), // ignored
    inv({ day: '2026-10-30', partyId: 1, lines: [{ itemId: 1, qty: 1, price: 100, cost: 60 }] }), // out of range
  ];
  it('includes sale services and respects status, range and branch', () => {
    const m = periodMetrics(data, '2026-11-01', '2026-11-30', 1);
    expect(m.sales).toBe(2 * 100 + 3 * 50 + 30);  // 380, including labor
    expect(m.cost).toBe(2 * 60 + 3 * 40);     // 240
    expect(m.profit).toBe(140);
    expect(m.orders).toBe(2);                  // cancelled + out-of-range excluded
    expect(m.customers).toBe(2);
  });
});

describe('comparePeriods', () => {
  const data = [
    inv({ day: '2026-11-15', partyId: 1, lines: [{ itemId: 1, qty: 1, price: 200, cost: 100 }] }), // current
    inv({ day: '2026-10-15', partyId: 1, lines: [{ itemId: 1, qty: 1, price: 100, cost: 50 }] }),  // previous
  ];
  it('computes deltas and margin in points', () => {
    const c = comparePeriods(data, '2026-11-01', '2026-11-30', 1);
    expect(c.prevRange).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(c.current.sales).toBe(200);
    expect(c.previous.sales).toBe(100);
    expect(c.deltas.sales.pct).toBe(100);           // +100%
    expect(c.deltas.marginPts).toBe(0);             // both 50% margin → 0 pts
  });
  it('pct is null (not +100%) when previous is zero', () => {
    const only = [inv({ day: '2026-11-15', lines: [{ itemId: 1, qty: 1, price: 50, cost: 20 }] })];
    const c = comparePeriods(only, '2026-11-01', '2026-11-30', 1);
    expect(c.previous.sales).toBe(0);
    expect(c.deltas.sales.pct).toBeNull();
  });
});

describe('itemMovement', () => {
  it('splits risers and fallers by revenue change', () => {
    const data = [
      inv({ day: '2026-11-10', lines: [{ itemId: 1, name: 'A', qty: 5, price: 100, cost: 1 }] }), // cur A=500
      inv({ day: '2026-10-10', lines: [{ itemId: 1, name: 'A', qty: 1, price: 100, cost: 1 }] }), // prev A=100 → +400
      inv({ day: '2026-10-11', lines: [{ itemId: 2, name: 'B', qty: 4, price: 100, cost: 1 }] }), // prev B=400, cur 0 → -400
    ];
    const cur = { from: '2026-11-01', to: '2026-11-30' };
    const prev = previousPeriod(cur.from, cur.to);
    const { risers, fallers } = itemMovement(data, cur, prev, 1);
    expect(risers[0]).toMatchObject({ id: 1, change: 400 });
    expect(fallers[0]).toMatchObject({ id: 2, change: -400 });
  });
});

describe('quietCustomers', () => {
  it('lists prior buyers who went silent, skipping cash and tiny prior activity', () => {
    const data = [
      inv({ day: '2026-10-10', partyId: 1, partyName: 'أحمد', lines: [{ itemId: 1, qty: 1, price: 500, cost: 1 }] }), // prev buyer
      inv({ day: '2026-10-10', partyId: 2, partyName: 'سمير', lines: [{ itemId: 1, qty: 1, price: 500, cost: 1 }] }), // prev buyer, still active
      inv({ day: '2026-11-10', partyId: 2, lines: [{ itemId: 1, qty: 1, price: 10, cost: 1 }] }),                      // active now
      inv({ day: '2026-10-10', partyName: 'نقدي', lines: [{ itemId: 1, qty: 1, price: 500, cost: 1 }] }),              // cash → skipped
    ];
    const cur = { from: '2026-11-01', to: '2026-11-30' };
    const prev = previousPeriod(cur.from, cur.to);
    const quiet = quietCustomers(data, cur, prev, 1, 0);
    expect(quiet.map((q) => q.id)).toEqual([1]); // أحمد only
  });
});

describe('earlyWarnings', () => {
  const mk = (cur, prev, marginPts = 0) => ({
    current: cur, previous: prev,
    deltas: { sales: { pct: prev.sales > 0 ? Math.round(((cur.sales - prev.sales) / prev.sales) * 1000) / 10 : null }, marginPts },
  });
  it('warns on a sales drop past the threshold', () => {
    const w = earlyWarnings(mk({ sales: 700, orders: 5 }, { sales: 1000, orders: 8 }));
    expect(w.some((x) => x.key === 'sales')).toBe(true);
  });
  it('stays silent with no previous activity (new shop)', () => {
    const w = earlyWarnings(mk({ sales: 500, orders: 3 }, { sales: 0, orders: 0 }));
    expect(w).toEqual([]);
  });
  it('flags quiet customers and a margin-point drop', () => {
    const w = earlyWarnings(mk({ sales: 1000, orders: 9 }, { sales: 1000, orders: 9 }, -6), { quiet: [{ id: 1 }] });
    expect(w.map((x) => x.key).sort()).toEqual(['margin', 'quiet']);
  });
});
