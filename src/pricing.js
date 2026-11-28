// ---------- Smart pricing engine (pure, testable) ----------
// Given each item's cost, current price, stock and sales velocity, suggest a
// better price and say why. No DB, no React — the page feeds it plain rows and
// renders the result. Mirrors src/eta.js / src/pay.js in style.
//
// A suggestion is deliberately "convergent": applying it and re-running the
// engine on the new price returns status 'ok' (no endless ratcheting). The page
// also stamps `priceChangedAt` on apply and passes `priceChangedDays`, so the
// hot/stale rules stay quiet during a cooldown and never compound.

export const STATUS = {
  loss: 'بيع بخسارة',
  low: 'هامش ضعيف',
  hot: 'سريع البيع',
  stale: 'راكد',
  ok: 'سليم',
  noCost: 'بدون تكلفة',
};

export const ROUND_MODES = {
  none: 'بدون تقريب',
  nearest1: 'لأقرب جنيه',
  nearest5: 'لأقرب 5',
  nearest10: 'لأقرب 10',
  charm9: 'ينتهي بـ 9 (199، 299)',
};

export const PRICING_DEFAULTS = {
  targetMargin: 30,   // % markup on cost we aim for when fixing a price
  minMargin: 10,      // % below which a price counts as "low margin"
  floorMargin: 5,     // % — never suggest a price below cost + this
  windowDays: 30,     // sales look-back window used for velocity
  staleDays: 60,      // no movement for this many days ⇒ "stale"
  staleDiscount: 15,  // % discount suggested to move stale stock
  hotMinSold: 5,      // min units sold in the window to count as "hot"
  hotCoverDays: 14,   // stock lasts fewer than this many days ⇒ "hot"
  hotMarkup: 8,       // % markup suggested for hot, low-cover items
  cooldownDays: 30,   // skip hot/stale if the price changed within this many days
  roundMode: 'nearest1',
};

export function normSettings(s = {}) {
  const d = PRICING_DEFAULTS;
  const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  };
  const minMargin = Math.max(0, num(s.minMargin, d.minMargin));
  return {
    // target must never sit below the min, or loss/low fixes wouldn't converge
    targetMargin: Math.max(minMargin, num(s.targetMargin, d.targetMargin)),
    minMargin,
    floorMargin: Math.max(0, num(s.floorMargin, d.floorMargin)),
    windowDays: Math.max(1, num(s.windowDays, d.windowDays)),
    staleDays: Math.max(1, num(s.staleDays, d.staleDays)),
    staleDiscount: Math.min(90, Math.max(0, num(s.staleDiscount, d.staleDiscount))),
    hotMinSold: Math.max(1, num(s.hotMinSold, d.hotMinSold)),
    hotCoverDays: Math.max(1, num(s.hotCoverDays, d.hotCoverDays)),
    hotMarkup: Math.max(0, num(s.hotMarkup, d.hotMarkup)),
    cooldownDays: Math.max(0, num(s.cooldownDays, d.cooldownDays)),
    roundMode: ROUND_MODES[s.roundMode] ? s.roundMode : d.roundMode,
  };
}

const marginOf = (cost, price) => (cost > 0 ? ((price - cost) / cost) * 100 : 0);

// Round a positive price. `dir` controls the bias: 'up' when raising a price
// (so we never land under the target margin), 'near' otherwise.
export function roundPrice(v, mode = 'nearest1', dir = 'near') {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (mode === 'none') return Math.round(n * 100) / 100;
  const step = mode === 'nearest5' ? 5 : mode === 'nearest10' ? 10 : mode === 'charm9' ? 10 : 1;
  let r;
  if (dir === 'up') r = Math.ceil(n / step) * step;
  else if (dir === 'down') r = Math.floor(n / step) * step;
  else r = Math.round(n / step) * step;
  if (mode === 'charm9') {
    r -= 1; if (r <= 0) r = 9;           // 195 → 199, 210 → 209
    if (dir === 'up' && r < n) r += step; // 200 → 199 would drop below; bump to 209
  }
  return r;
}

// Suggest a price for one item. `row` = { id, name, cost, price, wholesale,
// stock, soldQty, idleDays, priceChangedDays }. Returns the row enriched with
// { margin, velocity, daysCover, status, statusLabel, suggested, newMargin, delta }.
export function suggestOne(row, settings) {
  const st = normSettings(settings);
  const cost = Number(row.cost) || 0;
  const price = Number(row.price) || 0;
  const stock = Number(row.stock) || 0;
  const soldQty = Number(row.soldQty) || 0;
  const idleDays = row.idleDays == null ? null : Number(row.idleDays);
  const priceChangedDays = row.priceChangedDays == null ? null : Number(row.priceChangedDays);
  const margin = marginOf(cost, price);
  const velocity = soldQty / st.windowDays;
  const daysCover = velocity > 0 ? stock / velocity : Infinity;

  const base = {
    id: row.id, name: row.name, cost, price, stock, soldQty,
    wholesale: Number(row.wholesale) || 0, idleDays, margin, velocity, daysCover,
  };

  if (cost <= 0) {
    return { ...base, status: 'noCost', statusLabel: STATUS.noCost, suggested: price, newMargin: margin, delta: 0 };
  }

  const target = cost * (1 + st.targetMargin / 100);
  // Floor a suggestion at the MIN margin too, so a stale discount can't land in
  // "low margin" territory and bounce back as a raise next time.
  const floor = cost * (1 + Math.max(st.floorMargin, st.minMargin) / 100);
  // A price touched within the cooldown is left alone by the hot/stale rules,
  // so applying a suggestion can't immediately trigger another.
  const cooled = priceChangedDays == null || priceChangedDays >= st.cooldownDays;
  const isHot = cooled && soldQty >= st.hotMinSold && stock > 0 && daysCover < st.hotCoverDays;
  const isStale = cooled && stock > 0 && idleDays != null && idleDays >= st.staleDays;

  let status, raw, dir;
  if (price < cost) { status = 'loss'; raw = target; dir = 'up'; }
  else if (margin < st.minMargin) { status = 'low'; raw = target; dir = 'up'; }
  else if (isHot) { status = 'hot'; raw = price * (1 + st.hotMarkup / 100); dir = 'up'; }
  else if (isStale) { status = 'stale'; raw = price * (1 - st.staleDiscount / 100); dir = 'near'; }
  else { status = 'ok'; raw = price; dir = 'near'; }

  let suggested;
  if (status === 'ok') {
    suggested = price;
  } else {
    raw = Math.max(raw, floor);           // never below cost + floor/min margin
    suggested = roundPrice(raw, st.roundMode, dir);
    if (suggested < floor) suggested = roundPrice(floor, st.roundMode, 'up');
    if (suggested < cost) suggested = roundPrice(cost, st.roundMode, 'up') || Math.ceil(cost);
    // a "stale" row whose floor is at/above the current price has no room to
    // discount — and a rounding that changed nothing isn't a suggestion.
    if ((status === 'stale' && suggested >= price) || suggested === price) {
      status = 'ok'; suggested = price;
    }
  }

  const newMargin = marginOf(cost, suggested);
  return {
    ...base, status, statusLabel: STATUS[status],
    suggested, newMargin, delta: Math.round((suggested - price) * 100) / 100,
  };
}

export function suggestPrices(rows = [], settings) {
  const st = normSettings(settings);
  return (rows || []).map((r) => suggestOne(r, st));
}
