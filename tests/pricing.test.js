import { describe, it, expect } from 'vitest';
import { roundPrice, suggestOne, suggestPrices, normSettings, PRICING_DEFAULTS } from '../src/pricing';

describe('roundPrice', () => {
  it('nearest modes', () => {
    expect(roundPrice(97, 'nearest5')).toBe(95);
    expect(roundPrice(98, 'nearest5')).toBe(100);
    expect(roundPrice(94, 'nearest10')).toBe(90);
    expect(roundPrice(123.4, 'nearest1')).toBe(123);
  });
  it("direction 'up' never rounds a raised price down", () => {
    expect(roundPrice(91, 'nearest5', 'up')).toBe(95);
    expect(roundPrice(91, 'nearest10', 'up')).toBe(100);
  });
  it('charm9 ends in 9', () => {
    expect(roundPrice(195, 'charm9', 'up')).toBe(199); // ceil10=200 → 199
    expect(roundPrice(201, 'charm9', 'up')).toBe(209);
    expect(roundPrice(5, 'charm9')).toBe(9);
  });
  it('guards zero / negative / non-number', () => {
    expect(roundPrice(0, 'nearest5')).toBe(0);
    expect(roundPrice(-4, 'nearest5')).toBe(0);
    expect(roundPrice('x', 'nearest5')).toBe(0);
  });
});

const cfg = { ...PRICING_DEFAULTS, roundMode: 'nearest1' };

describe('suggestOne status', () => {
  it('flags a loss and raises to target margin', () => {
    const r = suggestOne({ id: 1, cost: 100, price: 80, stock: 3 }, cfg);
    expect(r.status).toBe('loss');
    expect(r.suggested).toBeGreaterThanOrEqual(100);
    expect(r.newMargin).toBeGreaterThanOrEqual(cfg.minMargin);
  });
  it('flags a low margin', () => {
    const r = suggestOne({ id: 2, cost: 100, price: 105, stock: 3 }, cfg); // 5% < min 10%
    expect(r.status).toBe('low');
    expect(r.suggested).toBeGreaterThan(105);
  });
  it('flags hot (fast-selling, low cover) and marks up', () => {
    // sold 60 in 30d ⇒ 2/day; stock 10 ⇒ 5 days cover < 14
    const r = suggestOne({ id: 3, cost: 100, price: 140, stock: 10, soldQty: 60, idleDays: 1 }, cfg);
    expect(r.status).toBe('hot');
    expect(r.suggested).toBeGreaterThan(140);
  });
  it('flags stale and discounts, but not below the floor', () => {
    const r = suggestOne({ id: 4, cost: 100, price: 150, stock: 8, soldQty: 0, idleDays: 90 }, cfg);
    expect(r.status).toBe('stale');
    expect(r.suggested).toBeLessThan(150);
    expect(r.suggested).toBeGreaterThanOrEqual(100); // never below cost
  });
  it('leaves a healthy price alone', () => {
    const r = suggestOne({ id: 5, cost: 100, price: 135, stock: 5, soldQty: 2, idleDays: 10 }, cfg);
    expect(r.status).toBe('ok');
    expect(r.suggested).toBe(135);
    expect(r.delta).toBe(0);
  });
  it('skips items with no cost', () => {
    const r = suggestOne({ id: 6, cost: 0, price: 50, stock: 4 }, cfg);
    expect(r.status).toBe('noCost');
    expect(r.suggested).toBe(50);
  });
  it('a fresh price (within cooldown) is not re-flagged hot or stale', () => {
    const hotRow = { id: 7, cost: 100, price: 140, stock: 10, soldQty: 60, idleDays: 1, priceChangedDays: 2 };
    expect(suggestOne(hotRow, cfg).status).toBe('ok');
    const staleRow = { id: 8, cost: 100, price: 150, stock: 8, soldQty: 0, idleDays: 90, priceChangedDays: 2 };
    expect(suggestOne(staleRow, cfg).status).toBe('ok');
  });
});

describe('convergence + safety', () => {
  it('re-running on a loss/low suggestion returns ok (no ratchet)', () => {
    for (const price of [50, 90, 105]) {
      const first = suggestOne({ id: 1, cost: 100, price, stock: 3 }, cfg);
      // simulate just-applied: price = suggested, priceChangedDays = 0
      const again = suggestOne({ id: 1, cost: 100, price: first.suggested, stock: 3, priceChangedDays: 0 }, cfg);
      expect(again.status).toBe('ok');
      expect(again.suggested).toBe(first.suggested);
    }
  });
  it('re-running on a STALE discount returns ok (does not bounce back as low/raise)', () => {
    for (const price of [110, 115, 120, 128, 135]) {
      const first = suggestOne({ id: 1, cost: 100, price, stock: 8, soldQty: 0, idleDays: 90 }, cfg);
      const again = suggestOne({ id: 1, cost: 100, price: first.suggested, stock: 8, soldQty: 0, idleDays: 90, priceChangedDays: 0 }, cfg);
      expect(again.status).toBe('ok');
    }
  });
  it('stale/loss convergence holds across every round mode, incl. target===min + charm9', () => {
    const modes = ['none', 'nearest1', 'nearest5', 'nearest10', 'charm9'];
    for (const roundMode of modes) {
      const c = { ...cfg, roundMode, targetMargin: 10, minMargin: 10 };
      for (const price of [60, 95, 105, 110, 120, 135]) {
        const first = suggestOne({ id: 1, cost: 100, price, stock: 8, soldQty: 0, idleDays: 90 }, c);
        if (first.status === 'ok') continue;
        const again = suggestOne({ id: 1, cost: 100, price: first.suggested, stock: 8, soldQty: 0, idleDays: 90, priceChangedDays: 0 }, c);
        expect(again.status).toBe('ok');
      }
    }
  });
  it('forces targetMargin ≥ minMargin', () => {
    const s = normSettings({ targetMargin: 5, minMargin: 20 });
    expect(s.targetMargin).toBeGreaterThanOrEqual(20);
  });
  it('a raised suggestion is always ≥ cost for small costs 1..20, every round mode', () => {
    for (const roundMode of ['none', 'nearest1', 'nearest5', 'nearest10', 'charm9']) {
      for (let cost = 1; cost <= 20; cost++) {
        const r = suggestOne({ id: 1, cost, price: cost - 0.5, stock: 1 }, { ...cfg, roundMode });
        expect(r.suggested).toBeGreaterThanOrEqual(cost);
      }
    }
  });
});

describe('normSettings', () => {
  it('fills defaults and clamps bad input', () => {
    const s = normSettings({ targetMargin: -5, windowDays: 0, roundMode: 'bogus' });
    expect(s.targetMargin).toBeGreaterThanOrEqual(s.minMargin); // clamped up, never negative
    expect(s.windowDays).toBeGreaterThanOrEqual(1);
    expect(s.roundMode).toBe('nearest1');
  });
});

describe('suggestPrices', () => {
  it('maps a list', () => {
    const out = suggestPrices([{ id: 1, cost: 100, price: 80, stock: 2 }], cfg);
    expect(out).toHaveLength(1);
    expect(out[0].status).toBe('loss');
  });
});
