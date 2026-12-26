import { describe, it, expect } from 'vitest';
import { answerQuestion, resolvePeriod, sameDaysLastMonth } from '../src/voiceQuery';

const TODAY = '2026-12-22';
const sale = (over) => ({ type: 'sale', status: 'active', branchId: 1, lines: [], ...over });
const data = {
  profitUnlocked: true,
  today: TODAY, branchId: 1, branchName: 'الفرع الرئيسي',
  stockOf: (it) => it.stock || 0,
  invoices: [
    sale({ day: TODAY, partyId: 1, partyName: 'أحمد', total: 200, paid: 200,
      lines: [{ itemId: 1, name: 'شاشة A10', qty: 2, price: 100, cost: 60, factor: 1 }] }),
    sale({ day: '2026-12-10', partyId: 2, partyName: 'سمير', total: 500, paid: 300,
      lines: [{ itemId: 2, name: 'شاحن', qty: 10, price: 50, cost: 30, factor: 1 }] }),
    sale({ day: '2026-11-15', partyId: 1, partyName: 'أحمد', total: 1000, paid: 1000,
      lines: [{ itemId: 1, name: 'شاشة A10', qty: 10, price: 100, cost: 60, factor: 1 }] }),
    sale({ day: TODAY, partyId: 1, partyName: 'أحمد', status: 'cancelled', total: 9999,
      lines: [{ itemId: 1, name: 'شاشة A10', qty: 99, price: 100, cost: 60, factor: 1 }] }),
    { type: 'purchase', status: 'active', branchId: 1, day: TODAY, partyId: 1, partyName: 'المحل الجديد', total: 400, paid: 400, lines: [] },
    { type: 'purchase', status: 'active', branchId: 1, day: '2026-12-05', partyId: 2, partyName: 'مورد تاني', total: 900, paid: 900, lines: [] },
  ],
  expenses: [{ day: TODAY, branchId: 1, amount: 30, status: 'posted' }],
  payslips: [], payments: [],
  customers: [
    { id: 1, name: 'أحمد', balance: 0 },
    { id: 2, name: 'سمير', balance: 200, phone: '0100' },
    { id: 3, name: 'محمود', balance: 750 },
  ],
  suppliers: [{ id: 1, name: 'المحل الجديد', balance: 1200 }],
  items: [
    { id: 1, name: 'شاشة A10', category: 'شاشات', costPrice: 60, stock: 5, minStock: 3 },
    { id: 2, name: 'شاحن', category: 'اكسسوارات', costPrice: 30, stock: 1, minStock: 5 },
    { id: 3, name: 'جراب قديم', category: 'اكسسوارات', costPrice: 20, stock: 10, minStock: 0 },
  ],
  accounts: [
    { id: 10, name: 'الخزينة', cashbox: true, type: 'asset' },
    { id: 11, name: 'البنك', cashbox: true, type: 'asset' },
  ],
  journalEntries: [
    { lines: [{ accountId: 10, debit: 1000 }, { accountId: 99, credit: 1000 }] },
    { lines: [{ accountId: 10, credit: 250 }, { accountId: 98, debit: 250 }] },
    { lines: [{ accountId: 11, debit: 500 }] },
  ],
  installmentPlans: [
    { id: 1, customerId: 2, customerName: 'سمير', branchId: 1, status: 'active',
      installments: [
        { no: 1, dueDate: '2026-11-01', amount: 200, paidAmount: 0, status: 'due' },
        { no: 2, dueDate: '2027-01-01', amount: 200, paidAmount: 0, status: 'due' },
      ] },
  ],
};

describe('resolvePeriod', () => {
  it('maps spoken periods', () => {
    expect(resolvePeriod('أرباح النهارده', TODAY)).toMatchObject({ from: TODAY, to: TODAY });
    expect(resolvePeriod('مبيعات امبارح', TODAY).from).toBe('2026-12-21');
    expect(resolvePeriod('الأسبوع ده', TODAY)).toMatchObject({ from: '2026-12-16', to: TODAY });
    expect(resolvePeriod('الشهر ده', TODAY)).toMatchObject({ from: '2026-12-01', to: TODAY });
    expect(resolvePeriod('آخر 30 يوم', TODAY)).toMatchObject({ from: '2026-11-23', to: TODAY });
    expect(resolvePeriod('الشهر اللي فات', TODAY)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(resolvePeriod('مين أكتر واحد اشترى', TODAY, 'last30').key).toBe('last30');
  });
});

describe('answerQuestion', () => {
  it('profit today = sale profit - expenses, cancelled ignored', () => {
    const a = answerQuestion('أرباحي النهارده كام؟', data);
    expect(a.title).toContain('النهارده');
    expect(a.lines[0]).toContain('50'); // (200-120) - 30
  });
  it('sales last month', () => {
    const a = answerQuestion('مبيعات الشهر اللي فات كام', data);
    expect(a.lines[0]).toContain('1,000');
  });
  it('top customer defaults to last 30 days', () => {
    const a = answerQuestion('مين أكتر واحد اشترى؟', data);
    expect(a.lines[0]).toContain('سمير');
    expect(a.rows[0]).toMatchObject({ name: 'سمير' });
  });
  it('top item this month by qty with value and profit', () => {
    const a = answerQuestion('إيه أكتر بند اتباع الشهر ده؟', data);
    expect(a.lines[0]).toContain('شاحن');
    expect(a.lines[0]).toContain('10');
    expect(a.lines[1]).toContain('500');
  });
  it('cashbox total from ledger', () => {
    const a = answerQuestion('الخزنة فيها كام دلوقتي؟', data);
    expect(a.lines[0]).toContain('1,250');
    expect(a.rows).toHaveLength(2);
  });
  it('customer debts and overdue installments', () => {
    expect(answerQuestion('ليا كام عند العملاء', data).lines[0]).toContain('950');
    const od = answerQuestion('مين متأخر في الأقساط؟', data);
    expect(od.lines[0]).toContain('200');
    expect(od.rows[0].name).toBe('سمير');
  });
  it('supplier debts', () => {
    expect(answerQuestion('عليا كام للموردين', data).lines[0]).toContain('1,200');
  });
  it('unknown question falls back to snapshot with period', () => {
    const a = answerQuestion('عامل إيه؟', data);
    expect(a.title).toContain('ملخص');
    expect(a.speak).toBeTruthy();
  });
});

describe('phase 2', () => {
  it('stale items with trapped value', () => {
    const a = answerQuestion('إيه الأصناف الراكدة اللي ما اتباعتش من شهر؟', data);
    expect(a.lines[0]).toContain('1 صنف');
    expect(a.lines[0]).toContain('200');
    expect(a.rows[0].name).toBe('جراب قديم');
    expect(a.rows[0].note).toContain('ما اتباعش');
  });
  it('sales comparison month vs last month', () => {
    const a = answerQuestion('مبيعات الشهر ده مقارنة بالشهر اللي فات', data);
    expect(a.lines[0]).toContain('700');
    // 1-22 Dec (700) vs 1-22 Nov (1000 on 15 Nov)
    expect(a.lines[0]).toContain('قلت');
    expect(a.lines[0]).toContain('30');
    expect(a.title).toContain('نفس الأيام');
  });
  it('category margin by name', () => {
    const a = answerQuestion('هامش ربح الشاشات كام الشهر ده؟', data);
    expect(a.title).toContain('شاشات');
    expect(a.lines[0]).toContain('40');
  });
  it('named customer with fuzzy spelling', () => {
    const a = answerQuestion('العميل احمد اشترى بكام وعليه كام؟', data);
    expect(a.lines[0]).toContain('1,200');
    expect(a.lines.join(' ')).toContain('مش عليه فلوس');
    expect(a.lines.join(' ')).toContain(TODAY);
  });
  it('named item sold, stock, profit', () => {
    const a = answerQuestion('شاشة A10 اتباع منها كام وفاضل كام؟', data);
    expect(a.lines[0]).toContain('2');
    expect(a.lines.join(' ')).toContain('فاضل');
    expect(a.lines.join(' ')).toContain('5');
  });
  it('top supplier and best weekday', () => {
    expect(answerQuestion('مين أكتر مورد اشتريت منه الشهر ده؟', data).lines[0]).toContain('مورد تاني');
    const d = answerQuestion('إيه أكتر يوم بيتباع فيه آخر 30 يوم؟', data);
    expect(d.rows.length).toBeGreaterThan(0);
    expect(d.lines[0]).toBeTruthy();
  });
  it('follow-ups keep context: previous period and second rank', () => {
    const first = answerQuestion('مين أكتر واحد اشترى الشهر ده؟', data);
    expect(first.lines[0]).toContain('سمير');
    const second = answerQuestion('ومين التاني؟', data, first.context);
    expect(second.lines[0]).toContain('أحمد');
    const prev = answerQuestion('وطب الشهر اللي قبله؟', data, first.context);
    expect(prev.title).toContain('الشهر اللي فات');
    expect(prev.lines[0]).toContain('أحمد');
    const sales = answerQuestion('مبيعات الشهر ده كام؟', data);
    const salesPrev = answerQuestion('وطب الشهر اللي قبله؟', data, sales.context);
    expect(salesPrev.lines[0]).toContain('1,000');
  });
});

describe('phase 3', () => {
  it('compound question answers both, period inherited', () => {
    const a = answerQuestion('أرباحي الشهر ده كام ومين أكتر عميل؟', data);
    expect(a.parts).toHaveLength(2);
    expect(a.parts[0].lines[0]).toContain('250');
    expect(a.parts[1].lines[0]).toContain('سمير');
    expect(a.parts[1].title).toContain('الشهر ده');
    expect(a.speak).toContain('سمير');
  });
  it('single question with و is not split', () => {
    const a = answerQuestion('العميل احمد اشترى بكام وعليه كام؟', data);
    expect(a.parts).toBeUndefined();
    expect(a.lines[0]).toContain('1,200');
  });
  it('depletion forecast list and named item, with disclaimer', () => {
    const a = answerQuestion('إيه الأصناف اللي هتخلص قريب؟', data);
    expect(a.lines[0]).toContain('1 صنف');
    expect(a.rows[0].name).toBe('شاحن');
    expect(a.rows[0].value).toContain('3 يوم');
    expect(a.lines.join(' ')).toContain('تقدير');
    const named = answerQuestion('شاحن هيخلص إمتى؟', data);
    expect(named.lines[0]).toContain('3 يوم');
    expect(named.lines[0]).toContain('2026-12-25');
    const none = answerQuestion('جراب قديم هيخلص إمتى؟', data);
    expect(none.lines[0]).toContain('مش قادر أتوقع');
  });
  it('daily summary: sales, profit, top item, overdue, near depletion', () => {
    const a = answerQuestion('لخص لي اليوم', data);
    const all = a.lines.join(' ');
    expect(all).toContain('200');
    expect(all).toContain('ربح النهارده');
    expect(all).toContain('50');
    expect(all).toContain('شاشة A10');
    expect(all).toContain('متأخرة');
    expect(all).toContain('شاحن');
    expect(a.speak).toContain('شاحن');
  });
  it('top N by spoken number', () => {
    const c = answerQuestion('أكتر 3 عملاء الشهر ده', data);
    expect(c.title).toContain('أكتر 3 عملاء');
    expect(c.rows.map((r) => r.name)).toEqual(['سمير', 'أحمد']);
    const i = answerQuestion('أكتر خمسة بنود الشهر ده', data);
    expect(i.title).toContain('أكتر 5 بنود');
    expect(i.rows).toHaveLength(2);
  });
});

describe('review fixes', () => {
  it('a customer named «علي» does not capture «عليا» or «عليه»', () => {
    const d = { ...data, customers: [...data.customers, { id: 9, name: 'علي', balance: 50 }] };
    expect(answerQuestion('عليا كام للموردين', d).title).toContain('للموردين');
    expect(answerQuestion('مين عليه فلوس', d).title).toContain('اللي ليك');
    expect(answerQuestion('علي عليه كام', d).title).toContain('علي (');
    expect(answerQuestion('وعلي اشترى بكام', d).title).toContain('علي (');
  });
  it('month comparison ignores sales after the same day last month', () => {
    const late = sale({ day: '2026-11-28', total: 5000,
      lines: [{ itemId: 1, name: 'شاشة A10', qty: 50, price: 100, cost: 60, factor: 1 }] });
    const a = answerQuestion('مبيعات الشهر ده مقارنة بالشهر اللي فات',
      { ...data, invoices: [...data.invoices, late] });
    expect(a.lines[1]).toContain('1,000');
  });
  it('caps the comparison at the end of a shorter month', () => {
    expect(sameDaysLastMonth('2027-03-31')).toMatchObject({ from: '2027-02-01', to: '2027-02-28' });
  });
  it('«الشهر اللي قبله» without context means last month', () => {
    expect(answerQuestion('مبيعات الشهر اللي قبله', data).lines[0]).toContain('1,000');
  });
  it('company-wide balances are not labelled with a branch', () => {
    for (const q of ['الخزنة فيها كام', 'ليا كام عند العملاء', 'عليا كام للموردين']) {
      const { title } = answerQuestion(q, data);
      expect(title).toContain('كل الفروع');
      expect(title).not.toContain('الفرع الرئيسي');
    }
  });
});

describe('profit gate in voice answers', () => {
  const locked = { ...data, profitUnlocked: false };
  it('profit question asks for the password and reveals no figure', () => {
    const a = answerQuestion('أرباحي النهارده كام؟', locked);
    expect(a.needsProfitPassword).toBe(true);
    expect(a.lines.join(' ')).not.toContain('50');
    expect(a.speak).not.toContain('50');
  });
  it('margin and profit comparison are locked too', () => {
    expect(answerQuestion('هامش ربح الشاشات كام الشهر ده؟', locked).needsProfitPassword).toBe(true);
    expect(answerQuestion('أرباح الشهر ده مقارنة بالشهر اللي فات', locked).needsProfitPassword).toBe(true);
  });
  it('other answers carry no profit mention while locked', () => {
    const top = answerQuestion('مين أكتر واحد اشترى؟', locked);
    expect(top.lines.join(' ')).not.toContain('ربحه');
    const item = answerQuestion('إيه أكتر بند اتباع الشهر ده؟', locked);
    expect(JSON.stringify(item)).not.toContain('ربح');
    const daily = answerQuestion('لخص لي اليوم', locked);
    expect(daily.needsProfitPassword).toBe(true);
    expect(daily.lines.join(' ')).not.toContain('ربح النهارده بعد');
  });
  it('compound question flags the locked part', () => {
    const a = answerQuestion('أرباحي الشهر ده كام ومين أكتر عميل؟', locked);
    expect(a.needsProfitPassword).toBe(true);
    expect(a.speak).not.toContain('ربحه');
  });
  it('unlocked answers show the profit figure', () => {
    const a = answerQuestion('أرباحي النهارده كام؟', data);
    expect(a.needsProfitPassword).toBeFalsy();
    expect(a.lines[0]).toContain('50');
  });
});
