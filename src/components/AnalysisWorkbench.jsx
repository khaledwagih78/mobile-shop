import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildWorkbench, selectFacts, TOPICS } from '../analysisWorkbench';
import { fmt, money } from '../utils';
import { stockOf } from '../db';
import { profitSessionGeneration } from '../profitGate';

const directions = { up:'زاد', down:'قلّ', flat:'ما اتغيّرش' };
const note = {
  sales:'راجع الأصناف الأكثر صعودًا أو هبوطًا والفواتير المرتبطة.',
  profit:'مجمل الربح هو المبيعات ناقص تكلفة البضاعة؛ المصروفات مش داخلة هنا.',
  cost:'قارن تغيّر التكلفة مع تغيّر المبيعات قبل ما تحكم على الربح.',
  orders:'قارن عدد الفواتير ومتوسط قيمة الفاتورة.',
  returns:'افتح فواتير المرتجعات لفهم الأصناف المؤثرة.',
  margin:'التغيّر هنا بالنقطة المئوية، مش نسبة من المبلغ.',
  reorder:'الاقتراح من مخزون الفرع ومبيعات آخر ٣٠ يوم؛ راجع الطلبات المفتوحة وموعد التوريد قبل الشراء.',
  missing_cost:'البرنامج ما يعرضش ربحًا تقديريًا بدل التكلفة الناقصة.',
};
const messages = {
  unavailable:'ما قدرناش نوصل لـ Ollama على الجهاز. التحليل بالأرقام شغّال عادي.',
  model_not_ready:'نسخة Qwen3-4B المحلية المطلوبة مش موجودة. التحليل الأساسي يشتغل من غيرها.',
  timeout:'النموذج اتأخر. النتائج الأساسية متاحة من غيره.',
  bad_reply:'الرد ما عدّاش التحقق، فعرضنا النتائج الأساسية بس.',
  busy:'فيه شرح شغّال بالفعل. جرّب تاني بعد ما يخلص.',
};
const format = (f) => ['orders','margin'].includes(f.code) ? fmt(Math.abs(f.diff)) : money(Math.abs(f.diff));
export default function AnalysisWorkbench({ invoices, items, cmp, branchId, today, incomplete, profitUnlocked = false }) {
  const [topic, setTopic] = useState('overview');
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const report = useMemo(()=>buildWorkbench({invoices,items,cmp,branchId,today,stockOf}),[invoices,items,cmp,branchId,today]);
  const activeTopic = !profitUnlocked && topic === 'profit' ? 'overview' : topic;
  const facts = selectFacts(report,activeTopic).filter(f => profitUnlocked || !['profit','margin','cost','missing_cost'].includes(f.code));
  const generation = profitSessionGeneration();
  const reportKey = JSON.stringify([branchId,cmp.range,activeTopic,facts,generation]);
  const active = !incomplete && answer?.key === reportKey ? answer : null;
  const ranked = active?.status === 'ok' ? active.priorities.map(code=>facts.find(f=>f.code===code)).filter(Boolean) : facts;
  const invoke = globalThis.window?.electronAPI?.rankLocalAnalysis;
  async function rank() {
    if (!invoke || incomplete || busy || !facts.length) return;
    setBusy(true);setAnswer(null);
    try {
      const r = await invoke({topic:activeTopic,facts:facts.map(({code,direction})=>({code,direction}))});
      if (generation !== profitSessionGeneration()) return;
      const ids = new Set(facts.map(f=>f.code));
      const known = r?.status === 'ok' ? Array.isArray(r.priorities) && r.priorities.length > 0 &&
        r.priorities.length <= 3 && new Set(r.priorities).size === r.priorities.length && r.priorities.every(code=>ids.has(code)) : false;
      setAnswer(known ? {key:reportKey,status:'ok',priorities:r.priorities} :
        {key:reportKey,status:r?.status === 'ok' ? 'bad_reply' : r?.status || 'unavailable'});
    } catch { if (generation === profitSessionGeneration()) setAnswer({key:reportKey,status:'unavailable'}); }
    finally { setBusy(false); }
  }
  const url = new URLSearchParams({...cmp.range,view:'docs'});
  return <section className="card" style={{marginTop:14,marginBottom:14}} aria-label="أدوات تحليل البيانات">
    <h2>أدوات تحليل البيانات</h2>
    <div className="list-tools">
      <label>عايز تعرف إيه؟ <select className="input" value={activeTopic} onChange={e=>{setTopic(e.target.value);setAnswer(null);}}>
        {Object.entries(TOPICS).filter(([id]) => profitUnlocked || id !== 'profit').map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select></label>
      <Link className="btn ghost" to={'/profit-reports?'+url.toString()}>افتح فواتير الفترة</Link>
    </div>
    {incomplete && <p role="status">الأرقام من البيانات المحفوظة على الجهاز. المزامنة لسه مش مؤكّدة، فالشرح بالذكاء الاصطناعي موقوف مؤقتًا. ما تعتمدش على اقتراحات الشراء قبل ما تراجع الرصيد.</p>}
    {activeTopic !== 'stock' && !report.haveComparison && <p>مفيش فواتير كفاية في الفترتين لعمل مقارنة مفيدة.</p>}
    {activeTopic === 'stock' && report.advice.length === 0 && <p>مفيش أصناف مرشحة للطلب حسب الرصيد والمبيعات المسجّلة.</p>}
    {ranked.length > 0 && <ul>{ranked.map(f=><li key={f.code}>
      <b>{f.label}</b>{f.diff != null && <>: {directions[f.direction]}{f.diff !== 0 && <> بمقدار {format(f)}</>}</>}. {note[f.code]}
    </li>)}</ul>}
    {activeTopic === 'stock' && report.advice.length > 0 && <>
      <h3>أصناف مقترحة للطلب</h3>
      <div className="table-wrap"><table><thead><tr><th>الصنف</th><th>الرصيد</th><th>الكمية المقترحة</th></tr></thead>
      <tbody>{report.advice.slice(0,10).map(r=><tr key={r.item.id}><td>{r.item.name}</td><td>{fmt(r.stock)}</td><td>{fmt(r.qty)}</td></tr>)}</tbody></table></div>
    </>}
    {invoke ? <button className="btn ghost" disabled={busy||incomplete||!facts.length} onClick={rank}>{busy?'جاري ترتيب التوصيات…':'رتّب الأولويات بالذكاء الاصطناعي المحلي'}</button>
      : <p className="muted">ترتيب التوصيات بالذكاء الاصطناعي متاح اختياريًا في نسخة الكمبيوتر. الأدوات الأساسية تشتغل هنا من غيره.</p>}
    {active && <p role="status">{active.status === 'ok' ? 'النموذج رتّب نقاط التقرير فقط. البرنامج هو اللي حسب الأرقام.' :
      (messages[active.status] || messages.unavailable)}</p>}
    {active?.status === 'ok' && <button className="btn ghost sm" onClick={()=>setAnswer(null)}>اعرض كل النتائج</button>}
  </section>;
}
