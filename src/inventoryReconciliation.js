// Read-only calculations. Inventory's current dashboard value is not a
// historical cost ledger: catalog costs and per-branch quantities can change
// without recording historical per-branch valuation snapshots.
const MONEY_SCALE = 100;
const cents = n => Math.round((n + Math.sign(n) * Number.EPSILON) * MONEY_SCALE);
const money = n => n / MONEY_SCALE;
const dayValid = day => {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(day + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
};
const validRange = (from, to) => dayValid(from) && dayValid(to) && from <= to;
const numeric = v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')
  ? Number(v) : NaN;
const legAmount = value => value == null || value === '' ? 0 : numeric(value);
const branchOf = (entry, defaultBranchId) => entry.branchId || defaultBranchId;
const inScope = (entry, branchId, defaultBranchId) =>
  branchId == null || String(branchOf(entry, defaultBranchId)) === String(branchId);

export function buildAccountLedger({
  account, entries = [], from, to, branchId = null, defaultBranchId = 1,
}) {
  if (!account || account.id == null || !validRange(from, to)) return null;
  const creditNormal = ['liability', 'equity', 'revenue'].includes(account.type);
  const sign = creditNormal ? -1 : 1;
  const rows = [];
  const quality = { legacyBranch: 0, legacyStatus: 0, excludedStatus: 0, invalidEntry: 0 };
  for (const entry of entries) {
    const matching = (Array.isArray(entry.lines) ? entry.lines : [])
      .filter(l => String(l.accountId) === String(account.id));
    if (!matching.length || !inScope(entry, branchId, defaultBranchId)) continue;
    // Do not count future journal entries. Undated entries are a data-quality
    // issue: do not silently assume a date or put them in the carry-forward.
    const day = entry.day || entry.date;
    if (!dayValid(day)) { quality.invalidEntry++; continue; }
    if (day > to) continue;
    if (entry.status != null && entry.status !== '' && entry.status !== 'posted') {
      quality.excludedStatus++; continue;
    }
    const legs = matching.map(l => [legAmount(l.debit), legAmount(l.credit)]);
    if (legs.some(([d, c]) => !Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0)) {
      quality.invalidEntry++; continue;
    }
    if (!entry.branchId) quality.legacyBranch++;
    if (!entry.status) quality.legacyStatus++;
    // Group multiple lines of this account per journal document so the drill
    // down is readable while debits and credits are preserved independently.
    const debit = legs.reduce((n, [d]) => n + cents(d), 0);
    const credit = legs.reduce((n, [, c]) => n + cents(c), 0);
    rows.push({
      entry, day, branchId: branchOf(entry, defaultBranchId), legacyBranch: !entry.branchId,
      debit, credit, delta: (debit - credit) * sign,
    });
  }
  // Effective accounting date first, not time at which a backdated entry was
  // created. A stable tie-breaker keeps the running balance deterministic.
  rows.sort((a, b) => a.day.localeCompare(b.day) ||
    String(a.entry.createdAt || '').localeCompare(String(b.entry.createdAt || '')) ||
    String(a.entry.id ?? a.entry.number ?? '').localeCompare(String(b.entry.id ?? b.entry.number ?? '')));
  let balance = 0, opening = 0, debit = 0, credit = 0, explicitOpening = 0, explicitOpeningCount = 0;
  const carryRows = [], periodRows = [];
  for (const row of rows) {
    balance += row.delta;
    const output = { ...row, debit: money(row.debit), credit: money(row.credit),
      delta: money(row.delta), running: money(balance) };
    // Opening entries are already included in the balance: this is just a
    // diagnostic breakdown, never an additional adjustment.
    if (row.entry.refType === 'opening') {
      explicitOpening += row.delta;
      explicitOpeningCount++;
    }
    if (row.day < from) {
      opening += row.delta;
      carryRows.push(output);
    } else {
      debit += row.debit; credit += row.credit;
      periodRows.push(output);
    }
  }
  return {
    account, from, to, branchId, openingBalance: money(opening),
    periodDebit: money(debit), periodCredit: money(credit),
    periodMovement: money((debit - credit) * sign), closingBalance: money(balance),
    explicitOpeningAmount: money(explicitOpening), explicitOpeningCount,
    carryRows, periodRows, quality,
  };
}

export function currentInventoryValue(items = [], branchId = null) {
  let value = 0;
  const issues = { zeroOrMissingCost: [], invalidCostOrQuantity: [], negativeQuantity: [] };
  for (const item of items) {
    // Same quantities as Dashboard's stockOf (the stocks map), not a legacy
    // item.stock field. Across all branches, use every recorded stocks key.
    const stocks = item.stocks || {};
    const rawQuantities = branchId == null ? Object.values(stocks) : [stocks[branchId]];
    const quantities = rawQuantities.map(q => q == null || q === '' ? 0 : numeric(q));
    const nonzero = quantities.some(q => q !== 0);
    if (!nonzero) continue;
    const qty = quantities.reduce((n, q) => n + q, 0);
    const cost = item.costPrice == null || item.costPrice === '' ? 0 : numeric(item.costPrice);
    const info = { id: item.id, name: item.name || item.code || 'صنف', qty, cost };
    if (quantities.some(q => !Number.isFinite(q)) || !Number.isFinite(cost) || cost < 0) {
      issues.invalidCostOrQuantity.push(info);
      continue;
    }
    if (quantities.some(q => q < 0)) issues.negativeQuantity.push(info);
    if (cost === 0) issues.zeroOrMissingCost.push(info);
    value += qty * cost;
  }
  return {
    // Same unrounded quantity × current catalog cost as Dashboard,
    // rounded at the reporting/display boundary. Unknown/invalid values
    // prevent showing a potentially misleading numerical comparison.
    value: issues.invalidCostOrQuantity.length ? null : money(cents(value)),
    issues,
  };
}

export function reconcileInventory({
  accounts = [], items = [], entries = [], stockMoves = [],
  branchId = null, from, to, currentDay, defaultBranchId = 1,
}) {
  const inventoryAccounts = accounts.filter(a => a.role === 'inventory');
  if (!validRange(from, to) || !dayValid(currentDay) || to > currentDay) {
    return { status: 'invalidDate' };
  }
  if (inventoryAccounts.length !== 1 || inventoryAccounts[0].type !== 'asset' || inventoryAccounts[0].id == null) {
    return { status: 'invalidAccount', accountCount: inventoryAccounts.length };
  }
  const ledger = buildAccountLedger({
    account: inventoryAccounts[0], entries, branchId, from, to, defaultBranchId,
  });
  // A transfer changes the quantities in each branch, but the existing
  // production transfer function does not write a branch-level journal.
  // These counts surface evidence to investigate, not a quantified cause.
  const throughDateMoves = stockMoves.filter(m => {
    const day = String(m.createdAt || '').slice(0, 10);
    return inScope(m, branchId, defaultBranchId) && dayValid(day) && day <= to;
  });
  const transferMoves = throughDateMoves.filter(m => m.refType === 'transfer');
  const historical = to !== currentDay;
  const current = historical ? null : currentInventoryValue(items, branchId);
  const delta = current?.value == null || ledger.quality.invalidEntry
    ? null : money(cents(current.value - ledger.closingBalance));
  return {
    status: 'ok', historical, ledger, current, delta,
    stockMoveCount: throughDateMoves.length, transferMoveCount: transferMoves.length,
  };
}
