// Monthly expenses inquiry: all expense entries of a month plus salary
// payments (payslips) of that month. Salaries paid through Payroll are not
// rows in the expenses table, so they are merged here for display/total.
// A salary already posted to expenses from the employee page (linked with
// salaryEmployeeId/salaryMonth) is counted once, as a salary, and the
// matching payslip is skipped so it never double-counts.
import { isSalaryPostingExpense } from './salaryPosting.js';

export function monthlyExpensesSummary(expenses = [], payslips = [], month) {
  const ym = String(month || '').slice(0, 7);
  const monthExpenses = expenses.filter((e) => String(e.day || '').slice(0, 7) === ym);
  const postedSalaryKeys = new Set(
    monthExpenses
      .filter(isSalaryPostingExpense)
      .map((e) => `${Number(e.salaryEmployeeId)}|${e.salaryMonth}`),
  );
  const rows = monthExpenses.map((e) => ({
    key: `exp-${e.id}`,
    day: e.day,
    category: e.category || 'غير محدد',
    description: e.description || '—',
    amount: Number(e.amount) || 0,
    kind: isSalaryPostingExpense(e) ? 'salary' : 'expense',
  }));
  const salaryRows = payslips
    .filter((p) => (!p.status || p.status === 'posted') && String(p.month || '') === ym)
    .filter((p) => !postedSalaryKeys.has(`${Number(p.employeeId)}|${p.month}`))
    .map((p) => ({
      key: `sal-${p.id}`,
      day: p.day || `${ym}-01`,
      category: 'مرتبات',
      description: `مرتب ${p.employeeName || ''}`.trim(),
      amount: Math.max(0, Number(p.net) || 0),
      kind: 'salary',
    }));
  const all = [...rows, ...salaryRows].sort((a, b) => String(b.day).localeCompare(String(a.day)));
  const expensesTotal = rows.filter((r) => r.kind === 'expense').reduce((s, r) => s + r.amount, 0);
  const salariesTotal = all.filter((r) => r.kind === 'salary').reduce((s, r) => s + r.amount, 0);
  return {
    month: ym,
    rows: all,
    expensesCount: rows.filter((r) => r.kind === 'expense').length,
    salariesCount: all.filter((r) => r.kind === 'salary').length,
    expensesTotal,
    salariesTotal,
    total: expensesTotal + salariesTotal,
  };
}
