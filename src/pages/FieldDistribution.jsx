import { useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, stockOf, today } from '../db';
import { useAuth } from '../auth';
import { money } from '../utils';
import { coordinate, distanceKm, mapSearch } from '../fieldRules';
import { completeFieldVisit, fieldDay, moveFieldStock, openFieldWarehouse, reviewFieldDay, saveFieldLead, saveFieldRoute, submitFieldDay } from '../fieldDistribution';

const results = { visited:'تمت الزيارة', closed:'المحل مقفول', followup:'متابعة', order:'اتفقنا على طلب' };
const leadEmpty = { name:'', phone:'', area:'', lat:'', lon:'' };
const grid = { display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,330px),1fr))', gap:14, alignItems:'start' };
const flex = { display:'flex', flexWrap:'wrap', gap:8, alignItems:'center' };
const fieldStyle = { display:'grid', gap:4, marginBlock:8 };
function Input({ label, ...props }) {
  return <label style={fieldStyle}>{label}<input className="input" {...props} /></label>;
}
function Select({ label, children, ...props }) {
  return <label style={fieldStyle}>{label}<select className="input" {...props}>{children}</select></label>;
}
function Stat({ label, value }) {
  return <div className="kpi"><div className="label">{label}</div><div className="value num">{money(value)}</div></div>;
}
function ExternalMap({ query, children }) {
  const href = mapSearch(query);
  return href ? <a className="btn sm" href={href} target="_blank" rel="noopener noreferrer">{children}</a> : null;
}

export default function FieldDistribution() {
  const { user, setActiveBranch } = useAuth();
  const navigate = useNavigate();
  const [tab,setTab] = useState('stock');
  const [warehouse,setWarehouse] = useState('');
  const [emp,setEmp] = useState('');
  const [depot,setDepot] = useState('');
  const [item,setItem] = useState('');
  const [qty,setQty] = useState('');
  const [returning,setReturning] = useState(false);
  const [lead,setLead] = useState(leadEmpty);
  const [area,setArea] = useState('الصف');
  const [stops,setStops] = useState([]);
  const [origin,setOrigin] = useState({ lat:'', lon:'' });
  const [visit,setVisit] = useState(null);
  const [cash,setCash] = useState({ opening:'', counted:'', handover:'' });
  const [counts,setCounts] = useState({});
  const [reviewNote,setReviewNote] = useState('');
  const [message,setMessage] = useState(null);
  const [busy,setBusy] = useState(false);
  const locked = useRef(false);
  const branches = useLiveQuery(() => db.branches.toArray(), [], []);
  const employees = useLiveQuery(() => db.employees.toArray(), [], []);
  const customers = useLiveQuery(() => db.customers.toArray(), [], []);
  const warehouses = branches.filter(b => b.fieldEmployeeId && b.status === 'active');
  const depots = branches.filter(b => !b.fieldEmployeeId && b.status === 'active');
  const branch = Number(warehouse) || warehouses[0]?.id;
  const day = today();
  const items = useLiveQuery(() => db.items.toArray(), [], []);
  const leads = useLiveQuery(() => branch ? db.leads.filter(l => l.branchId === branch && l.status === 'open').toArray() : [], [branch], []);
  const route = useLiveQuery(() => branch && db.fieldRoutes.get(branch + ':' + day), [branch], null);
  const settlement = useLiveQuery(() => branch && db.fieldSettlements.get(branch + ':' + day), [branch], null);
  const snap = useLiveQuery(() => branch && fieldDay(branch, day), [branch, day], null);
  const source = returning ? branch : Number(depot) || depots[0]?.id;
  const targetDepot = Number(depot) || depots[0]?.id;
  const enabled = !!branch;
  const stockForSource = items.filter(i => source && stockOf(i, source) > 0);
  const local = { userId:user.id, branchId:branch, day };
  const act = async (fn, success) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setMessage(null);
    try { await fn(); setMessage({ text:success }); }
    catch (err) { setMessage({ error:true, text:err.message || 'تعذّر الحفظ.' }); }
    finally { locked.current = false; setBusy(false); }
  };
  const changeBranch = b => {
    setWarehouse(b);
    setStops([]); setVisit(null); setMessage(null); setCash({ opening:'', counted:'', handover:'' });
    setCounts({}); setItem(''); setQty(''); setReviewNote('');
  };
  const plan = () => act(async () => {
    const point = coordinate(origin.lat, origin.lon);
    if ((origin.lat || origin.lon) && !point) throw new Error('راجع إحداثيات نقطة البداية.');
    await saveFieldRoute({ ...local, stops, origin:point });
  },'خط السير اتحفظ.');
  const capture = () => {
    const requested = visit.key;
    if (!navigator.geolocation) return setMessage({ error:true, text:'الموقع مش متاح على الجهاز ده.' });
    navigator.geolocation.getCurrentPosition(({ coords:c }) => {
      setVisit(v => v?.key === requested ? { ...v, fix:{ latitude:c.latitude, longitude:c.longitude, accuracy:c.accuracy } } : v);
    }, () => setMessage({ error:true, text:'ماقدرناش ناخد الموقع. تقدر تسجل الزيارة من غيره.' }),
    { enableHighAccuracy:false, timeout:8000, maximumAge:0 });
  };
  const stale = settlement && snap && settlement.fingerprint !== snap.fingerprint;
  const allowedToSubmit = snap && !snap.cash.existing && (!settlement || (stale && !settlement.reviewedAt));
  const stock = snap?.stock || [];
  const debt = customers.filter(c => Number(c.balance) > 0).sort((a,b) =>
    Number(Number(b.creditLimit) > 0 && b.balance >= b.creditLimit) - Number(Number(a.creditLimit) > 0 && a.balance >= a.creditLimit)
      || b.balance - a.balance);
  return <>
    <div className="page-head"><h1>إدارة التوزيع والمناديب</h1></div>
    <p className="muted">معاينة محلية فقط. لا مزامنة مع المحل أو أجهزة المناديب، وتسجيل موقع الزيارة اختياري وغير مستمر.</p>
    <div className="card" style={{ marginBottom:12 }}>
      <div className="row">
        <Select label="عهدة المندوب" value={warehouse || branch || ''} onChange={e => changeBranch(e.target.value)}>
          <option value="">اختار عهدة</option>
          {warehouses.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}
        </Select>
        <Select label="إنشاء عهدة لموظف" value={emp} onChange={e=>setEmp(e.target.value)}>
          <option value="">اختار من الموظفين</option>
          {employees.filter(e => e.status !== 'inactive' && e.status !== 'deleted' && !warehouses.some(w => w.fieldEmployeeId === e.id))
            .map(e => <option value={e.id} key={e.id}>{e.name}</option>)}
        </Select>
      </div>
      <div style={flex}>
        <button className="btn accent" disabled={!emp || busy} onClick={() => act(async () => {
          const id = await openFieldWarehouse({ userId:user.id, employeeId:Number(emp) });
          changeBranch(String(id)); setEmp('');
        },'اتفتحت عهدة مستقلة للمندوب.')}>إنشاء العهدة</button>
        {!employees.length && !warehouses.length && <Link to="/employees">أضف موظف أولًا</Link>}
        {enabled && <button className="btn" onClick={() => { setActiveBranch(branch); navigate('/pos'); }}>افتح البيع من العهدة</button>}
      </div>
    </div>
    {message && <p role={message.error ? 'alert' : 'status'} className={'badge ' + (message.error ? 'red' : 'green')} style={{ whiteSpace:'normal' }}>{message.text}</p>}
    {enabled && <>
      <nav aria-label="أقسام التوزيع" style={{ ...flex, marginBlock:12 }}>
        {[['stock','المخزون'],['route','العملاء وخط السير'],['close','تقفيل اليومية'],['credit','التحصيل والآجل']].map(([key,label]) =>
          <button key={key} aria-pressed={key === tab} className={'btn ' + (key === tab ? 'accent' : '')} onClick={() => { setTab(key); setMessage(null); }}>{label}</button>)}
      </nav>
      {tab === 'stock' && <div style={grid}>
        <form className="card" onSubmit={e => { e.preventDefault(); act(async () => {
          await moveFieldStock({ ...local, fieldBranch:branch, depotBranch:targetDepot, itemId:Number(item), qty, returning });
          setQty('');
        },'اتسجلت حركة المخزون.'); }}>
          <h2>تسليم واسترجاع البضاعة</h2>
          <Select label="الحركة" value={String(returning)} onChange={e => { setReturning(e.target.value === 'true'); setItem(''); }}>
            <option value="false">تسليم من المخزن للمندوب</option><option value="true">رجوع البضاعة للمخزن</option>
          </Select>
          <Select label="المخزن" value={targetDepot || ''} onChange={e=>{ setDepot(e.target.value); setItem(''); }}>
            {depots.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}
          </Select>
          <Select label="الصنف" value={item} onChange={e => setItem(e.target.value)}>
            <option value="">اختار الصنف</option>
            {stockForSource.map(i => <option value={i.id} key={i.id}>{i.name} · متاح {stockOf(i, source)}</option>)}
          </Select>
          <Input label="الكمية بالوحدة الأساسية" type="number" min="1" step="1" value={qty} onChange={e=>setQty(e.target.value)} required />
          <button className="btn accent" disabled={!item || busy || !targetDepot}>حفظ التحويل</button>
        </form>
        <section className="card"><h2>الرصيد الحالي للمندوب</h2>
          {stock.length ? <div className="table-wrap"><table><thead><tr><th>الصنف</th><th>الكمية</th></tr></thead><tbody>
            {stock.map(i => <tr key={i.id}><td>{i.name}</td><td className="num">{i.qty}</td></tr>)}
          </tbody></table></div> : <p className="muted">العهدة فاضية.</p>}
        </section>
      </div>}
      {tab === 'route' && <div style={grid}>
        <section className="card"><h2>اكتشاف محلات جديدة</h2>
          <Input label="المنطقة للبحث عن محلات المحمول والصيانة" value={area} maxLength={90} onChange={e=>setArea(e.target.value)} />
          <ExternalMap query={area.trim() && ('محلات اكسسوارات وصيانة المحمول في ' + area.trim() + ' مصر')}>ابحث على الخريطة</ExternalMap>
          <p className="muted">البحث يفتح الخريطة. سجّل المحل اللي تختاره هنا؛ مفيش سحب تلقائي للنتائج.</p>
          <form onSubmit={e=>{ e.preventDefault(); act(async () => {
            await saveFieldLead({ ...local, ...lead }); setLead(leadEmpty);
          },'المحل اتضاف للعملاء المحتملين واتربط بالعهدة.'); }}>
            {Object.entries({ name:'اسم المحل', area:'المنطقة أو العنوان', phone:'رقم التليفون (اختياري)', lat:'خط العرض (اختياري)', lon:'خط الطول (اختياري)' })
              .map(([key,label]) => <Input key={key} label={label} value={lead[key]} required={key === 'name' || key === 'area'} onChange={e=>setLead({ ...lead, [key]:e.target.value })} />)}
            <button className="btn accent" disabled={busy}>حفظ العميل المحتمل</button>
          </form>
        </section>
        <section className="card"><h2>خط سير اليوم</h2>
          <p className="muted">ترتيب تقريبي بالمسافة المباشرة من نقطة البداية. المحطات من غير إحداثيات تيجي في الآخر. مش حساب وقت الطريق.</p>
          <Select label="أضف محطة" value="" onChange={e => { const k=e.target.value; if (k && !stops.includes(k)) setStops([...stops,k]); }}>
            <option value="">اختار عميل أو محل محتمل</option>
            {customers.map(c=><option value={'c:'+c.id} key={'c:'+c.id}>{c.name} (عميل)</option>)}
            {leads.map(l=><option value={'l:'+l.id} key={'l:'+l.id}>{l.name} (محتمل)</option>)}
          </Select>
          <div style={flex}>{stops.map(k=>{
            const [t,id] = k.split(':');
            const name = (t === 'c' ? customers : leads).find(r => r.id === Number(id))?.name;
            return <button className="btn sm" key={k} onClick={()=>setStops(stops.filter(s=>s!==k))}>إزالة {name || 'المحطة'}</button>;
          })}</div>
          <div className="row">
            <Input label="خط عرض البداية (اختياري)" value={origin.lat} onChange={e=>setOrigin({ ...origin, lat:e.target.value })} />
            <Input label="خط طول البداية (اختياري)" value={origin.lon} onChange={e=>setOrigin({ ...origin, lon:e.target.value })} />
          </div>
          <button className="btn accent" onClick={plan} disabled={!stops.length || busy}>حفظ ترتيب الزيارات</button>
          {route?.stops?.length > 0 && <ol>{route.stops.map(s => <li key={s.key} style={{ marginBlock:10 }}>
            <b>{s.name}</b> {s.address && <span>· {s.address}</span>}
            <div style={flex}>
              <ExternalMap query={s.point?.join(',') || (s.address ? s.name+' '+s.address : '')}>مكان المحطة</ExternalMap>
              {s.result ? <span className="badge green">{results[s.result]}</span> :
                <button className="btn sm" onClick={()=>setVisit({ key:s.key, name:s.name, result:'visited', note:'', point:s.point })}>سجّل نتيجة الزيارة</button>}
            </div>
            {s.note && <p>{s.note}</p>}
            {s.fix && <p className="muted">موقع سجّله الجهاز · دقة تقديرية {Math.round(s.fix.accuracy)} متر
              {s.point && (' · يبعد تقريبًا ' + distanceKm(s.point,s.fix.point).toFixed(2) + ' كم عن المحطة')}</p>}
          </li>)}</ol>}
          {visit && <form aria-label="نتيجة الزيارة" onSubmit={e=>{ e.preventDefault(); act(async () => {
            await completeFieldVisit({ ...local, ...visit, stop:visit.key }); setVisit(null);
          },'اتسجلت نتيجة الزيارة.'); }}>
            <h3>{visit.name}</h3>
            <Select label="نتيجة الزيارة" value={visit.result} onChange={e=>setVisit({ ...visit, result:e.target.value })}>
              {Object.entries(results).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </Select>
            <Input label="ملاحظات الزيارة" maxLength={300} value={visit.note} onChange={e=>setVisit({ ...visit, note:e.target.value })} />
            <div style={flex}>
              <button className="btn" type="button" onClick={capture}>{visit.fix ? 'الموقع اتسجّل، إعادة الالتقاط' : 'أضف موقعي الحالي (اختياري)'}</button>
              <button className="btn accent" disabled={busy}>حفظ الزيارة</button>
              <button className="btn" type="button" onClick={()=>setVisit(null)}>رجوع</button>
            </div>
          </form>}
        </section>
      </div>}
      {tab === 'close' && snap && <>
        <div className="kpis">
          <Stat label="مبيعات نقدية" value={snap.cash.salesCash} /><Stat label="مبيعات آجلة" value={snap.credit} />
          <Stat label="تحصيل العملاء" value={snap.cash.custPayIn} /><Stat label="إجمالي النقد الخارج" value={snap.cash.cashOut} />
        </div>
        <div style={grid}>
          {allowedToSubmit && <form className="card" onSubmit={e=>{ e.preventDefault(); act(
            () => submitFieldDay({ ...local, ...cash, counts }), 'اليومية اتحفظت للمراجعة بدون تسجيل حركة مالية جديدة.'); }}>
            <h2>جرد العهدة والكاش</h2>
            {Object.entries({ opening:'الكاش في بداية اليوم', counted:'الكاش المعدود قبل التوريد', handover:'المبلغ اللي تم توريده' })
              .map(([key,label]) => <Input key={key} label={label} type="number" min="0" step="0.01" required value={cash[key]} onChange={e=>setCash({ ...cash, [key]:e.target.value })} />)}
            <p>الكاش المتوقع قبل التوريد: <b className="num">{money(Number(cash.opening || 0)+snap.cash.cashIn-snap.cash.cashOut)}</b></p>
            {stock.map(i=><Input key={i.id} label={i.name+' (المتوقع '+i.qty+')'} type="number" min="0" step="1" required value={counts[i.id] ?? ''} onChange={e=>setCounts({ ...counts, [i.id]:e.target.value })} />)}
            <button className="btn accent" disabled={busy}>احفظ للمراجعة</button>
          </form>}
          {settlement && <section className="card">
            <h2>{settlement.reviewedAt ? 'يومية متراجعة' : 'يومية مستنية المراجعة'}</h2>
            <p>فرق الكاش: <b className="num">{money(settlement.difference / 100)}</b> · المورّد: <b className="num">{money(settlement.handover / 100)}</b></p>
            <p>متبقي مع المندوب: <b className="num">{money((settlement.counted-settlement.handover) / 100)}</b></p>
            {settlement.inventory.filter(i=>i.difference).map(i=><p key={i.id}>{i.name}: فرق <b className="num">{i.difference}</b> وحدة</p>)}
            {stale && <p role="alert">في حركة جديدة بعد الجرد. الأرقام المحفوظة مش محدثة؛ راجع الفرق قبل أي اعتماد.</p>}
            {!stale && !settlement.reviewedAt && <>
              <Input label="ملاحظة المراجعة" value={reviewNote} onChange={e=>setReviewNote(e.target.value)} />
              <button className="btn accent" disabled={busy} onClick={()=>act(
                ()=>reviewFieldDay({ ...local, note:reviewNote }), 'اليومية اتراجعت. التوريد الظاهر هنا للمطابقة فقط.')}>اعتمد المراجعة</button>
            </>}
          </section>}
          {snap.cash.existing && !settlement && <p className="card">في تقفيل كاش موجود لنفس العهدة واليوم. مفيش تقفيل إضافي.</p>}
        </div>
      </>}
      {tab === 'credit' && <section className="card"><h2>أولوية التحصيل</h2>
        <button className="btn sm" onClick={() => { setActiveBranch(branch); navigate('/customers'); }}>سجّل تحصيل على عهدة المندوب</button>
        <p className="muted">أرصدة العملاء على الجهاز الآن. اللي بلغ الحد يظهر الأول. البيع الآجل من العهدة يتوقف لو الحد مش مسجل أو الفاتورة تتجاوزه. ده مش تأكيد رصيد من السيرفر.</p>
        <div className="table-wrap"><table><thead><tr><th>العميل</th><th>الرصيد المستحق</th><th>الحد</th><th>الحالة</th></tr></thead><tbody>
          {debt.map(c=><tr key={c.id}><td>{c.name}</td><td className="num">{money(c.balance)}</td><td className="num">{c.creditLimit ? money(c.creditLimit) : 'مش محدد'}</td>
            <td>{c.creditLimit > 0 && c.balance >= c.creditLimit ? 'بلغ الحد' : 'للمتابعة'}</td></tr>)}
          {!debt.length && <tr><td colSpan={4}>مفيش مديونيات ظاهرة.</td></tr>}
        </tbody></table></div>
      </section>}
    </>}
  </>;
}
