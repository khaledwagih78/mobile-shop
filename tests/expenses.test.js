import { beforeEach, describe, it, expect } from 'vitest';
import {
  db, ensureChartOfAccounts, recordExpense, updateExpense, deleteExpense, dayOf,
  postRecurringExpenses, saveRecurringExpense, toggleRecurring,
} from '../src/db.js';

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
  localStorage.clear();
  await ensureChartOfAccounts();
});

// Net amount sitting on the expense account.
const booked = async () => (await db.journalEntries.toArray())
  .flatMap((e) => e.lines).filter((l) => l.code === '5200')
  .reduce((s, l) => s + l.debit - l.credit, 0);
const days = async () => (await db.expenses.toArray()).map((e) => e.day).sort();
const template = (over = {}) => ({
  name: 'إيجار', category: 'إيجار', amount: 1000, dayOfMonth: 5, startDate: '2026-01-01',
  endDate: null, maxOccurrences: null, branchId: 1, ...over,
});

describe('expense books', () => {
  it('edit and delete keep the ledger equal to the expense', async () => {
    const id = await recordExpense({ day: '2026-03-01', amount: 100, category: 'صيانة', branchId: 2 });
    await updateExpense(id, { amount: 250 }, 'م');
    expect(await booked()).toBe(250);
    await updateExpense(id, { day: '2026-03-02' }, 'م');
    expect(await booked()).toBe(250);
    expect((await db.expenses.get(id)).branchId).toBe(2);
    await deleteExpense(id, 'م');
    expect(await booked()).toBe(0);
  });
});

describe('recurring expenses', () => {
  it('overlapping runs post each month once, and a deleted month stays deleted', async () => {
    await saveRecurringExpense(template(), '2025-12-31');
    await Promise.all([postRecurringExpenses('2026-02-10'), postRecurringExpenses('2026-02-10')]);
    expect(await days()).toEqual(['2026-01-05', '2026-02-05']);
    const first = (await db.expenses.toArray()).find((e) => e.day === '2026-01-05');
    await deleteExpense(first.id, 'م');
    await postRecurringExpenses('2026-02-10');
    expect(await days()).toEqual(['2026-02-05']);
    expect(await booked()).toBe(1000);
  });

  it('respects the start day', async () => {
    await saveRecurringExpense(template({ startDate: '2026-01-20' }), '2026-02-10');
    expect(await days()).toEqual(['2026-02-05']);
  });

  it('paused months are not charged, and editing does not un-pause', async () => {
    const id = await saveRecurringExpense(template(), '2026-01-10');
    await toggleRecurring(id, '2026-01-10');
    await db.recurringExpenses.update(id, { pausedAt: '2026-01-10' });
    await saveRecurringExpense({ id, ...template({ amount: 1200 }) }, '2026-04-10');
    const paused = await db.recurringExpenses.get(id);
    expect(paused.status).toBe('paused');
    expect(paused.createdAt).toBeTruthy();
    await toggleRecurring(id, '2026-04-05');
    expect(await days()).toEqual(['2026-01-05', '2026-04-05']);
  });

  it('completes an installment plan', async () => {
    const id = await saveRecurringExpense(template({ maxOccurrences: 2 }), '2026-06-10');
    expect(await days()).toEqual(['2026-01-05', '2026-02-05']);
    expect((await db.recurringExpenses.get(id)).status).toBe('completed');
  });
});

describe('dayOf', () => {
  it('uses the local calendar day', () => {
    const justAfterMidnight = new Date(2026, 0, 15, 0, 30).toISOString();
    expect(dayOf(justAfterMidnight)).toBe('2026-01-15');
    expect(dayOf('2026-01-15')).toBe('2026-01-15');
  });
});
