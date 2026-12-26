import { describe, expect, it } from 'vitest';
import { buildAccountLedger, currentInventoryValue, reconcileInventory } from '../src/inventoryReconciliation';

const account = { id: 4, role: 'inventory', code: '1400', type: 'asset' };
const entry = (id, day, debit, credit, branchId = 1, extra = {}) => ({
  id, day, createdAt: day + 'T12:00:00Z', number: 'JV-' + id,
  branchId, status: 'posted', lines: [{ accountId: 4, debit, credit }], ...extra,
});
const base = {
  accounts: [account], from: '2026-12-01', to: '2026-12-23', currentDay: '2026-12-23', branchId: 1,
  items: [{ id: 1, name: 'شاحن', stocks: { 1: 8, 2: 2 }, costPrice: 10 }],
  entries: [
    entry(1, '2026-11-30', 100, 0, 1, { refType: 'opening' }),
    entry(2, '2026-12-01', 0, 20),
    entry(3, '2026-12-01', 20, 0, 2),
    entry(4, '2026-12-24', 200, 0),
  ],
};

describe('inventory reconciliation', () => {
  it('includes pre-period opening in closing; never mistakes period movement for closing', () => {
    const r = reconcileInventory(base);
    expect(r.ledger.openingBalance).toBe(100);
    expect(r.ledger.periodMovement).toBe(-20);
    expect(r.ledger.closingBalance).toBe(80);
    expect(r.ledger.explicitOpeningAmount).toBe(100);
    expect(r.ledger.explicitOpeningCount).toBe(1);
    expect(r.ledger.periodRows[0].running).toBe(80);
    expect(r.ledger.carryRows).toHaveLength(1);
    expect(r.current.value).toBe(80);
    expect(r.delta).toBe(0);
  });

  it('keeps branch and cutoff scope consistent for quantities and accounting', () => {
    const r = reconcileInventory({ ...base, branchId: '2' });
    expect(r.ledger.openingBalance).toBe(0);
    expect(r.ledger.closingBalance).toBe(20);
    expect(r.current.value).toBe(20);
    expect(r.ledger.periodRows.map(x => x.entry.id)).toEqual([3]);
    expect(r.delta).toBe(0);
    const all = reconcileInventory({ ...base, branchId: null });
    expect(all.ledger.closingBalance).toBe(100);
    expect(all.current.value).toBe(100);
  });

  it('shows historical journal balances but refuses to compare current costs to old dates', () => {
    const r = reconcileInventory({ ...base, to: '2026-12-02' });
    expect(r.historical).toBe(true);
    expect(r.current).toBeNull();
    expect(r.delta).toBeNull();
    expect(r.ledger.closingBalance).toBe(80);
  });

  it('requires a unique actual inventory role rather than guessing from an account name or code', () => {
    expect(reconcileInventory({ ...base, accounts: [{ ...account, role: null }] }).status).toBe('invalidAccount');
    expect(reconcileInventory({ ...base, accounts: [account, { ...account, id: 99 }] }).status).toBe('invalidAccount');
    expect(reconcileInventory({ ...base, accounts: [{ ...account, type: 'expense' }] }).status).toBe('invalidAccount');
    expect(reconcileInventory({ ...base, accounts: [{ ...account, code: '1490' }] }).status).toBe('ok');
  });

  it('flags legacy data, excludes unposted/invalid data and avoids showing a misleading gap', () => {
    const legacy = entry(5, '2026-12-02', 3, 0, 1, { branchId: null, status: null });
    const draft = entry(6, '2026-12-03', 100, 0, 1, { status: 'draft' });
    const invalid = entry(7, '2026-12-04', 'oops', 0);
    const r = reconcileInventory({ ...base, entries: [...base.entries, legacy, draft, invalid] });
    expect(r.ledger.quality).toEqual({ legacyBranch: 1, legacyStatus: 1, excludedStatus: 1, invalidEntry: 1 });
    expect(r.ledger.closingBalance).toBe(83);
    expect(r.delta).toBeNull();
    expect(reconcileInventory({ ...base, branchId: 2, entries: [...base.entries, legacy] }).ledger.closingBalance).toBe(20);
  });

  it('flags missing cost, negative stock and invalid current quantity/cost separately', () => {
    const value = currentInventoryValue([
      { id: 1, stocks: { 1: 3 }, costPrice: 0 },
      { id: 2, stocks: { 1: -2 }, costPrice: 10 },
      { id: 3, stocks: { 1: 1, 2: 5 }, costPrice: '5' },
      { id: 4, stocks: { 2: 1 }, costPrice: 'none' },
    ], 1);
    expect(value.value).toBe(-15);
    expect(value.issues.zeroOrMissingCost.map(x => x.id)).toEqual([1]);
    expect(value.issues.negativeQuantity.map(x => x.id)).toEqual([2]);
    expect(value.issues.invalidCostOrQuantity).toHaveLength(0);
    expect(currentInventoryValue([{ id: 5, stocks: { 1: 'invalid' }, costPrice: 2 }], 1).value).toBeNull();
    expect(currentInventoryValue([{ id: 6, stocks: { 1: 2 }, costPrice: -1 }], 1).value).toBeNull();
    expect(currentInventoryValue([{ id: 7, stock: 100, costPrice: 1 }], 1).value).toBe(0);
  });

  it('surfaces transfers in branch scope without claiming a quantified cause', () => {
    const stockMoves = [
      { branchId: 1, refType: 'transfer', createdAt: '2026-11-30T12:00:00Z' },
      { branchId: 2, refType: 'transfer', createdAt: '2026-11-30T12:00:00Z' },
      { branchId: 1, refType: 'transfer', createdAt: '2026-12-24T12:00:00Z' },
    ];
    const r = reconcileInventory({ ...base, stockMoves });
    expect(r.transferMoveCount).toBe(1);
    expect(r.delta).toBe(0);
  });

  it('rejects future, impossible and reversed periods rather than using a fabricated date', () => {
    for (const dates of [
      { to: '2026-12-24' }, { to: '2026-02-30' }, { from: '2026-12-24' }, { from: '' },
    ]) expect(reconcileInventory({ ...base, ...dates }).status).toBe('invalidDate');
  });

  it('uses effective dates before creation dates and normal credit sign in general ledger', () => {
    const result = buildAccountLedger({
      account: { id: 4, type: 'revenue' }, from: '2026-12-01', to: '2026-12-23',
      entries: [
        entry(2, '2026-12-03', 0, 2.35),
        entry(1, '2026-12-02', 0, 1.10, 1, { createdAt: '2026-12-05T00:00:00Z' }),
        entry(3, '2026-11-30', 1, 10),
        entry(4, '2026-12-04', 0, 0, 1, { lines: [
          { accountId: 4, credit: '0.20', debit: 0 }, { accountId: 4, credit: 0, debit: 0.10 },
        ] }),
      ],
    });
    expect(result.openingBalance).toBe(9);
    expect(result.periodRows.map(r => r.entry.id)).toEqual([1, 2, 4]);
    expect(result.periodRows.map(r => r.running)).toEqual([10.1, 12.45, 12.55]);
    expect(result.closingBalance).toBe(12.55);
  });
});
