// Local, offline understanding of the owner's spoken/typed questions.
// No shop data leaves the device: intent matching is Arabic keyword patterns,
// and every number is computed here from the shop's own records through the
// same business report the Reports screens use.
import { buildBusinessReport } from './businessReport';
import { addDays, previousPeriod } from './analytics';
import { money, fmt } from './utils';
import { toFusha, fromFusha } from './voiceFusha';

// Normalize Egyptian/Arabic text for keyword matching: drop tashkeel, unify
// letter variants, collapse whitespace. Kept space-separated so multi-word
// phrases can match.
export const normQ = (s) => (s || '')
  .replace(/[ً-ْٰ]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ـ/g, '')
  .replace(/[؟?!.،,]/g, ' ')
  .replace(/\s+/g, ' ').trim().toLowerCase();

const has = (t, ...words) => words.some((w) => t.includes(normQ(w)));

// Whole-word name match, allowing attached prefixes (و، ب، ل، لل، ال), so a
// customer called «علي» is not found inside «عليا» or «عليه».
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasName = (t, name) =>
  new RegExp(`(^| )(و)?(ب|ل|لل|ال|بال)?${escapeRe(name)}(?= |$)`).test(t);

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
  if (has(t, 'الشهر اللي فات', 'الشهر الماضي', 'الشهر السابق', 'الشهر اللي قبله', 'الشهر اللي قبل ده')) key = 'lastMonth';
  else if (has(t, 'اخر 30', 'آخر 30', 'اخر ثلاثين', 'آخر ثلاثين', '30 يوم')) key = 'last30';
  else if (has(t, 'الاسبوع', 'الأسبوع', 'اسبوع')) key = 'week';
  else if (has(t, 'امبارح', 'البارحه', 'أمس')) key = 'yesterday';
  else if (has(t, 'الشهر', 'شهري')) key = 'month';
  else if (has(t, 'كله', 'الكل', 'من الاول', 'من الأول', 'اجمالي كلي')) key = 'all';
  else if (has(t, 'النهارده', 'انهارده', 'اليوم')) key = 'today';
  return { key, ...periods[key] };
}

export function periodByKey(key, today) {
  return resolvePeriod('', today, key);
}

// The period right before p, same length (month -> last month, today ->
// yesterday), for comparisons and «وطب الشهر اللي قبله؟» follow-ups.
export function previousOf(p, today) {
  if (p.key === 'month') return periodByKey('lastMonth', today);
  if (p.key === 'today') return periodByKey('yesterday', today);
  if (!p.from) return null;
  const prev = previousPeriod(p.from, p.to);
  const labels = { week: 'الـ7 أيام اللي قبلهم', last30: 'الـ30 يوم اللي قبلهم', lastMonth: 'الشهر اللي قبله' };
  return { key: p.key + 'Prev', ...prev, label: labels[p.key] || 'الفترة اللي قبلها' };
}

// 1..today's day number of last month (capped at that month's length).
export function sameDaysLastMonth(today) {
  const last = periodByKey('lastMonth', today);
  const day = last.from.slice(0, 8) + today.slice(8, 10);
  return { key: 'lastMonthSameDays', from: last.from, to: day < last.to ? day : last.to,
    label: 'نفس الأيام من الشهر اللي فات' };
}

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
const toNum = (s) => Number(String(s).replace(/[٠-٩]/g, (d) => AR_DIGITS[d]));

// «من شهر» / «من 60 يوم» / «من أسبوعين» -> days, default 30.
export function staleDays(raw) {
  const t = normQ(raw);
  const m = t.match(/(\d+|[٠-٩]+)\s*(يوم|ايام|أيام|شهر|شهور|اسبوع|أسابيع|اسابيع)/);
  if (m) {
    const n = toNum(m[1]);
    if (/شهر|شهور/.test(m[2])) return n * 30;
    if (/اسبوع|أسابيع|اسابيع/.test(m[2])) return n * 7;
    return n;
  }
  if (has(t, 'شهرين')) return 60;
  if (has(t, 'اسبوعين', 'أسبوعين')) return 14;
  if (has(t, 'من شهر', 'شهر')) return 30;
  if (has(t, 'من اسبوع', 'من أسبوع')) return 7;
  return 30;
}

const inBranch = (r, branchId) => (r.branchId || 1) === branchId;
const inRange = (day, p) => Boolean(day && (!p.from || day >= p.from) && day <= p.to);

// Answer one free-form question. data: { invoices, expenses, payslips,
// payments, customers, suppliers, items, accounts, journalEntries,
// installmentPlans, branchId, branchName, today, stockOf }
// context: the previous answer's context ({intent, period, rank, ...}) so
// follow-ups like «وطب الشهر اللي قبله؟» / «ومين التاني؟» keep the thread.
function answerSingle(raw, data, context = null) {
  const {
    invoices = [], expenses = [], payslips = [], payments = [],
    customers = [], suppliers = [], items = [], accounts = [],
    journalEntries = [], installmentPlans = [],
    branchId = 1, branchName = '', today, stockOf = () => 0, profitUnlocked = false,
  } = data;
  const showProfit = profitUnlocked === true;
  const profitBit = (label, value) => showProfit && value != null ? ` · ${label} ${money(value)}` : '';
  const t = normQ(raw);
  const suffix = branchName ? ` — ${branchName}` : '';
  const A = (title, big, extra = [], rows = null, ctx = null) => ({
    title, lines: [big, ...extra], rows, context: ctx || context, intent: ctx?.intent || null,
    speak: `${title}: ${big}${extra.length ? '. ' + extra.join('. ') : ''}`,
  });

  const lockedAnswer = (title, ctx) => ({ ...A(title, 'الأرباح مخفية حتى إدخال كلمة سر الأرباح', [], null, ctx), needsProfitPassword: true });

  const reportFor = (p) => buildBusinessReport({
    invoices, expenses, payslips, payments, from: p.from, to: p.to, branchId,
  });

  const saleDay = (i) => i.day || i.createdAt?.slice(0, 10) || '';
  const activeSales = invoices.filter((i) => i.type === 'sale' && i.status === 'active' && inBranch(i, branchId));
  const pctText = (cur, prev) => {
    if (cur == null || prev == null) return 'مش قادر أقارن، فيه تكلفة ناقصة';
    if (!prev) return cur ? 'الفترة اللي قبلها كانت صفر' : 'الاتنين صفر';
    const pct = Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
    return `${pct > 0 ? 'زادت' : pct < 0 ? 'قلت' : 'زي ما هي'} ${fmt(Math.abs(pct))}%`;
  };
  const metricOf = (r, metric) => metric === 'profit' ? r.operatingProfit : r.revenue;
  const metricName = (metric) => metric === 'profit' ? 'أرباح' : 'مبيعات';
  // «أكتر 3 عملاء» / «أكتر خمسة بنود» -> N (clamped 2..10), else null.
  const NUM_WORDS = { 'اتنين': 2, 'اثنين': 2, 'تلاته': 3, 'ثلاثه': 3, 'اربعه': 4, 'أربعه': 4, 'خمسه': 5, 'سته': 6, 'سبعه': 7, 'تمانيه': 8, 'تسعه': 9, 'عشره': 10 };
  const parseTopN = () => {
    const m = t.match(/(?:اكتر|أكتر|اعلي|أعلى|افضل|أفضل)\s+(\d+|[٠-٩]+|اتنين|اثنين|تلاته|ثلاثه|اربعه|خمسه|سته|سبعه|تمانيه|تسعه|عشره)(?=\s|$)/)
      || t.match(/(\d+|[٠-٩]+)\s+(?:عملاء|زباين|بنود|اصناف|أصناف)/);
    if (!m) return null;
    const n = NUM_WORDS[m[1]] || toNum(m[1]);
    return n >= 2 ? Math.min(n, 10) : null;
  };

  const topCustomerAnswer = (p, rank = 0, limit = 5, explicitN = false) => {
    const r = reportFor(p);
    const rows = r.customers.filter((c) => c.id !== 'cash' && c.revenue > 0)
      .sort((a, b) => b.revenue - a.revenue).slice(0, limit);
    const ctx = { intent: 'topCustomer', period: p, rank };
    if (!rows.length) return A(`أكتر عميل اشترى (${p.label})${suffix}`, 'مفيش مبيعات لعملاء مسجلين في الفترة دي', [], null, ctx);
    const top = rows[Math.min(rank, rows.length - 1)];
    const label = explicitN && rank === 0 ? `أكتر ${limit} عملاء اشتروا`
      : rank === 0 ? 'أكتر عميل اشترى' : `العميل رقم ${rank + 1} في الشراء`;
    return A(`${label} (${p.label})${suffix}`, `${top.name} — ${money(top.revenue)}`,
      [`${top.sales} فاتورة${profitBit('ربحه', top.profit)}`],
      rows.map((c) => ({ name: c.name, value: money(c.revenue), note: `${c.sales} فاتورة` })), ctx);
  };
  const topItemAnswer = (p, rank = 0, limit = 5, explicitN = false) => {
    const r = reportFor(p);
    const rows = r.items.filter((i) => i.itemId != null && i.qty > 0)
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue).slice(0, limit);
    const ctx = { intent: 'topItem', period: p, rank };
    if (!rows.length) return A(`أكتر بند اتباع (${p.label})${suffix}`, 'مفيش مبيعات في الفترة دي', [], null, ctx);
    const top = rows[Math.min(rank, rows.length - 1)];
    const label = explicitN && rank === 0 ? `أكتر ${limit} بنود اتباعت`
      : rank === 0 ? 'أكتر بند اتباع' : `البند رقم ${rank + 1} في البيع`;
    return A(`${label} (${p.label})${suffix}`, `${top.name} — ${fmt(top.qty)} قطعة`,
      [`قيمته ${money(top.revenue)}${profitBit('ربحه', top.profit)}`],
      rows.map((i) => ({ name: i.name, value: `${fmt(i.qty)} قطعة`, note: `${money(i.revenue)}${profitBit('ربح', i.profit)}` })), ctx);
  };
  const moneyAnswer = (metric, p) => {
    const r = reportFor(p);
    const ctx = { intent: metric, period: p, rank: 0 };
    if (metric === 'profit') {
      if (!showProfit) return lockedAnswer(`أرباح ${p.label}${suffix}`, ctx);
      if (r.operatingProfit == null) return A(`أرباح ${p.label}${suffix}`, 'مش قادر أحسب الربح بدقة',
        [r.missingCost ? `${r.missingCost} فاتورة من غير تكلفة مسجلة` : 'فيه مصروفات ناقصة البيانات', `المبيعات ${money(r.revenue)}`], null, ctx);
      return A(`أرباح ${p.label}${suffix}`, money(r.operatingProfit),
        [`ربح البيع ${money(r.grossProfit)} − مصروفات ${money(r.expenseTotal)}`, `المبيعات ${money(r.revenue)} في ${r.sales.length} فاتورة`], null, ctx);
    }
    return A(`مبيعات ${p.label}${suffix}`, money(r.revenue),
      [`${r.sales.length} فاتورة${profitBit('ربح البيع', r.grossProfit)}`], null, ctx);
  };
  const compareAnswer = (metric, p) => {
    const prev = p.key === 'month' ? sameDaysLastMonth(today) : previousOf(p, today);
    const ctx = { intent: 'compare', metric, period: p, rank: 0 };
    if (metric === 'profit' && !showProfit) return lockedAnswer(`مقارنة أرباح${suffix}`, ctx);
    if (!prev) return A(`مقارنة ${metricName(metric)}${suffix}`, 'مفيش فترة قبلها أقارن بيها', [], null, ctx);
    const cur = metricOf(reportFor(p), metric);
    const before = metricOf(reportFor(prev), metric);
    if (cur == null || before == null) return A(`مقارنة ${metricName(metric)} (${p.label} × ${prev.label})${suffix}`,
      'مش قادر أقارن بدقة', ['فيه تكلفة أو مصروفات ناقصة في واحدة من الفترتين'], null, ctx);
    return A(`مقارنة ${metricName(metric)} (${p.label} × ${prev.label})${suffix}`,
      `${money(cur)} — ${pctText(cur, before)}`,
      [`${prev.label}: ${money(before)} · الفرق ${money(cur - before)}`],
      [{ name: p.label, value: money(cur), note: '' }, { name: prev.label, value: money(before), note: pctText(cur, before) }], ctx);
  };


  // ---- stock depletion forecast: بمعدل بيع آخر 30 يوم (net of returns) ----
  const forecastRows = () => {
    const p30 = periodByKey('last30', today);
    const sold = new Map(reportFor(p30).items
      .filter((i) => i.itemId != null).map((i) => [i.itemId, i.qty]));
    return items.map((it) => {
      const stock = stockOf(it, branchId);
      const sold30 = sold.get(it.id) || 0;
      const rate = sold30 / 30;
      const daysLeft = rate > 0 && stock > 0 ? stock / rate : null;
      return { it, stock, sold30, rate, daysLeft,
        eta: daysLeft != null ? addDays(today, Math.ceil(daysLeft)) : null };
    });
  };
  const findNamed = (list) => list
    .filter((x) => x.name && normQ(x.name).length >= 2 && hasName(t, normQ(x.name)))
    .sort((a, b) => normQ(b.name).length - normQ(a.name).length)[0] || null;

  // ---- overdue installments grouped by customer ----
  const overdueRows = () => {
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
    return [...byCustomer.values()].sort((a, b) => b.amount - a.amount);
  };

  // ---- follow-ups by context: «وطب الشهر اللي قبله؟» / «ومين التاني؟» ----
  const rankWord = { 'التاني': 1, 'الثاني': 1, 'التالت': 2, 'الثالث': 2, 'الرابع': 3, 'الخامس': 4 };
  const rankHit = Object.keys(rankWord).find((w) => t.includes(normQ(w)));
  if (context && rankHit && ['topCustomer', 'topItem', 'topSupplier'].includes(context.intent)) {
    const rank = rankWord[rankHit];
    if (context.intent === 'topCustomer') return topCustomerAnswer(context.period, rank);
    if (context.intent === 'topItem') return topItemAnswer(context.period, rank);
  }
  if (context && has(t, 'اللي قبله', 'اللي قبلها', 'اللي قبل كده', 'قبله', 'قبلها', 'السابق', 'السابقه')
    && !has(t, 'مقارنه', 'مقارنة', 'قارن')) {
    const prev = previousOf(context.period || resolvePeriod(raw, today, 'today'), today);
    if (prev) {
      if (context.intent === 'topCustomer') return topCustomerAnswer(prev, context.rank || 0);
      if (context.intent === 'topItem') return topItemAnswer(prev, context.rank || 0);
      if (context.intent === 'sales' || context.intent === 'profit') return moneyAnswer(context.intent, prev);
      if (context.intent === 'compare') return compareAnswer(context.metric || 'sales', prev);
    }
  }


  // ---- daily summary: لخص لي اليوم (on request only, never automatic) ----
  if (has(t, 'لخص لي اليوم', 'لخصلي اليوم', 'لخص اليوم', 'ملخص اليوم', 'ملخص النهارده',
    'لخص لي النهارده', 'تقرير اليوم', 'ايه اللي حصل النهارده', 'إيه اللي حصل النهارده')) {
    const p = periodByKey('today', today);
    const r = reportFor(p);
    const top = r.items.filter((i) => i.itemId != null && i.qty > 0)
      .sort((a, b) => b.qty - a.qty)[0];
    const od = overdueRows();
    const odTotal = od.reduce((x, c) => x + c.amount, 0);
    const soon = forecastRows()
      .filter((x) => x.daysLeft != null && x.daysLeft <= 14)
      .sort((a, b) => a.daysLeft - b.daysLeft);
    const lines = [
      `مبيعات النهارده ${money(r.revenue)} في ${r.sales.length} فاتورة`,
      !showProfit ? 'الأرباح مخفية حتى إدخال كلمة سر الأرباح' : r.operatingProfit != null ? `ربح النهارده بعد المصروفات ${money(r.operatingProfit)}`
        : 'ربح النهارده مش محسوب بدقة، فيه تكلفة ناقصة',
      top ? `أهم بند اتباع: ${top.name} (${fmt(top.qty)} قطعة)` : 'مفيش بند اتباع النهارده',
      od.length ? `أقساط متأخرة ${money(odTotal)} من ${od.length} عميل` : 'مفيش أقساط متأخرة',
      soon.length ? `قرب يخلص: ${soon.slice(0, 3).map((x) => `${x.it.name} (حوالي ${fmt(Math.ceil(x.daysLeft))} يوم)`).join('، ')}`
        : 'مفيش أصناف قربت تخلص بمعدل البيع الحالي',
    ];
    const ctx = { intent: 'dailySummary', period: p, rank: 0 };
    const answer = A(`ملخص اليوم${suffix}`, lines[0], lines.slice(1),
      soon.slice(0, 5).map((x) => ({ name: x.it.name, value: `${fmt(x.stock)} قطعة`,
        note: `يخلص حوالي ${x.eta} بمعدل البيع الحالي` })), ctx);
    if (!showProfit) answer.needsProfitPassword = true;
    return answer;
  }

  // ---- depletion forecast: إيه اللي هيخلص قريب؟ / صنف هيخلص إمتى؟ ----
  if (has(t, 'هيخلص', 'هتخلص', 'هايخلص', 'هتفضي', 'هتفضى', 'هينفد', 'هتنفد', 'يخلص امتي',
    'يخلص إمتى', 'تخلص امتي', 'تخلص إمتى', 'قربت تخلص', 'قرب يخلص', 'النفاد', 'هيخلصوا', 'هتخلصوا')) {
    const ctx = { intent: 'forecast', period: periodByKey('last30', today), rank: 0 };
    const named = findNamed(items);
    const all = forecastRows();
    if (named) {
      const x = all.find((r) => r.it.id === named.id);
      if (x.stock <= 0) return A(`${named.name} هيخلص إمتى؟${suffix}`, 'خلصان أصلًا، المخزون صفر', [], null, ctx);
      if (x.daysLeft == null) return A(`${named.name} هيخلص إمتى؟${suffix}`,
        `مش قادر أتوقع، ما اتباعش آخر 30 يوم`, [`فاضل ${fmt(x.stock)} قطعة`], null, ctx);
      return A(`${named.name} هيخلص إمتى؟${suffix}`,
        `حوالي ${fmt(Math.ceil(x.daysLeft))} يوم — ${x.eta}`,
        [`فاضل ${fmt(x.stock)} قطعة، اتباع ${fmt(x.sold30)} آخر 30 يوم`,
          'ده تقدير بمعدل البيع الحالي، مش يقين'], null, ctx);
    }
    const soon = all.filter((x) => x.daysLeft != null && x.daysLeft <= 14)
      .sort((a, b) => a.daysLeft - b.daysLeft);
    const out = all.filter((x) => x.stock <= 0 && x.sold30 > 0).length;
    if (!soon.length) return A(`أصناف قربت تخلص${suffix}`,
      'مفيش صنف هيخلص خلال 14 يوم بمعدل البيع الحالي',
      out ? [`فيه ${out} صنف خلصان أصلًا ولسه بيتباع`] : [], null, ctx);
    return A(`أصناف قربت تخلص${suffix}`,
      `${soon.length} صنف هيخلص خلال 14 يوم بمعدل البيع الحالي`,
      ['ده تقدير بمعدل بيع آخر 30 يوم، مش يقين'],
      soon.slice(0, 6).map((x) => ({ name: x.it.name,
        value: `${fmt(x.stock)} قطعة · حوالي ${fmt(Math.ceil(x.daysLeft))} يوم`,
        note: `يخلص حوالي ${x.eta}` })), ctx);
  }

  // ---- stale items: أصناف راكدة ما اتباعتش من شهر ----
  if (has(t, 'راكده', 'راكدة', 'راكد', 'ما اتباعتش', 'متباعتش', 'ما تباعتش', 'نايمه', 'نايمة', 'واقفه', 'واقفة')) {
    const days = staleDays(raw);
    const cutoff = addDays(today, -days);
    const lastSale = new Map();
    for (const inv of activeSales) for (const l of inv.lines || []) {
      if (l.itemId == null) continue;
      const d = saleDay(inv);
      if (d && d > (lastSale.get(l.itemId) || '')) lastSale.set(l.itemId, d);
    }
    const stale = items.map((it) => {
      const stock = stockOf(it, branchId);
      const last = lastSale.get(it.id) || '';
      return { it, stock, last, value: stock * (it.costPrice || 0) };
    }).filter((x) => x.stock > 0 && (!x.last || x.last <= cutoff))
      .sort((a, b) => b.value - a.value);
    const total = stale.reduce((s, x) => s + x.value, 0);
    const ctx = { intent: 'stale', period: { key: 'stale', from: cutoff, to: today, label: `من ${days} يوم` }, rank: 0 };
    if (!stale.length) return A(`أصناف راكدة من ${days} يوم${suffix}`, 'مفيش أصناف راكدة، كله اتباع قريب', [], null, ctx);
    return A(`أصناف راكدة ما اتباعتش من ${days} يوم${suffix}`,
      `${stale.length} صنف — محبوس فيهم ${money(total)}`, [],
      stale.slice(0, 6).map((x) => ({
        name: x.it.name, value: `${fmt(x.stock)} قطعة · ${money(x.value)}`,
        note: x.last ? `آخر بيع ${x.last}` : 'ما اتباعش قبل كده',
      })), ctx);
  }

  // ---- period comparison ----
  if (has(t, 'مقارنه', 'مقارنة', 'قارن', 'زادت ولا قلت', 'زاد ولا قل', 'احسن من', 'أحسن من', 'اعلي من', 'أعلى من')) {
    const metric = has(t, 'ربح', 'ارباح', 'أرباح', 'مكسب') ? 'profit' : 'sales';
    const p = has(t, 'النهارده', 'انهارده', 'امبارح') && !has(t, 'الشهر')
      ? periodByKey('today', today)
      : resolvePeriod(raw, today, 'month');
    return compareAnswer(metric, p.key === 'lastMonth' ? periodByKey('month', today) : p);
  }

  // ---- category margin: هامش ربح الشاشات ----
  if (has(t, 'هامش', 'نسبه ربح', 'نسبة ربح', 'نسبه الربح')) {
    const p = resolvePeriod(raw, today, 'month');
    if (!showProfit) return lockedAnswer(`هامش الربح (${p.label})${suffix}`, { intent:'categoryMargin', period:p, rank:0 });
    const r = reportFor(p);
    const catOf = new Map(items.map((it) => [it.id, it.category || 'بدون فئة']));
    const cats = new Map();
    for (const row of r.items) {
      if (row.itemId == null) continue;
      const cat = catOf.get(row.itemId) || 'بدون فئة';
      const c = cats.get(cat) || { name: cat, revenue: 0, profit: 0, unknown: false };
      c.revenue += row.revenue;
      if (row.profit == null) c.unknown = true; else c.profit += row.profit;
      cats.set(cat, c);
    }
    const rows = [...cats.values()].filter((c) => c.revenue > 0)
      .map((c) => ({ ...c, margin: c.unknown ? null : c.profit / c.revenue * 100 }))
      .sort((a, b) => (b.margin ?? -1) - (a.margin ?? -1));
    const ctx = { intent: 'categoryMargin', period: p, rank: 0 };
    if (!rows.length) return A(`هامش الربح بالفئة (${p.label})${suffix}`, 'مفيش مبيعات في الفترة دي', [], null, ctx);
    const named = rows.find((c) => t.includes(normQ(c.name)));
    const focus = named || rows[0];
    return A(`هامش ربح ${focus.name} (${p.label})${suffix}`,
      focus.margin == null ? 'مش قادر أحسبه، فيه تكلفة ناقصة' : `${fmt(Math.round(focus.margin * 10) / 10)}%`,
      [`مبيعات ${money(focus.revenue)}${focus.unknown ? '' : ` · ربح ${money(focus.profit)}`}`],
      rows.slice(0, 6).map((c) => ({
        name: c.name, value: c.margin == null ? 'تكلفة ناقصة' : `${fmt(Math.round(c.margin * 10) / 10)}%`,
        note: `مبيعات ${money(c.revenue)}`,
      })), ctx);
  }

  // ---- top supplier: أكتر مورد اشتريت منه ----
  if (has(t, 'اكتر مورد', 'أكتر مورد', 'اكبر مورد', 'أكبر مورد', 'المورد اللي بشتري منه')) {
    const p = resolvePeriod(raw, today, 'last30');
    const bySupplier = new Map();
    for (const inv of invoices) {
      if (inv.type !== 'purchase' || inv.status !== 'active' || !inBranch(inv, branchId)
        || !inRange(saleDay(inv), p)) continue;
      const key = inv.partyId ?? inv.partyName ?? 'بدون مورد';
      const s = bySupplier.get(key) || { name: inv.partyName || 'بدون مورد مسمّى', total: 0, count: 0 };
      s.total += inv.total || 0; s.count += 1;
      bySupplier.set(key, s);
    }
    const rows = [...bySupplier.values()].sort((a, b) => b.total - a.total).slice(0, 5);
    const ctx = { intent: 'topSupplier', period: p, rank: 0 };
    if (!rows.length) return A(`أكتر مورد اشتريت منه (${p.label})${suffix}`, 'مفيش مشتريات في الفترة دي', [], null, ctx);
    return A(`أكتر مورد اشتريت منه (${p.label})${suffix}`, `${rows[0].name} — ${money(rows[0].total)}`,
      [`${rows[0].count} فاتورة شراء`],
      rows.map((s) => ({ name: s.name, value: money(s.total), note: `${s.count} فاتورة` })), ctx);
  }

  // ---- best weekday: أكتر يوم بيتباع فيه ----
  if (has(t, 'اكتر يوم', 'أكتر يوم', 'انهي يوم', 'أنهي يوم', 'افضل يوم', 'أفضل يوم', 'يوم بيتباع')) {
    const p = resolvePeriod(raw, today, 'last30');
    const names = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    const byDay = names.map((name) => ({ name, revenue: 0, count: 0 }));
    for (const inv of activeSales) {
      const d = saleDay(inv);
      if (!inRange(d, p)) continue;
      const wd = new Date(d + 'T00:00:00Z').getUTCDay();
      byDay[wd].revenue += inv.total || 0; byDay[wd].count += 1;
    }
    const rows = byDay.filter((d) => d.count > 0).sort((a, b) => b.revenue - a.revenue);
    const ctx = { intent: 'bestDay', period: p, rank: 0 };
    if (!rows.length) return A(`أكتر يوم بيتباع فيه (${p.label})${suffix}`, 'مفيش مبيعات في الفترة دي', [], null, ctx);
    return A(`أكتر يوم بيتباع فيه (${p.label})${suffix}`, `${rows[0].name} — ${money(rows[0].revenue)}`,
      [`${rows[0].count} فاتورة في أيام ${rows[0].name}`],
      rows.map((d) => ({ name: d.name, value: money(d.revenue), note: `${d.count} فاتورة` })), ctx);
  }

  // ---- named customer / item (fuzzy Arabic name match) ----
  const namedCustomer = findNamed(customers);
  const namedItem = findNamed(items);
  const wantsCustomer = has(t, 'عميل', 'زبون', 'اشتري', 'اشترى', 'عليه', 'اخر مره', 'آخر مرة');
  const wantsItem = has(t, 'صنف', 'بند', 'اتباع', 'فاضل', 'مخزون', 'ربحه', 'ربحها');
  if (namedCustomer && (!namedItem || wantsCustomer && !wantsItem
    || normQ(namedCustomer.name).length > normQ(namedItem.name).length)) {
    const p = resolvePeriod(raw, today, 'all');
    const r = reportFor(p);
    const row = r.customers.find((c) => c.id === namedCustomer.id);
    const mine = activeSales.filter((i) => i.partyId === namedCustomer.id);
    const last = mine.map(saleDay).filter(Boolean).sort().pop() || '';
    const ctx = { intent: 'namedCustomer', period: p, rank: 0, id: namedCustomer.id };
    return A(`${namedCustomer.name} (${p.label})${suffix}`,
      row ? `اشترى بـ ${money(row.revenue)}` : 'ما اشتراش في الفترة دي',
      [`${row ? row.sales : 0} فاتورة${profitBit('ربحه', row?.profit)}`,
        last ? `آخر مرة ${last}` : 'مفيش فواتير مسجلة',
        (namedCustomer.balance || 0) > 0 ? `عليه ${money(namedCustomer.balance)} (كل الفروع)` : 'مش عليه فلوس'],
      null, ctx);
  }
  if (namedItem) {
    const p = resolvePeriod(raw, today, 'last30');
    const r = reportFor(p);
    const row = r.items.find((i) => i.itemId === namedItem.id);
    const stock = stockOf(namedItem, branchId);
    const ctx = { intent: 'namedItem', period: p, rank: 0, id: namedItem.id };
    return A(`${namedItem.name} (${p.label})${suffix}`,
      row && row.qty > 0 ? `اتباع ${fmt(row.qty)} قطعة بـ ${money(row.revenue)}` : 'ما اتباعش في الفترة دي',
      [`فاضل في المخزون ${fmt(stock)} قطعة`,
        !showProfit ? 'الأرباح مخفية حتى إدخال كلمة سر الأرباح' : row && row.profit != null ? `ربحه ${money(row.profit)}` : 'ربحه مش محسوب، تكلفة ناقصة أو مفيش بيع'],
      null, ctx);
  }

  // ---- top customer / top item ----
  if (has(t, 'اكتر واحد اشتري', 'أكتر واحد اشترى', 'اكتر عميل', 'أكتر عميل', 'افضل عميل', 'أفضل عميل',
    'اكبر عميل', 'مين اشتري اكتر', 'مين اشترى أكتر', 'اعلي عميل', 'أعلى عميل')
    || (parseTopN() && has(t, 'عملاء', 'زباين', 'عميل'))) {
    return topCustomerAnswer(resolvePeriod(raw, today, 'last30'), 0, parseTopN() || 5, parseTopN() != null);
  }
  if (has(t, 'اكتر بند', 'أكتر بند', 'اكتر صنف', 'أكتر صنف', 'اكثر مبيعا', 'الأكثر مبيعا',
    'افضل صنف', 'ايه اللي اتباع', 'إيه اللي اتباع', 'اكتر حاجه اتباعت', 'أكتر حاجة اتباعت')
    || (parseTopN() && has(t, 'بنود', 'اصناف', 'أصناف', 'بند', 'صنف'))) {
    return topItemAnswer(resolvePeriod(raw, today, 'last30'), 0, parseTopN() || 5, parseTopN() != null);
  }

  // ---- cashbox: الخزنة فيها كام ----
  if (has(t, 'الخزنه', 'الخزنة', 'الدرج', 'الكاش اللي معايا', 'معايا كام كاش')) {
    const boxes = accounts.filter((a) => a.cashbox);
    if (!boxes.length) {
      return A(`الخزنة (كل الفروع)`, 'مفيش خزينة معرفة في الحسابات',
        ['عرّف خزينة من صفحة الخزينة عشان أقدر أقولك رصيدها']);
    }
    const balOf = (acc) => journalEntries.reduce((s, e) => s + (e.lines || [])
      .filter((l) => l.accountId === acc.id)
      .reduce((x, l) => x + (Number(l.debit) || 0) - (Number(l.credit) || 0), 0), 0);
    const rows = boxes.map((b) => ({ name: b.name, balance: Math.round(balOf(b) * 100) / 100 }))
      .sort((a, b) => b.balance - a.balance);
    const total = rows.reduce((s, r) => s + r.balance, 0);
    return A(`الخزنة دلوقتي (كل الفروع)`, money(total), [],
      rows.map((r) => ({ name: r.name, value: money(r.balance), note: '' })));
  }

  // ---- overdue debts / customer debts ----
  if (has(t, 'متاخر', 'متأخر', 'متاخرين', 'متأخرين', 'اقساط متاخره', 'أقساط متأخرة')) {
    const rows = overdueRows().slice(0, 5);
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
    return A(`اللي ليك عند العملاء (كل الفروع)`, money(total),
      debtors.length ? [`${debtors.length} عميل عليه فلوس`] : [],
      debtors.slice(0, 5).map((c) => ({ name: c.name, value: money(c.balance), note: c.phone || '' })));
  }
  if (has(t, 'عليا', 'مديوني', 'لازم ادفع') ||
      (has(t, 'الموردين') && has(t, 'ديون', 'فلوس', 'كام'))) {
    const owing = suppliers.filter((s) => (s.balance || 0) > 0)
      .sort((a, b) => b.balance - a.balance);
    const total = owing.reduce((s, x) => s + x.balance, 0);
    return A(`اللي عليك للموردين (كل الفروع)`, money(total), [],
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
  if (has(t, 'ربح', 'ارباح', 'أرباح', 'مكسب', 'كسبت', 'صافي')) return moneyAnswer('profit', p);
  if (has(t, 'عدد', 'كام فاتوره', 'كام فاتورة', 'فواتير')) {
    return A(`عدد فواتير البيع ${p.label}${suffix}`, `${r.sales.length} فاتورة`,
      [`بإجمالي ${money(r.revenueBeforeReturns)}`]);
  }
  if (has(t, 'مبيعات', 'بعت', 'بيع', 'اجمالي', 'إجمالي', 'كام')) return moneyAnswer('sales', p);

  // ---- fallback snapshot ----
  const owed = customers.filter((c) => (c.balance || 0) > 0).reduce((s, c) => s + c.balance, 0);
  const owe = suppliers.filter((s) => (s.balance || 0) > 0).reduce((s, x) => s + x.balance, 0);
  return A(`ملخص ${p.label}${suffix}`, `مبيعات: ${money(r.revenue)}`,
    [`مشتريات: ${money(purchTotal)}`,
      !showProfit ? 'الأرباح مخفية حتى إدخال كلمة سر الأرباح' : r.operatingProfit != null ? `أرباح بعد المصروفات: ${money(r.operatingProfit)}` : 'الأرباح: تكلفة ناقصة في بعض الفواتير',
      `كل الفروع — عليك للموردين: ${money(owe)} · ليك عند العملاء: ${money(owed)}`]);
}

// ---- compound questions: سؤالان في جملة واحدة ----
// «أرباحي الشهر ده كام ومين أكتر عميل؟» -> two answers, two cards.
// Split only where a new question clearly starts (و + مين/إيه/أرباح/مبيعات/
// الخزنة/لخص, or وكمان/وبعدين/،) so «اشترى بكام وعليه كام» stays one question.
const PERIOD_PHRASE = /(الشهر اللي فات|الشهر ده|آخر 30 يوم|اخر 30 يوم|الأسبوع ده|الاسبوع ده|النهارده|انهارده|امبارح)/;
export function splitCompound(raw) {
  const parts = String(raw || '')
    .split(/\s*،\s*|\s+وكمان\s+|\s+وبعدين\s+|\s+و(?=(?:مين|إيه|ايه|أرباحي|ارباحي|أرباح|ارباح|مبيعاتي|مبيعات|الخزنة|الخزنه|لخص|هامش|أكتر|اكتر)(?=\s|$))/)
    .map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  // a later part without its own period inherits the first part's period
  const inherited = (parts[0].match(PERIOD_PHRASE) || [])[1];
  return parts.map((x, i) => (i > 0 && inherited && !PERIOD_PHRASE.test(x) ? `${x} ${inherited}` : x));
}

// data.style: 'eg' (عامية، الافتراضي) or 'msa' (فصحى).
export function answerQuestion(raw, data, context = null) {
  const answer = answerColloquial(fromFusha(raw), data, context);
  if (data.style !== 'msa') return answer;
  const { customers = [], suppliers = [], items = [], accounts = [], invoices = [] } = data;
  return toFusha(answer, [data.branchName,
    ...[...customers, ...suppliers, ...accounts].map((x) => x.name),
    ...items.flatMap((x) => [x.name, x.category]),
    ...invoices.map((x) => x.partyName)]);
}

function answerColloquial(raw, data, context) {
  const parts = splitCompound(raw);
  if (parts) {
    const answers = [];
    let ctx = context;
    for (const part of parts.slice(0, 3)) {
      const a = answerSingle(part, data, ctx);
      if (a.intent) { answers.push(a); ctx = a.context; }
    }
    if (answers.length >= 2) {
      return {
        title: `${answers.length} إجابات`,
        lines: answers.map((a) => `${a.title}: ${a.lines[0]}`),
        rows: null, parts: answers, context: ctx, intent: 'compound',
        needsProfitPassword: answers.some(a => a.needsProfitPassword),
        speak: answers.map((a) => a.speak).join('. وبعدين، '),
      };
    }
  }
  return answerSingle(raw, data, context);
}
