import { describe, it, expect } from 'vitest';
import { answerQuestion } from '../src/voiceQuery';

const TODAY = '2026-12-22';
const data = {
  profitUnlocked: true,
  today: TODAY, branchId: 1, branchName: 'الفرع الرئيسي', style: 'msa',
  stockOf: (it) => it.stock,
  invoices: [{ type: 'sale', status: 'active', branchId: 1, day: TODAY, partyId: 1, partyName: 'محل ده', total: 200,
    lines: [{ itemId: 1, name: 'شاحن', qty: 10, price: 20, cost: 10, factor: 1 }] }],
  customers: [{ id: 1, name: 'محل ده', balance: 100 }], suppliers: [{ id: 1, name: 'مورد', balance: 50 }],
  items: [{ id: 1, name: 'شاحن', category: 'اكسسوارات', costPrice: 10, stock: 2, minStock: 5 }],
  accounts: [], journalEntries: [], expenses: [], installmentPlans: [],
};
const COLLOQUIAL = /(^|[^ء-ي])(مفيش|مش|النهارده|امبارح|اللي|دي|ده|هيخلص|دلوقتي|فات|اتباع|زادت ولا|عشان|فاضل)(?=$|[^ء-ي])/;
const questions = ['أرباح النهارده كام', 'مبيعات الشهر ده مقارنة بالشهر اللي فات', 'مين أكتر واحد اشترى؟',
  'إيه أكتر بند اتباع؟', 'الأصناف الراكدة من شهر', 'هامش ربح اكسسوارات', 'أكتر مورد اشتريت منه', 'أكتر يوم بيتباع فيه',
  'الخزنة فيها كام', 'مين متأخر في الأقساط', 'ليا كام عند العملاء', 'عليا كام للموردين', 'الأصناف الناقصة',
  'لخص لي اليوم', 'إيه الأصناف اللي هتخلص قريب؟', 'شاحن هيخلص إمتى؟', 'مبيعات امبارح', 'عامل ايه'];

describe('فصحى mode', () => {
  it.each(questions)('no colloquial wording: %s', (q) => {
    const a = answerQuestion(q, data);
    const text = [a.title, ...a.lines, a.speak, ...(a.rows || []).flatMap((r) => [r.value, r.note])].join(' | ').split('محل ده').join('');
    expect(text).not.toMatch(COLLOQUIAL);
  });
  it('keeps the shop own names untouched', () => {
    expect(answerQuestion('مين أكتر عميل؟', data).lines[0]).toContain('محل ده —');
  });
  it('understands formal questions', () => {
    expect(answerQuestion('من أكثر عميل اشترى هذا الشهر؟', data).title).toContain('أكثر العملاء شراءً (هذا الشهر)');
    expect(answerQuestion('متى سينفد شاحن؟', data).title).toContain('متى سينفد');
  });
  it('colloquial stays the default', () => {
    expect(answerQuestion('مبيعات النهارده', { ...data, style: undefined }).title).toContain('النهارده');
  });
});
