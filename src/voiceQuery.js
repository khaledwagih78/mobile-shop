// Local, offline understanding of the owner's spoken/typed questions.
// No shop data leaves the device: intent matching is Arabic keyword patterns,
// and every number is computed here from the shop's own records through the
// same business report the Reports screens use.
import { buildBusinessReport } from './businessReport';
import { addDays } from './analytics';
import { money, fmt } from './utils';

// Normalize Egyptian/Arabic text for keyword matching: drop tashkeel, unify
// letter variants, collapse whitespace. Kept space-separated so multi-word
// phrases can match.
export const normQ = (s) => (s || '')
  .replace(/[ً-ْٰ]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ـ/g, '')
  .replace(/[؟?!.،,]/g, ' ')
  .replace(/\s+/g, ' ').trim().toLowerCase();

const has = (t, ...words) => words.some((w) => t.includes(normQ(w)));

// Resolve the spoken period to a concrete day range. `today` is YYYY-MM-DD
// (local). Default depends on the question: rankings look at the last 30
// days, money questions at today.
export function resolvePeriod(raw, today, fallback = 'today') {
  const t = normQ(raw);
  const monthStart = today.slice(0, 8) + '01';
  const lastMonthEnd = addDays(monthStart, -1);
  const lastMonthStart = lastMonthEnd.slice(0, 8) + '01';
  const periods = {
    today: { from: today, to: today, label: 'النهارده' },
    yesterday: { from: addDays(today, -1), to: addDays(today, -1), label: 'امبارح' },
    week: { from: addDays(today, -6), to: today, label: 'آخر 7 أيام' },
    month: { from: monthStart, to: today, label: 'الشهر ده' },
    last30: { from: addDays(today, -29), to: today, label: 'آخر 30 يوم' },
    lastMonth: { from: lastMonthStart, to: lastMonthEnd, label: 'الشهر اللي فات' },
    all: { from: '', to: today, label: 'إجمالي' },
  };
  let key = fallback;
  if (has(t, 'الشهر اللي فات', 'الشهر الماضي', 'الشهر السابق')) key = 'lastMonth';
  else if (has(t, 'اخر 30', 'آخر 30', 'اخر ثلاثين', 'آخر ثلاثين', '30 يوم')) key = 'last30';
  else if (has(t, 'الاسبوع', 'الأسبوع', 'اسبوع')) key = 'week';
  else if (has(t, 'امبارح', 'البارحه', 'أمس')) key = 'yesterday';
  else if (has(t, 'الشهر', 'شهري')) key = 'month';
  else if (has(t, 'كله', 'الكل', 'من الاول', 'من الأول', 'اجمالي كلي')) key = 'all';
  else if (has(t, 'النهارده', 'انهارده', 'اليوم')) key = 'today';
  return { key, ...periods[key] };
}

const inBranch = (r, branchId) => (r.branchId || 1) === branchId;
const inRange = (day, p) => Boolean(day && (!p.from || day >= p.from) && day <= p.to);

// Answer one free-form question. data: { invoices, expenses, payslips,
// payments, customers, suppliers, items, accounts, journalEntries,
// installmentPlans, branchId, branchName, today, stockOf }
export function answerQuestion(raw, data) {
  const {
    invoices = [], expenses = [], payslips = [], payments = [],
    customers = [], suppliers = [], items = [], accounts = [],
    journalEntries = [], installmentPlans = [],
    branchId = 1, branchName = '', today, stockOf = () => 0,
  } = data;
  const t = normQ(raw);
  const suffix = branchName ? ` — ${branchName}` : '';
  const A = (title, big, extra = [], rows = null) => ({
    title, lines: [big, ...extra], rows,
    speak: `${title}: ${big}${extra.length ? '. ' + extra.join('. ') : ''}`,
  });

  const reportFor = (p) => buildBusinessReport({
    invoices, expenses, payslips, payments, from: p.from, to: p.to, branchId,
  });

  // ---- top customer: مين أكتر واحد اشترى ----
  if (has(t, 'اكتر واحد اشتري', 'أكتر واحد اشترى', 'اكتر عميل', 'أكتر عميل', 'افضل عميل', 'أفضل عميل',
    'اكبر عميل', 'مين اشتري اكتر', 'مين اشترى أكتر', 'اعلي عميل', 'أعلى عميل')) {
    const p = resolvePeriod(raw, today, 'last30');
    const r = reportFor(p);
    const rows = r.customers
      .filter((c) => c.id !== 'cash' && c.revenue > 0)
      .sort((a, b) => b.revenue - a.revenue).slice(0, 5);
    if (!rows.length) return A(`أكتر عميل اشترى (${p.label})${suffix}`, 'مفيش مبيعات لعملاء مسجلين في الفترة دي');
    const top = rows[0];
    return A(`أكتر عميل اشترى (${p.label})${suffix}`,
      `${top.name} — ${money(top.revenue)}`,
      [`${top.sales} فاتورة${top.profit != null ? ` · ربحه ${money(top.profit)}` : ''}`],
      rows.map((c) => ({ name: c.name, value: money(c.revenue), note: `${c.sales} فاتورة` })));
  }

  // ---- top item: إيه أكتر بند اتباع ----
  if (has(t, 'اكتر بند', 'أكتر بند', 'اكتر صنف', 'أكتر صنف', 'اكثر مبيعا', 'الأكثر مبيعا',
    'افضل صنف', 'ايه اللي اتباع', 'إيه اللي اتباع', 'اكتر حاجه اتباعت', 'أكتر حاجة اتباعت')) {
    const p = resolvePeriod(raw, today, 'last30');
    const r = reportFor(p);
    const rows = r.items.filter((i) => i.itemId != null && i.qty > 0)
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, 5);
    if (!rows.length) return A(`أكتر بند اتباع (${p.label})${suffix}`, 'مفيش مبيعات في الفترة دي');
    const top = rows[0];
    return A(`أكتر بند اتباع (${p.label})${suffix}`,
      `${top.name} — ${fmt(top.qty)} قطعة`,
      [`قيمته ${money(top.revenue)}${top.profit != null ? ` · ربحه ${money(top.profit)}` : ''}`],
      rows.map((i) => ({
        name: i.name, value: `${fmt(i.qty)} قطعة`,
        note: `${money(i.revenue)}${i.profit != null ? ` · ربح ${money(i.profit)}` : ''}`,
      })));
  }

  // ---- cashbox: الخزنة فيها كام ----
  if (has(t, 'الخزنه', 'الخزنة', 'الدرج', 'الكاش اللي معايا', 'معايا كام كاش')) {
    const boxes = accounts.filter((a) => a.cashbox);
    if (!boxes.length) {
      return A(`الخزنة${suffix}`, 'مفيش خزينة معرفة في الحسابات',
        ['عرّف خزينة من صفحة الخزينة عشان أقدر أقولك رصيدها']);
    }
    const balOf = (acc) => journalEntries.reduce((s, e) => s + (e.lines || [])
      .filter((l) => l.accountId === acc.id)
      .reduce((x, l) => x + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0), 0);
    const rows = boxes.map((b) => ({ name: b.name, balance: Math.round(balOf(b) * 100) / 100 }))
      .sort((a, b) => b.balance - a.balance);
    const total = rows.reduce((s, r) => s + r.balance, 0);
    return A(`الخزنة دلوقتي${suffix}`, money(total), [],
      rows.map((r) => ({ name: r.name, value: money(r.balance), note: '' })));
  }

  // ---- overdue debts / customer debts ----
  if (has(t, 'متاخر', 'متأخر', 'متاخرين', 'متأخرين', 'اقساط متاخره', 'أقساط متأخرة')) {
    const byCustomer = new Map();
    for (const plan of installmentPlans) {
      if (plan.status === 'completed' || !inBranch(plan, branchId)) continue;
      for (const inst of plan.installments || []) {
        const due = Math.round(((inst.amount || 0) - (inst.paidAmount || 0)) * 100) / 100;
        if (due > 0 && inst.dueDate && inst.dueDate < today) {
          const c = byCustomer.get(plan.customerId) || { name: plan.customerName || 'عميل', amount: 0, count: 0, oldest: inst.dueDate };
          c.amount += due; c.count += 1;
          if (inst.dueDate < c.oldest) c.oldest = inst.dueDate;
          byCustomer.set(plan.customerId, c);
        }
      }
    }
    const rows = [...byCustomer.values()].sort((a, b) => b.amount - a.amount).slice(0, 5);
    if (!rows.length) return A(`أقساط متأخرة${suffix}`, 'مفيش أقساط متأخرة');
    const total = rows.reduce((s, r) => s + r.amount, 0);
    return A(`أقساط متأخرة${suffix}`, money(total),
      [`${rows.length} عميل متأخر`],
      rows.map((r) => ({ name: r.name, value: money(r.amount), note: `${r.count} قسط · أقدمها ${r.oldest}` })));
  }
  if ((has(t, ' ليا', 'ليا كام') && !has(t, 'عليا')) || has(t, 'الزباين عليهم', 'العملاء عليهم', 'ديون العملاء', 'مين عليه فلوس', 'الديون') ||
      (has(t, 'العملاء', 'الزباين') && has(t, 'كام', 'فلوس', 'ديون'))) {
    const debtors = customers.filter((c) => (c.balance || 0) > 0)
      .sort((a, b) => b.balance - a.balance);
    const total = debtors.reduce((s, c) => s + c.balance, 0);
    return A(`اللي ليك عند العملاء${suffix}`, money(total),
      debtors.length ? [`${debtors.length} عميل عليه فلوس`] : [],
      debtors.slice(0, 5).map((c) => ({ name: c.name, value: money(c.balance), note: c.phone || '' })));
  }
  if (has(t, 'عليا', 'مديوني', 'لازم ادفع') ||
      (has(t, 'الموردين') && has(t, 'ديون', 'فلوس', 'كام'))) {
    const owing = suppliers.filter((s) => (s.balance || 0) > 0)
      .sort((a, b) => b.balance - a.balance);
    const total = owing.reduce((s, x) => s + x.balance, 0);
    return A(`اللي عليك للموردين${suffix}`, money(total), [],
      owing.slice(0, 5).map((s) => ({ name: s.name, value: money(s.balance), note: '' })));
  }

  // ---- low stock / inventory value (kept from the old page) ----
  if (has(t, 'نواقص', 'ناقص', 'خلص', 'قرب يخلص')) {
    const low = items.filter((it) => stockOf(it, branchId) <= (it.minStock || 0));
    return A(`أصناف ناقصة${suffix}`, `${low.length} صنف`, [],
      low.slice(0, 6).map((it) => ({ name: it.name, value: fmt(stockOf(it, branchId)), note: '' })));
  }
  if (has(t, 'قيمه المخزون', 'قيمة المخزون', 'المخزون كام', 'راس المال في البضاعه')) {
    const val = items.reduce((s, it) => s + stockOf(it, branchId) * (it.costPrice || 0), 0);
    const units = items.reduce((s, it) => s + stockOf(it, branchId), 0);
    return A(`قيمة المخزون${suffix}`, money(val), [`${fmt(units)} قطعة في ${items.length} صنف`]);
  }

  // ---- period money questions ----
  const p = resolvePeriod(raw, today, 'today');
  const r = reportFor(p);
  const purch = invoices.filter((i) => i.type === 'purchase' && i.status === 'active'
    && inBranch(i, branchId) && inRange(i.day || i.createdAt?.slice(0, 10), p));
  const purchTotal = purch.reduce((s, i) => s + (i.total || 0), 0);

  if (has(t, 'مصروف', 'مصاريف', 'صرفت')) {
    return A(`مصروفات ${p.label}${suffix}`,
      r.expenseTotal == null ? 'فيه مصروفات ناقصة البيانات' : money(r.expenseTotal),
      [`${r.postedExpenses.length} عملية`]);
  }
  if (has(t, 'مشتريات', 'اشتريت', 'شريت', 'شراء')) {
    return A(`مشتريات ${p.label}${suffix}`, money(purchTotal), [`${purch.length} فاتورة شراء`]);
  }
  if (has(t, 'ربح', 'ارباح', 'أرباح', 'مكسب', 'كسبت', 'صافي')) {
    if (r.operatingProfit == null) {
      return A(`أرباح ${p.label}${suffix}`, 'مش قادر أحسب الربح بدقة',
        [r.missingCost ? `${r.missingCost} فاتورة من غير تكلفة مسجلة` : 'فيه مصروفات ناقصة البيانات',
          `المبيعات ${money(r.revenue)}`]);
    }
    return A(`أرباح ${p.label}${suffix}`, money(r.operatingProfit),
      [`ربح البيع ${money(r.grossProfit)} − مصروفات ${money(r.expenseTotal)}`,
        `المبيعات ${money(r.revenue)} في ${r.sales.length} فاتورة`]);
  }
  if (has(t, 'عدد', 'كام فاتوره', 'كام فاتورة', 'فواتير')) {
    return A(`عدد فواتير البيع ${p.label}${suffix}`, `${r.sales.length} فاتورة`,
      [`بإجمالي ${money(r.revenueBeforeReturns)}`]);
  }
  if (has(t, 'مبيعات', 'بعت', 'بيع', 'اجمالي', 'إجمالي', 'كام')) {
    return A(`مبيعات ${p.label}${suffix}`, money(r.revenue),
      [`${r.sales.length} فاتورة${r.grossProfit != null ? ` · ربح البيع ${money(r.grossProfit)}` : ''}`]);
  }

  // ---- fallback snapshot ----
  const owed = customers.filter((c) => (c.balance || 0) > 0).reduce((s, c) => s + c.balance, 0);
  const owe = suppliers.filter((s) => (s.balance || 0) > 0).reduce((s, x) => s + x.balance, 0);
  return A(`ملخص ${p.label}${suffix}`, `مبيعات: ${money(r.revenue)}`,
    [`مشتريات: ${money(purchTotal)}`,
      r.operatingProfit != null ? `أرباح بعد المصروفات: ${money(r.operatingProfit)}` : 'الأرباح: تكلفة ناقصة في بعض الفواتير',
      `عليك للموردين: ${money(owe)} · ليك عند العملاء: ${money(owed)}`]);
}
