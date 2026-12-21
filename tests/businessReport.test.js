import { describe, it, expect } from 'vitest';
import { buildBusinessReport, invoiceContribution, reorderAdvice, saleChannel } from '../src/businessReport';
import { comparePeriods } from '../src/analytics';

const day = '2026-12-15';
const row = (x = {}) => ({ id: 1, day, branchId: 1, type: 'sale', status: 'active',
  lines: [{ itemId: 1, qty: 2, price: 100, cost: 60 }],
  discount: 20, tax: 27, total: 207, paid: 100, ...x });

describe('operational business report', () => {
  it('reconciles net sales and gross profit in invoice, item and customer views', () => {
    const invoices = [
      row({ id: 1, partyId: 10, partyName: 'A', saleChannel: 'wholesale' }),
      row({ type: 'sale_return', partyId: 10, id: 2, total: 103.5, tax: 13.5, paid: 103.5,
        lines: [{ itemId: 1, qty: 1, price: 100, cost: 60 }], discount: 10 }),
      row({ id: 3, total: 23, tax: 3, paid: 23,
        lines: [{ itemId: null, qty: 1, price: 20, cost: 0 }], discount: 0 }),
      row({ id: 4, status: 'cancelled' }), row({ id: 5, branchId: 2 }), row({ id: 6, day: '2026-12-14' }),
      row({ id: 7, type: 'purchase' }),
    ];
    const data = buildBusinessReport({ invoices, from: day, to: day, branchId: 1,
      expenses: [{ day, amount: 15 }, { day, branchId: 2, amount: 200 }, { day, status: 'cancelled', amount: 200 }],
      payslips: [{ day, net: 10, status: 'posted' }, { day, net: 1000, status: 'draft' }],
      payments: [{ day, partyType: 'customer', amount: 27 }, { day, partyType: 'supplier', amount: 100 }],
    });
    expect(data).toMatchObject({ revenue: 110, cost: 60, grossProfit: 50, operatingProfit: 25, expenseTotal: 25,
      cashIn: 150, paidSales: 123, collectedPayments: 27, refundedRevenue: 90 });
    expect(data.docs.map(d => d.invoice.id)).toEqual([1, 2, 3]);
    expect(data.items).toHaveLength(2);
    for (const group of [data.items, data.customers]) {
      expect(group.reduce((s, g) => s + g.revenue, 0)).toBe(data.revenue);
      expect(group.reduce((s, g) => s + g.profit, 0)).toBe(data.grossProfit);
    }
    expect(comparePeriods(invoices, day, day, 1).current).toMatchObject({ sales: 110, cost: 60, profit: 50 });
  });

  it('does not convert missing cost, payments or expense fields into a reassuring zero', () => {
    const data = buildBusinessReport({ invoices: [row({ paid: null, lines: [{ itemId: 1, qty: 2, price: 100, cost: '' }] })],
      expenses: [{ day, amount: null }], from: day, to: day });
    expect(data).toMatchObject({ revenue: 180, missingCost: 1, grossProfit: null, operatingProfit: null, cost: null,
      cashIn: null, expenseTotal: null });
    expect(data.items[0]).toMatchObject({ revenue: 180, profit: null, cost: null });
  });

  it('uses chosen channels only and does not allocate operating overhead or customer payments to them', () => {
    const invoices = [
      row({ id: 1, saleChannel: 'wholesale' }),
      row({ id: 2, saleChannel: 'retail' }),
      row({ id: 3, wholesalePrice: 100, priceListId: 1 }), // not inferred as wholesale
      row({ id: 4, type: 'sale_return', saleChannel: 'wholesale' }),
    ];
    const data = buildBusinessReport({ invoices, channel: 'wholesale' });
    expect(data.docs.map(d => d.invoice.id)).toEqual([1, 4]);
    expect(data).toMatchObject({ revenue: 0, operatingProfit: null, expenseTotal: null, cashIn: null, unclassified: 1 });
    expect(saleChannel(invoices[2])).toBe('unclassified');
  });

  it('allocates rounding differences once, and a no-line legacy total remains visible', () => {
    const doc = invoiceContribution(row({ lines: [1, 2, 3].map(itemId => ({ itemId, qty: 1, price: 1, cost: 0.3 })), total: 1, tax: 0 }));
    expect(doc.lines.map(l => l.revenue)).toEqual([0.33, 0.34, 0.33]);
    expect(doc).toMatchObject({ revenue: 1, cost: 0.9, profit: 0.1 });
    expect(invoiceContribution(row({ lines: [], total: 100, tax: 0 }))).toMatchObject({ revenue: 100, cost: null, profit: null });
  });
});

it('recommends a purchase from net demand and same-branch stock only in base units', () => {
  const invoices = [
    row({ lines: [{ itemId: 1, qty: 3, factor: 4 }] }),
    row({ id: 2, type: 'sale_return', lines: [{ itemId: 1, qty: 1, factor: 4 }] }),
    row({ id: 3, branchId: 2, lines: [{ itemId: 1, qty: 500 }] }),
  ];
  const items = [{ id: 1, stock: 1, minStock: 5 }, { id: 2, stock: 0 }, { id: 3, stock: 0, minStock: 4 }];
  const r = reorderAdvice({ invoices, items, from: day, to: day, branchId: 1, stockOf: i => i.stock });
  expect(r.map(({ item, qty }) => [item.id, qty])).toEqual([[1, 7], [3, 4]]);
});

describe('same item sold at different prices', () => {
  const sale = (day, number, price, qty = 1, extra = {}) => ({
    type: 'sale', status: 'active', day, number, branchId: 1, partyId: null, discount: 0, tax: 0,
    lines: [{ itemId: 7, name: 'شاشة', qty, price, cost: 100, factor: 1 }],
    subtotal: qty * price, total: qty * price, ...extra,
  });
  it('keeps profit per line, reports the weighted average and the price on each day', () => {
    const data = buildBusinessReport({ from: '2026-12-01', to: '2026-12-31', branchId: 1, invoices: [
      sale('2026-12-10', 'S-1', 150),
      sale('2026-12-10', 'S-2', 120, 2),
      sale('2026-12-12', 'S-3', 180),
    ] });
    const row = data.items.find(i => i.itemId === 7);
    expect(row).toMatchObject({ qty: 4, revenue: 570, cost: 400, profit: 170, avgPrice: 142.5 });
    expect(row.priceHistory.map(h => [h.day, h.price, h.qty, h.numbers])).toEqual([
      ['2026-12-12', 180, 1, ['S-3']], ['2026-12-10', 150, 1, ['S-1']], ['2026-12-10', 120, 2, ['S-2']],
    ]);
  });
  it('ignores returns in the average and converts pack prices to the base unit', () => {
    const pack = sale('2026-12-10', 'S-1', 600, 1, { lines: [{ itemId: 7, name: 'شاشة', qty: 1, price: 600, cost: 400, factor: 6 }] });
    const ret = sale('2026-12-11', 'R-1', 90, 1, { type: 'sale_return' });
    const row = buildBusinessReport({ from: '2026-12-01', to: '2026-12-31', branchId: 1, invoices: [pack, ret] }).items[0];
    expect(row.avgPrice).toBe(100);
    expect(row.priceHistory).toHaveLength(1);
    expect(row.qty).toBe(5);
  });
});
