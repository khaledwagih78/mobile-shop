// Treasury per branch. Every journal entry already carries the branch it happened
// in, so a branch's cash is the cash accounts' movement over that branch's entries.
// Nothing extra is stored, and past movements split correctly too.
// Bank accounts are shared by the whole business and are not split.
import { DEFAULT_BRANCH_ID, accountBalance } from './db';

export const isCashBox = (a) => a.role === 'cash' || Boolean(a.cashbox && a.cbType !== 'bank');

export const cashBoxes = (accounts) => accounts.filter(isCashBox);

export const branchEntries = (entries, branchId) =>
  entries.filter((e) => (e.branchId || DEFAULT_BRANCH_ID) === branchId);

export function branchCashBalance(accounts, entries, branchId) {
  const own = branchEntries(entries, branchId);
  const total = cashBoxes(accounts).reduce((s, a) => s + accountBalance(a, own), 0);
  return Math.round(total * 100) / 100;
}
