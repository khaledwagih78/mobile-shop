import { addDays } from './analytics';
import { buildBusinessReport, reorderAdvice } from './businessReport';

const toSignal = (n) => n === 0 ? 'flat' : n > 0 ? 'up' : 'down';
export const TOPICS = {
  overview:'إيه اللي اتغيّر؟', profit:'ليه الربح اتغيّر؟', stock:'إيه اللي أطلبه؟',
};
const factsLabels = {
  sales:'صافي المبيعات', profit:'مجمل الربح', cost:'تكلفة المبيعات المسجّلة',
  orders:'عدد فواتير البيع', returns:'قيمة المرتجعات قبل الضريبة', margin:'هامش مجمل الربح',
};

export function buildWorkbench({ invoices, items, cmp, branchId, today, stockOf }) {
  const prevDocs = buildBusinessReport({ invoices, ...cmp.prevRange, branchId });
  const docs = buildBusinessReport({ invoices, ...cmp.range, branchId });
  const { current:c, previous:p } = cmp;
  const flags = [];
  // For a period without sale/return records, show a statement of absence, not
  // a percentage comparing against data the device does not have.
  const haveComparison = Boolean(docs.docs.length && prevDocs.docs.length);
  const finite = Number.isFinite;
  const fact = (code, current, previous) => {
    if (!haveComparison || !finite(current) || !finite(previous)) return;
    const diff = Math.round((current - previous) * 100) / 100;
    flags.push({ code, label:factsLabels[code], direction:toSignal(diff), diff });
  };
  fact('sales',c.sales,p.sales);
  fact('profit',c.profit,p.profit);
  fact('cost',c.cost,p.cost);
  fact('orders',c.orders,p.orders);
  fact('returns',docs.refundedRevenue,prevDocs.refundedRevenue);
  fact('margin',c.margin,p.margin);
  if (docs.missingCost || prevDocs.missingCost) flags.push({code:'missing_cost',direction:'attention',label:'بيانات التكلفة ناقصة في فواتير ضمن المقارنة.'});
  const advice = reorderAdvice({ invoices, items, from:addDays(today,-29), to:today,branchId,stockOf });
  if (advice.length) flags.push({code:'reorder',direction:'attention',label:'فيه أصناف محتاجة مراجعة قبل الشراء.'});
  return { flags, advice, haveComparison };
}

export function selectFacts(report, topic) {
  const order = topic === 'profit' ? ['missing_cost','profit','sales','cost','returns','margin','orders'] :
    topic === 'stock' ? ['reorder'] : ['sales','profit','returns','missing_cost','orders','margin','cost','reorder'];
  return order.map(code => report.flags.find(f=>f.code===code)).filter(Boolean);
}
