import { useState, useEffect, useCallback } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { getSetting } from'../db';
import { featAllowed } from'../plans';
import { getEffectivePlan } from'../trial';
import { ENDPOINT_DOCS, DEFAULT_PORT } from'../api';
import {
  getApiConfig, setApiEnabled, setApiPort, createApiKey, revokeApiKey, deleteApiKey,
  clearApiLog, runLocalRequest,
} from'../apiData';
import { useProfitUnlocked, ProfitLockButton } from '../components/ProfitGate';
import { Plug, KeyRound, Copy, Trash2, Play, Power, ShieldCheck, AlertTriangle, Server, RotateCcw } from'lucide-react';

const isDesktop = typeof window !=='undefined' && !!(window.electronAPI && window.electronAPI.apiServer);

function Copyable({ text, label }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* ignore */ }
  };
  return (
    <button className="btn sm ghost" onClick={copy} title="نسخ">
      <Copy size={13} /> {done ?'تم النسخ' : (label ||'نسخ')}
    </button>
  );
}

export default function Api() {
  const plan = useLiveQuery(() => getEffectivePlan(), [],'free');
  const [cfg, setCfg] = useState(() => getApiConfig());
  const [status, setStatus] = useState({ running: false, port: null });
  const [err, setErr] = useState('');
  const [newName, setNewName] = useState('');
  const [newCost, setNewCost] = useState(false);
  const profitOpen = useProfitUnlocked();
  const [justCreated, setJustCreated] = useState(null);

  const [portInput, setPortInput] = useState(() => getApiConfig().port || DEFAULT_PORT);

  // console
  const [token, setToken] = useState('');
  const [epIdx, setEpIdx] = useState(0);
  const [param, setParam] = useState('');
  const [resp, setResp] = useState(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => setCfg(getApiConfig()), []);

  const refreshStatus = useCallback(async () => {
    if (!isDesktop) return;
    try { setStatus(await window.electronAPI.apiServer.status()); } catch { /* ignore */ }
  }, []);

  useEffect(() => { refreshStatus(); }, [refreshStatus]);

  const allowed = featAllowed(plan,'api');
  if (!allowed) {
    return (
      <>
        <div className="page-head"><h1><Plug size={20} style={{ verticalAlign:'-3px' }} /> واجهة برمجية (API)</h1></div>
        <div className="card" style={{ borderColor:'var(--amber)' }}>
          <b style={{ display:'flex', alignItems:'center', gap: 6, color:'var(--amber)' }}><ShieldCheck size={16} /> ميزة باقة الشركات (Enterprise)</b>
          <p style={{ marginTop: 8, lineHeight: 1.9 }}>
            الواجهة البرمجية بتفتح «باب» آمن يخلّي برامج تانية على نفس الجهاز تقرا بياناتك
            (الأصناف، المخزون، العملاء، الفواتير) أوتوماتيك — مفيدة لشاشة عرض في المخزن، كاشير على نفس الجهاز، موقع محلي، أو بوت.
          </p>
          <p className="muted" style={{ marginTop: 6 }}>متاحة في باقة الشركات. فعّل الباقة من صفحة الإعدادات › الباقة لتشغيلها.</p>
        </div>
      </>
    );
  }

  const keys = cfg.keys || [];
  const activeKeys = keys.filter((k) => !k.revoked);
  const base = isDesktop ? `http://127.0.0.1:${status.port || cfg.port || DEFAULT_PORT}` :'';

  const toggleServer = async () => {
    setErr('');
    if (!isDesktop) return;
    if (status.running) {
      try { await window.electronAPI.apiServer.stop(); } catch { /* ignore */ }
      setApiEnabled(false); refresh(); await refreshStatus();
      return;
    }
    setApiEnabled(true); refresh();
    try {
      const r = await window.electronAPI.apiServer.start(cfg.port || DEFAULT_PORT);
      if (r && r.error) { setErr(r.error); setApiEnabled(false); refresh(); }
      await refreshStatus();
    } catch (e) { setErr((e && e.message) ||'فشل تشغيل الخادم'); }
  };

  const savePort = (v) => { setApiPort(v); refresh(); };

  const addKey = async () => {
    let raw;
    try { ({ raw } = await createApiKey({ name: newName, includeCost: newCost })); }
    catch (e) { setErr((e && e.message) || 'تعذّر إنشاء المفتاح'); return; }
    setErr('');
    setJustCreated(raw);
    setToken(raw); // prefill the console with the fresh key
    setNewName(''); setNewCost(false);
    refresh();
  };

  const onRevoke = (id) => { revokeApiKey(id); refresh(); };
  const onDelete = (id) => {
    if (!window.confirm('حذف المفتاح نهائياً؟ أي برنامج يستخدمه هيتوقف فوراً.')) return;
    deleteApiKey(id); refresh();
  };

  const runConsole = async () => {
    setBusy(true); setResp(null);
    try {
      const ep = ENDPOINT_DOCS[epIdx];
      let path = ep.path;
      if (path.includes(':')) path = path.replace(/:[^/]+/, encodeURIComponent(param ||''));
      const out = await runLocalRequest({ method:'GET', path, query: {}, token });
      setResp(out);
      refresh();
    } catch (e) {
      setResp({ status: 0, body: { ok: false, error: String((e && e.message) || e) } });
    } finally { setBusy(false); }
  };

  const curlFor = (ep) => {
    const p = ep.path.includes(':') ? ep.path.replace(/:[^/]+/,'{القيمة}') : ep.path;
    return `curl -H "Authorization: Bearer YOUR_API_KEY" ${base ||'http://127.0.0.1:' + (cfg.port || DEFAULT_PORT)}${p}`;
  };

  const needsParam = ENDPOINT_DOCS[epIdx] && ENDPOINT_DOCS[epIdx].path.includes(':');

  return (
    <>
      <div className="page-head"><h1><Plug size={20} style={{ verticalAlign:'-3px' }} /> واجهة برمجية (API)</h1></div>

      <p className="muted" style={{ fontSize: 13, margin:'0 0 12px', lineHeight: 1.9 }}>
        باب آمن للقراءة فقط يخلّي برنامج تاني على نفس الجهاز يسحب بياناتك.
        كل اتصال لازم معاه مفتاح API، والمفاتيح محفوظة على الجهاز ده فقط (مش بتتزامن).
      </p>

      {/* ---- server control ---- */}
      <div className="card" style={{ marginBottom: 14 }}>
        <b style={{ display:'flex', alignItems:'center', gap: 6 }}><Server size={16} /> الخادم المحلي</b>
        {isDesktop ? (
          <div style={{ marginTop: 10, display:'flex', flexWrap:'wrap', gap: 12, alignItems:'flex-end' }}>
            <button className={`btn ${status.running ?'danger' :'accent'}`} onClick={toggleServer}>
              <Power size={15} /> {status.running ?'إيقاف الخادم' :'تشغيل الخادم'}
            </button>
            <div className="field" style={{ margin: 0, maxWidth: 140 }}>
              <label>المنفذ (Port)</label>
              <input className="input" type="number" value={portInput} disabled={status.running}
                onChange={(e) => setPortInput(e.target.value)}
                onBlur={() => { savePort(portInput); setPortInput(getApiConfig().port); }} />
            </div>
            <div style={{ fontSize: 13 }}>
              <span className={`badge ${status.running ?'green' :'gray'}`}>{status.running ?'يعمل' :'متوقف'}</span>
              {status.running && base && (
                <span className="muted num" style={{ marginInlineStart: 8 }}>{base}</span>
              )}
            </div>
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
            الخادم المحلي بيشتغل في <b>نسخة الديسكتوب (Windows)</b> فقط. في المتصفح تقدر تجرّب نفس الـ API
            من <b>وحدة التجربة</b> تحت على بياناتك الحقيقية.
          </p>
        )}
        {err && <p style={{ color:'var(--red)', marginTop: 8, fontSize: 13 }}><AlertTriangle size={14} style={{ verticalAlign:'-2px' }} /> {err}</p>}
        {isDesktop && status.running && activeKeys.length === 0 && (
          <p style={{ color:'var(--amber)', marginTop: 8, fontSize: 13 }}>
            <AlertTriangle size={14} style={{ verticalAlign:'-2px' }} /> الخادم يعمل لكن مفيش مفاتيح — أنشئ مفتاح عشان أي برنامج يقدر يتصل.
          </p>
        )}
      </div>

      {/* ---- keys ---- */}
      <div className="card" style={{ marginBottom: 14 }}>
        <b style={{ display:'flex', alignItems:'center', gap: 6 }}><KeyRound size={16} /> مفاتيح الوصول</b>

        {justCreated && (
          <div className="card" style={{ background:'var(--bg2)', borderColor:'var(--green)', margin:'10px 0' }}>
            <p style={{ fontSize: 13, marginBottom: 6 }}>
              <ShieldCheck size={14} style={{ verticalAlign:'-2px', color:'var(--green)' }} /> المفتاح ده هيظهر <b>مرة واحدة بس</b> — انسخه واحتفظ بيه الآن:
            </p>
            <div style={{ display:'flex', gap: 8, alignItems:'center', flexWrap:'wrap' }}>
              <code className="num" style={{ userSelect:'all', wordBreak:'break-all', background:'var(--card)', padding:'6px 8px', borderRadius: 6, flex: 1 }}>{justCreated}</code>
              <Copyable text={justCreated} label="نسخ المفتاح" />
              <button className="btn sm ghost" onClick={() => setJustCreated(null)}>تم</button>
            </div>
          </div>
        )}

        <div className="list-tools" style={{ marginTop: 10, flexWrap:'wrap', gap: 8, alignItems:'flex-end' }}>
          <div className="field" style={{ margin: 0, minWidth: 180 }}>
            <label>اسم المفتاح (لتعرفه)</label>
            <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="مثال: شاشة المخزن" />
          </div>
          <label style={{ display:'flex', alignItems:'center', gap: 6, fontSize: 13, paddingBottom: 8 }}>
            <input type="checkbox" checked={newCost && profitOpen} disabled={!profitOpen} onChange={(e) => setNewCost(e.target.checked)} />
            يشوف التكلفة والأرباح {!profitOpen && <span className="muted">(يلزم إظهار الأرباح بكلمة سر المدير)</span>}
          </label>
          {!profitOpen && <ProfitLockButton />}
          <button className="btn accent" onClick={addKey}><KeyRound size={15} /> إنشاء مفتاح</button>
        </div>

        {keys.length === 0 ? (
          <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>لا توجد مفاتيح بعد.</p>
        ) : (
          <div style={{ marginTop: 12, overflowX:'auto' }}>
            <table className="table" style={{ width:'100%', fontSize: 13 }}>
              <thead><tr>
                <th>الاسم</th><th>المفتاح</th><th>الصلاحية</th><th>آخر استخدام</th><th></th>
              </tr></thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id} style={{ opacity: k.revoked ? 0.5 : 1 }}>
                    <td>{k.name}</td>
                    <td className="num muted">{k.hint || '—'}</td>
                    <td>
                      <span className="badge gray">قراءة</span>
                      {k.includeCost && <span className="badge amber" style={{ marginInlineStart: 4 }}>+ التكلفة</span>}
                      {k.revoked && <span className="badge" style={{ marginInlineStart: 4, color:'var(--red)' }}>ملغي</span>}
                    </td>
                    <td className="muted">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString('ar-EG') :'—'}</td>
                    <td style={{ whiteSpace:'nowrap' }}>
                      {!k.revoked && <button className="btn sm ghost" onClick={() => onRevoke(k.id)} title="إلغاء">إلغاء</button>}
                      <button className="btn sm ghost" onClick={() => onDelete(k.id)} title="حذف"><Trash2 size={13} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ---- endpoints / docs ---- */}
      <div className="card" style={{ marginBottom: 14 }}>
        <b>المسارات المتاحة (قراءة فقط)</b>
        <div style={{ marginTop: 10, display:'flex', flexDirection:'column', gap: 8 }}>
          {ENDPOINT_DOCS.map((ep) => (
            <div key={ep.path} style={{ display:'flex', gap: 8, alignItems:'center', flexWrap:'wrap', borderBottom:'1px solid var(--line)', paddingBottom: 8 }}>
              <span className="badge green" style={{ fontFamily:'monospace' }}>{ep.method}</span>
              <code className="num">{ep.path}</code>
              <span className="muted" style={{ fontSize: 12, flex: 1 }}>{ep.summary}</span>
              <Copyable text={curlFor(ep)} label="نسخ curl" />
            </div>
          ))}
        </div>
      </div>

      {/* ---- live console ---- */}
      <div className="card" style={{ marginBottom: 14 }}>
        <b style={{ display:'flex', alignItems:'center', gap: 6 }}><Play size={16} /> وحدة التجربة</b>
        <p className="muted" style={{ fontSize: 12, margin:'4px 0 10px' }}>جرّب أي مسار على بياناتك الحقيقية فوراً — من غير برنامج خارجي.</p>
        <div className="list-tools" style={{ flexWrap:'wrap', gap: 8, alignItems:'flex-end' }}>
          <div className="field" style={{ margin: 0, minWidth: 220 }}>
            <label>المفتاح (API key)</label>
            <input className="input num" value={token} onChange={(e) => setToken(e.target.value)} placeholder="الصق المفتاح هنا" />
          </div>
          <div className="field" style={{ margin: 0, minWidth: 200 }}>
            <label>المسار</label>
            <select className="input" value={epIdx} onChange={(e) => { setEpIdx(Number(e.target.value)); setResp(null); }}>
              {ENDPOINT_DOCS.map((ep, i) => <option key={ep.path} value={i}>{ep.method} {ep.path}</option>)}
            </select>
          </div>
          {needsParam && (
            <div className="field" style={{ margin: 0, maxWidth: 160 }}>
              <label>القيمة (باركود/رقم)</label>
              <input className="input" value={param} onChange={(e) => setParam(e.target.value)} />
            </div>
          )}
          <button className="btn accent" onClick={runConsole} disabled={busy || !token}><Play size={15} /> تشغيل</button>
        </div>
        {resp && (
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 13, marginBottom: 4 }}>
              الحالة: <span className={`badge ${resp.status >= 200 && resp.status < 300 ?'green' :'gray'}`} style={{ color: resp.status >= 400 ?'var(--red)' : undefined }}>{resp.status}</span>
            </div>
            <pre style={{ background:'var(--bg2)', padding: 10, borderRadius: 8, maxHeight: 320, overflow:'auto', fontSize: 12, direction:'ltr', textAlign:'left' }}>
              {JSON.stringify(resp.body, null, 2)}
            </pre>
          </div>
        )}
      </div>

      {/* ---- request log ---- */}
      {cfg.log && cfg.log.length > 0 && (
        <div className="card">
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            <b>آخر الطلبات</b>
            <button className="btn sm ghost" onClick={() => { clearApiLog(); refresh(); }}><RotateCcw size={13} /> مسح</button>
          </div>
          <div style={{ marginTop: 8 }}>
            {cfg.log.slice(0, 15).map((e, i) => (
              <div key={i} style={{ display:'flex', gap: 8, fontSize: 12, padding:'3px 0', borderBottom:'1px solid var(--line)' }}>
                <span className="muted">{new Date(e.t).toLocaleTimeString('ar-EG')}</span>
                <span className="num">{e.method}</span>
                <code className="num" style={{ flex: 1 }}>{e.path}</code>
                <span className={`badge ${e.status >= 200 && e.status < 300 ?'green' :'gray'}`} style={{ color: e.status >= 400 ?'var(--red)' : undefined }}>{e.status}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
