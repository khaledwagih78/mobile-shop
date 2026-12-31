import { beforeEach, describe, it, expect } from 'vitest';
import { db, ensureChartOfAccounts, postSalaryExpense, runPayslip } from '../src/db.js';
import {
  salaryPostingAmount, salaryPostingDay, salaryPostingDescription, findSalaryPosting,
} from '../src/salaryPosting.js';
import { monthlyExpensesSummary } from '../src/monthlyExpenses.js';

async function reset() {
  await Promise.all(db.tables.map((t) => t.clear()));
  try { localStorage.clear(); } catch { /* ignore */ }
}

beforeEach(async () => { await reset(); await ensureChartOfAccounts(); });

describe('salaryPosting helpers', () => {
  it('amount = basic + bonus − deductions, advances excluded', () => {
    // محمد شحات — December 2026: 4,000 + 0 − 1,677 = 2,323 (advances 575 excluded)
    expect(salaryPostingAmount({ base: 4000, bonus: 0, deduction: 1677 })).toBe(2323);
  });
  it('posting day: today for current month, last day for past month', () => {
    expect(salaryPostingDay('2026-12', '2026-12-31')).toBe('2026-12-31');
    expect(salaryPostingDay('2026-11', '2026-12-31')).toBe('2026-11-30');
    expect(salaryPostingDay('2027-02', '2027-03-05')).toBe('2027-02-28');
  });
  it('description names employee and month', () => {
    expect(salaryPostingDescription('محمد شحات', '2026-12')).toContain('مرتب محمد شحات');
    expect(salaryPostingDescription('محمد شحات', '2026-12')).toContain('2026');
  });
  it('finds by link fields, then by exact description fallback', () => {
    const linked = [{ id: 1, category: 'رواتب', description: 'x', day: '2026-12-31', salaryEmployeeId: 7, salaryMonth: '2026-12' }];
    expect(findSalaryPosting(linked, 7, '2026-12', 'محمد شحات')?.id).toBe(1);
    const desc = salaryPostingDescription('محمد شحات', '2026-12');
    const legacy = [{ id: 2, category: 'رواتب', description: desc, day: '2026-12-31' }];
    expect(findSalaryPosting(legacy, 7, '2026-12', 'محمد شحات')?.id).toBe(2);
    expect(findSalaryPosting(legacy, 7, '2026-11', 'محمد شحات')).toBeNull();
  });
});

describe('postSalaryExpense', () => {
  const args = {
    employeeId: 7, employeeName: 'محمد شحات', month: '2026-12',
    amount: 2323, day: '2026-12-31',
    description: salaryPostingDescription('محمد شحات', '2026-12'),
    userName: 'المدير', branchId: 1,
  };

  it('creates one رواتب expense with link fields, journal entry and sync queue', async () => {
    const res = await postSalaryExpense(args);
    expect(res).toMatchObject({ ok: true, created: true, amount: 2323 });
    const expenses = await db.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0]).toMatchObject({
      category: 'رواتب', amount: 2323, day: '2026-12-31',
      salaryEmployeeId: 7, salaryMonth: '2026-12',
    });
    const journals = await db.journalEntries.toArray();
    expect(journals).toHaveLength(1);
    expect(journals[0].totalDebit).toBe(2323);
    expect(journals[0].totalCredit).toBe(2323);
    const queue = await db.syncQueue.toArray();
    expect(queue.some((q) => q.table === 'expenses')).toBe(true);
  });

  it('re-posting same employee+month updates instead of duplicating', async () => {
    await postSalaryExpense(args);
    const res = await postSalaryExpense({ ...args, amount: 2500 });
    expect(res).toMatchObject({ ok: true, created: false, amount: 2500 });
    const expenses = await db.expenses.toArray();
    expect(expenses).toHaveLength(1);
    expect(expenses[0].amount).toBe(2500);
    // accounting: original 2,323 + adjustment 177, both balanced
    const journals = await db.journalEntries.toArray();
    expect(journals).toHaveLength(2);
    for (const j of journals) expect(j.totalDebit).toBe(j.totalCredit);
    expect(journals.reduce((s, j) => s + j.totalDebit, 0)).toBe(2500);
  });

  it('blocks zero or negative amounts', async () => {
    expect(await postSalaryExpense({ ...args, amount: 0 })).toMatchObject({ ok: false });
    expect(await postSalaryExpense({ ...args, amount: -100 })).toMatchObject({ ok: false });
    expect(await db.expenses.count()).toBe(0);
  });
});

describe('monthlyExpensesSummary with posted salary', () => {
  it('counts posted salary once and skips the matching payslip', () => {
    const expenses = [
      { id: 1, day: '2026-12-31', category: 'رواتب', description: 'مرتب محمد شحات — ديسمبر 2026', amount: 2323, salaryEmployeeId: 7, salaryMonth: '2026-12' },
      { id: 2, day: '2026-12-05', category: 'مصروفات يومية', description: 'شاي', amount: 100 },
    ];
    const payslips = [
      { id: 1, month: '2026-12', employeeId: 7, employeeName: 'محمد شحات', net: 1748, status: 'posted', day: '2026-12-31' },
      { id: 2, month: '2026-12', employeeId: 8, employeeName: 'أحمد', net: 3000, status: 'posted', day: '2026-12-31' },
    ];
    const r = monthlyExpensesSummary(expenses, payslips, '2026-12');
    expect(r.expensesTotal).toBe(100);
    expect(r.salariesTotal).toBe(2323 + 3000);
    expect(r.total).toBe(100 + 2323 + 3000);
    expect(r.rows).toHaveLength(3);
  });
});

describe('a salary is paid once: payroll or posting', () => {
  const post = { employeeId: 7, employeeName: 'x', month: '2026-12', amount: 4000, description: 'd', branchId: 1 };
  const slip = { employeeId: 7, employeeName: 'x', month: '2026-12', basic: 4000, branchId: 1 };

  it('refuses posting after a payslip', async () => {
    await runPayslip(slip);
    expect(await postSalaryExpense(post)).toMatchObject({ ok: false, reason: 'payslip' });
    expect(await db.expenses.count()).toBe(0);
  });

  it('refuses a payslip after posting, and a second payslip', async () => {
    await postSalaryExpense(post);
    await expect(runPayslip(slip)).rejects.toThrow('مُرحّل');
    await runPayslip({ ...slip, month: '2026-11' });
    await expect(runPayslip({ ...slip, month: '2026-11' })).rejects.toThrow('اتصرف قبل كده');
  });
});
