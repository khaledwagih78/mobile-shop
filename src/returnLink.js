// Links sale-return lines to the sale invoice they came from.
// Quantities are compared in base units; values are after each document's discount.
import { db } from './db';

const EPS = 1e-6;
const baseQty = (l) => (Number(l.qty) || 0) * (Number(l.factor) || 1);

// Share of a document left after its discount.
export function netRatio(doc) {
  const subtotal = (doc.lines || []).reduce((t, l) => t + l.qty * l.price, 0);
  return subtotal > 0 ? Math.max(0, subtotal - (Number(doc.discount) || 0)) / subtotal : 1;
}

function totals(doc, itemId) {
  const ratio = netRatio(doc);
  return (doc.lines || []).filter((l) => l.itemId === itemId).reduce(
    (a, l) => ({ qty: a.qty + baseQty(l), value: a.value + l.qty * l.price * ratio }),
    { qty: 0, value: 0 }
  );
}

// Active returns that point at this sale invoice.
export function linkedReturns(saleId) {
  return db.invoices.where('type').equals('sale_return')
    .filter((r) => r.status === 'active' && (r.lines || []).some((l) => l.saleInvoiceId === saleId))
    .toArray();
}

function returnedTotals(returns, saleId, itemId) {
  return returns.reduce((a, r) => {
    const t = totals({ ...r, lines: r.lines.map((l) => (l.saleInvoiceId === saleId ? l : { ...l, itemId: null })) }, itemId);
    return { qty: a.qty + t.qty, value: a.value + t.value };
  }, { qty: 0, value: 0 });
}

// Past sales of one item, newest first, with what can still be returned.
export async function salesOf(itemId) {
  const sales = await db.invoices.where('type').equals('sale')
    .filter((inv) => inv.status === 'active' && (inv.lines || []).some((l) => l.itemId === itemId))
    .toArray();
  sales.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return Promise.all(sales.map(async (inv) => {
    const sold = totals(inv, itemId);
    const returned = returnedTotals(await linkedReturns(inv.id), inv.id, itemId);
    return {
      id: inv.id,
      number: inv.number,
      createdAt: inv.createdAt,
      partyId: inv.partyId || null,
      partyName: inv.partyName || 'نقدي',
      sold: sold.qty,
      left: Math.max(0, sold.qty - returned.qty),
      unitNet: sold.qty ? sold.value / sold.qty : 0,
    };
  }));
}

// Must run inside saveReturn's transaction (invoices + users).
export async function assertSaleReturn(doc) {
  const user = doc.userId != null ? await db.users.get(doc.userId) : null;
  const groups = new Map();
  for (const line of doc.lines) {
    if (line.itemId == null) continue;
    if (!(Number(line.qty) > 0)) throw new Error(`كمية المرتجع لازم تكون أكبر من صفر: ${line.name}`);
    if (!line.saleInvoiceId) {
      // Exception for sales made before the program was in use.
      if (user?.role === 'admin') continue;
      throw new Error(`اختار فاتورة البيع للبند: ${line.name} (المرتجع من غير فاتورة للمدير بس)`);
    }
    groups.set(`${line.saleInvoiceId}:${line.itemId}`, line);
  }
  const ratio = netRatio(doc);
  for (const line of groups.values()) {
    const sale = await db.invoices.get(line.saleInvoiceId);
    if (!sale || sale.type !== 'sale' || sale.status !== 'active' || sale.number !== line.saleNumber) {
      throw new Error(`فاتورة البيع ${line.saleNumber || ''} مش متاحة. اختارها تاني.`);
    }
    if ((sale.partyId || null) !== (doc.partyId || null)) {
      throw new Error(`عميل المرتجع غير عميل الفاتورة ${sale.number}.`);
    }
    const sold = totals(sale, line.itemId);
    const returned = returnedTotals(await linkedReturns(sale.id), sale.id, line.itemId);
    const now = returnedTotals([doc], sale.id, line.itemId);
    if (now.qty > sold.qty - returned.qty + EPS) {
      throw new Error(`${line.name}: المتاح للمرتجع من ${sale.number} هو ${Math.max(0, sold.qty - returned.qty)} بس.`);
    }
    // `now` excludes the return-level discount, so apply it here.
    const value = returnedTotals([{ ...doc, discount: 0 }], sale.id, line.itemId).value * ratio;
    if (returned.value + value > sold.value + 0.01) {
      throw new Error(`${line.name}: قيمة المرتجع أكبر من اللي العميل دفعه في ${sale.number}.`);
    }
  }
}
