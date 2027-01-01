import { describe, it, expect, beforeEach } from 'vitest';
import { db, ensureChartOfAccounts, ensureCashboxes, saveInvoice, recordExpense, createCashbox, postCashMovement, createInstallmentPlan, payInstallment } from '../src/db';
import { cashBoxes, branchEntries, branchCashBalance } from '../src/branchCash';

const load = async () => [await db.accounts.toArray(), await db.journalEntries.toArray()];
const sale = (branchId, paid) => saveInvoice({
  type: 'sale', branchId, lines: [{ itemId: null, name: 'خدمة', qty: 1, price: paid }],
  subtotal: paid, discount: 0, total: paid, paid, userName: 'test',
});

describe('branch treasury', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await ensureChartOfAccounts();
    await ensureCashboxes();
  });

  it('keeps each branch cash separate', async () => {
    await sale(1, 500);
    await sale(2, 300);
    await recordExpense({ category: 'أخرى', amount: 100, branchId: 2, userName: 'test' });
    const [accounts, entries] = await load();
    expect(branchCashBalance(accounts, entries, 1)).toBe(500);
    expect(branchCashBalance(accounts, entries, 2)).toBe(200);
  });

  it('counts extra cash boxes but not bank accounts', async () => {
    const box = await createCashbox({ name: 'درج تاني', cbType: 'cash', openingBalance: 50, branchId: 2 });
    await createCashbox({ name: 'بنك', cbType: 'bank', openingBalance: 9000, branchId: 2 });
    const [accounts, entries] = await load();
    expect(cashBoxes(accounts).map((a) => a.id)).toContain(box.id);
    expect(branchCashBalance(accounts, entries, 2)).toBe(50);
  });

  it('treats an entry with no branch as the main branch', async () => {
    const accounts = await db.accounts.toArray();
    const cash = accounts.find((a) => a.role === 'cash');
    const entries = [{ lines: [{ accountId: cash.id, debit: 70, credit: 0 }] }];
    expect(branchCashBalance(accounts, entries, 1)).toBe(70);
    expect(branchEntries(entries, 2)).toEqual([]);
  });

  it('includes manual receipts and payments of that branch only', async () => {
    const accounts0 = await db.accounts.toArray();
    const cash = accounts0.find((a) => a.role === 'cash');
    const capital = accounts0.find((a) => a.role === 'capital');
    await postCashMovement({ cashboxId: cash.id, direction: 'in', counterAccountId: capital.id, amount: 1000, branchId: 2 });
    await postCashMovement({ cashboxId: cash.id, direction: 'out', counterAccountId: capital.id, amount: 400, branchId: 2 });
    const [accounts, entries] = await load();
    expect(branchCashBalance(accounts, entries, 2)).toBe(600);
    expect(branchCashBalance(accounts, entries, 1)).toBe(0);
  });
});

describe('installment collected in another branch', () => {
  beforeEach(async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
    await ensureChartOfAccounts();
    await ensureCashboxes();
  });

  it('goes to the branch that received the money', async () => {
    const customerId = await db.customers.add({ name: 'عميل', balance: 600 });
    const planId = await createInstallmentPlan({ customerId, customerName: 'عميل', total: 600, count: 2, startDate: '2027-01-01', branchId: 1 });
    await payInstallment({ planId: planId.id ?? planId, no: 1, amount: 300, branchId: 2 });
    const [accounts, entries] = await load();
    expect(branchCashBalance(accounts, entries, 2)).toBe(300);
    expect(branchCashBalance(accounts, entries, 1)).toBe(0);
  });
});
