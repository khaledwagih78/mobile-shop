// ---------- Advanced analytics engine (pure, testable) ----------
// Period-over-period comparison + trend early-warnings + item/customer movement.
// Numbers use the SAME definition as ProfitReports so the pages reconcile:
//   active SALE invoices, branch filter, lines that carry an itemId,
//   revenue = Σ qty×price, cost = Σ qty×cost  (pre-discount, pre-tax — "قيمة الأصناف").
// Dates ('YYYY-MM-DD') and "today" are passed in so tests are deterministic.

// Add n days to a YYYY-MM-DD string (UTC math, tz-safe).
export function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The equal-length window ending the day before `from`.
export function previousPeriod(from, to) {
  const len = Math.max(1, Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1);
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(len - 1));
  return { from: prevFrom, to: prevTo };
}

function isSaleInRange(inv, from, to, branchId) {
  if (!inv || inv.type !== 'sale' || inv.status !== 'active') return false;
  if (branchId != null && (inv.branchId || 1) !== branchId) return false;
  const d = inv.day || '';
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

// Aggregate the key metrics over one window.
export function periodMetrics(invoices, from, to, branchId) {
  let sales = 0, cost = 0, units = 0, orders = 0;
  const custs = new Set();
  for (const inv of invoices || []) {
    if (!isSaleInRange(inv, from, to, branchId)) continue;
    orders += 1;
    if (inv.partyId != null) custs.add(inv.partyId);
    for (const l of (inv.lines || [])) {
      if (l.itemId == null) continue; // skip service/labour lines
      const q = Number(l.qty) || 0;
      sales += q * (Number(l.price) || 0);
      cost += q * (Number(l.cost) || 0);
      units += q * (Number(l.factor) || 1);
    }
  }
  const profit = sales - cost;
  const margin = cost > 0 ? (profit / cost) * 100 : 0; // same convention as marginPct(cost, sales)
  const avgOrder = orders > 0 ? sales / orders : 0;
  return { sales, cost, profit, orders, units, customers: custs.size, avgOrder, margin };
}

// One metric's change. pct is null when there's nothing to compare against.
function delta(cur, prev) {
  const abs = Math.round((cur - prev) * 100) / 100;
  const pct = prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null;
  return { cur, prev, abs, pct, dir: abs > 0 ? 'up' : abs < 0 ? 'down' : 'flat' };
}

// Current window vs the preceding equal-length window.
export function comparePeriods(invoices, from, to, branchId) {
  const prevRange = previousPeriod(from, to);
  const current = periodMetrics(invoices, from, to, branchId);
  const previous = periodMetrics(invoices, prevRange.from, prevRange.to, branchId);
  const deltas = {
    sales: delta(current.sales, previous.sales),
    profit: delta(current.profit, previous.profit),
    orders: delta(current.orders, previous.orders),
    avgOrder: delta(current.avgOrder, previous.avgOrder),
    units: delta(current.units, previous.units),
    customers: delta(current.customers, previous.customers),
    // margin is itself a percentage, so its change is in percentage POINTS
    marginPts: Math.round((current.margin - previous.margin) * 10) / 10,
  };
  return { range: { from, to }, prevRange, current, previous, deltas };
}

// Per-item revenue in each window → biggest risers and fallers.
function revByItem(invoices, from, to, branchId) {
  const m = new Map();
  for (const inv of invoices || []) {
    if (!isSaleInRange(inv, from, to, branchId)) continue;
    for (const l of (inv.lines || [])) {
      if (l.itemId == null) continue;
      const r = m.get(l.itemId) || { name: l.name, rev: 0 };
      r.rev += (Number(l.qty) || 0) * (Number(l.price) || 0);
      r.name = l.name || r.name;
      m.set(l.itemId, r);
    }
  }
  return m;
}

export function itemMovement(invoices, curRange, prevRange, branchId, topN = 5) {
  const cur = revByItem(invoices, curRange.from, curRange.to, branchId);
  const prev = revByItem(invoices, prevRange.from, prevRange.to, branchId);
  const ids = new Set([...cur.keys(), ...prev.keys()]);
  const rows = [];
  for (const id of ids) {
    const c = cur.get(id)?.rev || 0;
    const p = prev.get(id)?.rev || 0;
    rows.push({ id, name: (cur.get(id) || prev.get(id)).name, cur: c, prev: p, change: Math.round((c - p) * 100) / 100 });
  }
  const risers = rows.filter((r) => r.change > 0).sort((a, b) => b.change - a.change).slice(0, topN);
  const fallers = rows.filter((r) => r.change < 0).sort((a, b) => a.change - b.change).slice(0, topN);
  return { risers, fallers };
}

// Customers who bought in the previous window but went silent in the current one.
export function quietCustomers(invoices, curRange, prevRange, branchId, minPrev = 0, topN = 10) {
  const prev = new Map(); // partyId → { name, rev }
  const curOrders = new Set();
  for (const inv of invoices || []) {
    if (inv.partyId == null) continue; // skip cash
    if (isSaleInRange(inv, prevRange.from, prevRange.to, branchId)) {
      const r = prev.get(inv.partyId) || { name: inv.partyName || '', rev: 0 };
      for (const l of (inv.lines || [])) if (l.itemId != null) r.rev += (Number(l.qty) || 0) * (Number(l.price) || 0);
      r.name = inv.partyName || r.name;
      prev.set(inv.partyId, r);
    }
    if (isSaleInRange(inv, curRange.from, curRange.to, branchId)) curOrders.add(inv.partyId);
  }
  return [...prev.entries()]
    .filter(([id, r]) => r.rev > minPrev && !curOrders.has(id))
    .map(([id, r]) => ({ id, name: r.name, prevRev: Math.round(r.rev * 100) / 100 }))
    .sort((a, b) => b.prevRev - a.prevRev)
    .slice(0, topN);
}

// Derive trend warnings. Needs a real previous period + thresholds, so a quiet
// or brand-new shop doesn't get false alarms.
export function earlyWarnings(cmp, { quiet = [], minBaseSales = 1, salesDropPct = 15, marginDropPts = 5 } = {}) {
  const out = [];
  if (!cmp || !cmp.previous || cmp.previous.orders === 0) return out;
  const { current: c, previous: p, deltas: d } = cmp;
  if (p.sales >= minBaseSales && d.sales.pct != null && d.sales.pct <= -salesDropPct) {
    out.push({ level: 'high', key: 'sales', text: `المبيعات انخفضت ${Math.abs(d.sales.pct)}% عن الفترة السابقة` });
  }
  if (p.sales >= minBaseSales && d.marginPts <= -marginDropPts) {
    out.push({ level: 'warn', key: 'margin', text: `هامش الربح نزل ${Math.abs(d.marginPts)} نقطة` });
  }
  if (quiet.length) {
    out.push({ level: 'warn', key: 'quiet', text: `${quiet.length} عميل كانوا بيشتروا ووقفوا في الفترة دي` });
  }
  return out;
}
