// Read-only operational reporting from invoice-time sales/return costs and
// posted shop expenses. Not a general ledger P&L or a physical drawer count.
const numeric = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== ''
  && Number.isFinite(Number(value));
const n = value => numeric(value) ? Number(value) : 0;
const round = value => Math.sign(value) * (Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100);

export const CHANNELS = Object.freeze({
  all: 'كل المبيعات', wholesale: 'جملة', retail: 'قطاعي', unclassified: 'غير مصنّف',
});
export const saleChannel = row => ['wholesale', 'retail'].includes(row.saleChannel) ? row.saleChannel : 'unclassified';

export function inReportRange(row, { from = '', to = '', branchId = null } = {}) {
  const day = row.day || row.createdAt?.slice(0, 10);
  return Boolean(day && (!from || day >= from) && (!to || day <= to)
    && (branchId == null || (row.branchId || 1) === branchId));
}

export function invoiceContribution(invoice) {
  const sign = invoice.type === 'sale_return' ? -1 : 1;
  const lines = Array.isArray(invoice.lines) ? invoice.lines : [];
  const bases = lines.map(l => n(l.qty) * n(l.price));
  const base = bases.reduce((sum, x) => sum + x, 0);
  // Match the document's posted amount first (including any rounding/clamping),
  // but don't count VAT as revenue. Without a total, use subtotal less discount.
  const subtotal = numeric(invoice.subtotal) ? n(invoice.subtotal) : base;
  const net = round(Math.max(0, numeric(invoice.total)
    ? n(invoice.total) - n(invoice.tax)
    : subtotal - n(invoice.discount)));
  // Cumulative allocation eliminates the rounding drift of independently
  // rounding shares. A legacy unmatched total stays in a separate row.
  let cumulative = 0;
  let prevRevenue = 0;
  let totalCost = 0;
  let postedCost = 0;
  const detail = lines.map((l, idx) => {
    cumulative += bases[idx];
    const revenue = base > 0 ? round(net * cumulative / base) : 0;
    const previousCost = postedCost;
    const unknownCost = (l.itemId != null && (!numeric(l.cost) || Number(l.cost) <= 0)) || (!numeric(l.qty) && n(l.price) !== 0);
    totalCost += n(l.qty) * n(l.cost);
    postedCost = round(totalCost);
    const result = {
      itemId: l.itemId ?? null, name: l.name || (l.itemId != null ? 'صنف' : 'خدمات وأخرى'),
      revenue: round(sign * (revenue - prevRevenue)), knownCost: round(sign * (postedCost - previousCost)), unknownCost,
      qty: l.itemId == null ? 0 : sign * n(l.qty) * (n(l.factor) || 1),
    };
    prevRevenue = revenue;
    return result;
  });
  if (round(net - prevRevenue) !== 0) {
    detail.push({ itemId: null, name: 'إيراد غير موزّع على بنود', revenue: round(sign * (net - prevRevenue)),
      knownCost: 0, unknownCost: !lines.length, qty: 0 });
  }
  const unknownCost = detail.some(l => l.unknownCost) || !lines.length;
  const cost = unknownCost ? null : round(sign * postedCost);
  return { invoice, sign, lines: detail, revenue: sign * net, cost, unknownCost,
    profit: cost == null ? null : round(sign * net - cost) };
}

const sum = (list, read) => round(list.reduce((total, row) => total + read(row), 0));

export function buildBusinessReport({ invoices = [], expenses = [], payslips = [], payments = [],
  from, to, branchId, channel = 'all' } = {}) {
  const range = { from, to, branchId };
  const allDocs = invoices.filter(i => (i.type === 'sale' || i.type === 'sale_return') && i.status === 'active'
    && inReportRange(i, range));
  const docs = allDocs.filter(i => channel === 'all' || saleChannel(i) === channel).map(invoiceContribution);
  const sales = docs.filter(d => d.sign === 1);
  const returns = docs.filter(d => d.sign === -1);
  const rows = new Map();
  const customers = new Map();
  for (const doc of docs) {
    const { invoice: i } = doc;
    const cKey = i.partyId ?? 'cash';
    const c = customers.get(cKey) || { id: cKey, name: i.partyName || 'بدون عميل مسمّى', revenue: 0,
      knownCost: 0, unknownCost: false, sales: 0, returns: 0 };
    c.revenue += doc.revenue;
    c.knownCost += doc.cost ?? 0;
    c.unknownCost ||= doc.unknownCost;
    c[doc.sign === 1 ? 'sales' : 'returns']++;
    customers.set(cKey, c);
    doc.lines.forEach((l, idx) => {
      const id = l.itemId != null ? l.itemId : 'other:' + l.name;
      const r = rows.get(id) || { id, itemId: l.itemId, name: l.name, qty: 0, revenue: 0, knownCost: 0, unknownCost: false,
        soldQty: 0, soldAmount: 0, history: new Map() };
      r.revenue += l.revenue;
      r.knownCost += l.knownCost;
      r.unknownCost ||= l.unknownCost;
      r.qty += l.qty;
      // Every saved line stays its own record. Sale lines (not returns) also feed the
      // average selling price and the per-day price history, in base units, before discount.
      const src = doc.invoice.lines?.[idx];
      if (doc.sign === 1 && l.itemId != null && src && n(src.qty) > 0 && numeric(src.price)) {
        const factor = n(src.factor) || 1;
        const unitPrice = n(src.price) / factor;
        const baseQty = n(src.qty) * factor;
        r.soldQty += baseQty;
        r.soldAmount += baseQty * unitPrice;
        const day = doc.invoice.day || doc.invoice.createdAt?.slice(0, 10) || '';
        const key = day + '|' + round(unitPrice);
        const h = r.history.get(key) || { day, price: round(unitPrice), qty: 0, lines: 0, numbers: new Set() };
        h.qty += baseQty;
        h.lines++;
        if (doc.invoice.number) h.numbers.add(doc.invoice.number);
        r.history.set(key, h);
      }
      rows.set(id, r);
    });
  }
  const finish = ({ history, soldQty, soldAmount, ...r }) => ({ ...r, revenue: round(r.revenue), cost: r.unknownCost ? null : round(r.knownCost),
    ...(history ? {
      avgPrice: soldQty > 0 ? round(soldAmount / soldQty) : null,
      priceHistory: [...history.values()].map(h => ({ ...h, numbers: [...h.numbers] }))
        .sort((a, b) => b.day.localeCompare(a.day) || b.price - a.price),
    } : {}),
    profit: r.unknownCost ? null : round(r.revenue - r.knownCost),
    margin: r.unknownCost || r.revenue <= 0 ? null : (r.revenue - r.knownCost) / r.revenue * 100 });
  const postedExpenses = expenses.filter(e => (!e.status || e.status === 'posted' || e.status === 'active') && inReportRange(e, range));
  const postedSalaries = payslips.filter(p => (!p.status || p.status === 'posted') && inReportRange(p, range));
  const salaryTotal = sum(postedSalaries, p => Math.max(0, n(p.net)));
  const operatingExpenses = round(sum(postedExpenses, e => n(e.amount)) + salaryTotal);
  const revenue = sum(docs, d => d.revenue);
  const missingCost = docs.filter(d => d.unknownCost).length;
  const cost = missingCost ? null : sum(docs, d => d.cost);
  const grossProfit = cost == null ? null : round(revenue - cost);
  const customerPayments = channel === 'all'
    ? payments.filter(p => p.partyType === 'customer' && (!p.status || p.status === 'posted' || p.status === 'active') && inReportRange(p, range)) : [];
  const paidSales = sum(sales, d => n(d.invoice.paid));
  const collectedPayments = sum(customerPayments, p => n(p.amount));
  const missingPaid = sales.filter(d => !numeric(d.invoice.paid)).length + customerPayments.filter(p => !numeric(p.amount)).length;
  const missingExpenses = postedExpenses.some(e => !numeric(e.amount)) || postedSalaries.some(p => !numeric(p.net));
  return {
    docs, sales, returns, postedExpenses, postedSalaries, customerPayments, revenue,
    revenueBeforeReturns: sum(sales, d => d.revenue), refundedRevenue: -sum(returns, d => d.revenue),
    grossProfit, cost, missingCost, expenseTotal: channel === 'all' && !missingExpenses ? operatingExpenses : null, salaryTotal,
    operatingProfit: channel !== 'all' || grossProfit == null || missingExpenses ? null : round(grossProfit - operatingExpenses),
    paidSales, collectedPayments, cashIn: channel === 'all' && !missingPaid ? round(paidSales + collectedPayments) : null,
    items: [...rows.values()].map(finish), customers: [...customers.values()].map(finish),
    unclassified: allDocs.filter(i => saleChannel(i) === 'unclassified').length,
  };
}

export function reorderAdvice({ invoices, items, from, to, branchId, stockOf }) {
  const sold = new Map();
  for (const doc of invoices) {
    if (!inReportRange(doc, { from, to, branchId }) || doc.status !== 'active'
        || (doc.type !== 'sale' && doc.type !== 'sale_return')) continue;
    const sign = doc.type === 'sale_return' ? -1 : 1;
    for (const line of doc.lines || []) if (line.itemId != null) {
      sold.set(line.itemId, (sold.get(line.itemId) || 0) + sign * n(line.qty) * (n(line.factor) || 1));
    }
  }
  return items.flatMap(item => {
    const stock = stockOf(item, branchId);
    const min = Math.max(0, n(item.minStock));
    const demand = Math.max(0, sold.get(item.id) || 0);
    if (stock > min && (demand === 0 || stock > demand * 7 / 30)) return [];
    if (!min && !demand && stock >= 0) return [];
    return [{ item, stock, qty: Math.max(1, Math.ceil(Math.max(min, demand) - stock)),
      daysLeft: demand > 0 ? stock / demand * 30 : Infinity }];
  }).sort((a, b) => a.daysLeft - b.daysLeft || a.stock - b.stock);
}
