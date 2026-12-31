// Salary → expenses posting helpers.
//
// The amount posted for a month is basic + incentives − deductions.
// Advances (سلف) are excluded on purpose: the cash already went out when the
// advance was paid, and it settles against the salary — posting it again
// would double-count it.

export function salaryPostingAmount({ base = 0, bonus = 0, deduction = 0 } = {}) {
  const amt = (Number(base) || 0) + (Number(bonus) || 0) - (Number(deduction) || 0);
  return Math.round(amt * 100) / 100;
}

// Posting date: today when posting the current month, otherwise the last
// day of the posted month (so a past month lands inside that month).
export function salaryPostingDay(month, todayStr) {
  const ym = String(month || '').slice(0, 7);
  if (ym === String(todayStr || '').slice(0, 7)) return todayStr;
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
}

export function monthLabelAr(month) {
  const [y, m] = String(month || '').split('-').map(Number);
  if (!y || !m) return String(month || '');
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' })
      .format(new Date(y, m - 1, 1));
  } catch {
    return String(month);
  }
}

export function salaryPostingDescription(employeeName, month) {
  return `مرتب ${employeeName} — ${monthLabelAr(month)}`;
}

// Find the expense already posted for this employee+month, if any. New
// postings carry salaryEmployeeId/salaryMonth link fields; fall back to the
// exact description + category for records created before the link existed.
export function findSalaryPosting(expenses = [], employeeId, month, employeeName) {
  const ym = String(month || '').slice(0, 7);
  const linked = expenses.find(
    (e) => Number(e.salaryEmployeeId) === Number(employeeId) && String(e.salaryMonth || '') === ym,
  );
  if (linked) return linked;
  if (!employeeName) return null;
  const desc = salaryPostingDescription(employeeName, ym);
  return expenses.find(
    (e) => e.category === 'رواتب' && e.description === desc && String(e.day || '').slice(0, 7) === ym,
  ) || null;
}

export function isSalaryPostingExpense(e) {
  return !!(e && e.salaryEmployeeId != null && e.salaryMonth);
}
