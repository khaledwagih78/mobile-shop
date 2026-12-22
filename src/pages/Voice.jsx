import { useEffect, useMemo, useRef, useState } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { db, today, stockOf } from'../db';
import { answerQuestion } from'../voiceQuery';
import { money, fmt } from'../utils';
import { useAuth } from'../auth';


const SUGGESTIONS = ['لخص لي اليوم','أرباحي الشهر ده كام ومين أكتر عميل؟','إيه الأصناف اللي هتخلص قريب؟','أكتر 3 عملاء الشهر ده','مبيعات الشهر ده مقارنة بالشهر اللي فات','مين أكتر واحد اشترى؟','إيه أكتر بند اتباع الشهر ده؟','الأصناف الراكدة من شهر','هامش ربح الشاشات','الخزنة فيها كام؟','مين متأخر في الأقساط؟'];

export default function Voice({ embedded = false }) {
  const { user, activeBranch, branches } = useAuth();
  const invoices = useLiveQuery(() => db.invoices.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const customers = useLiveQuery(() => db.customers.toArray(), [], []);
  const suppliers = useLiveQuery(() => db.suppliers.toArray(), [], []);
  const items = useLiveQuery(() => db.items.toArray(), [], []);
  const payslips = useLiveQuery(() => db.payslips.toArray(), [], []);
  const payments = useLiveQuery(() => db.payments.toArray(), [], []);
  const accounts = useLiveQuery(() => db.accounts.toArray(), [], []);
  const journalEntries = useLiveQuery(() => db.journalEntries.toArray(), [], []);
  const installmentPlans = useLiveQuery(() => db.installmentPlans.toArray(), [], []);

  const [text, setText] = useState('');
  const [answer, setAnswer] = useState(null); // { title, lines[] }
  const [listening, setListening] = useState(false);
  const [micMsg, setMicMsg] = useState('');
  const [log, setLog] = useState([]); // {q, a}
  const ctxRef = useRef(null); // last answer context, for follow-up questions
  // Voice OUTPUT is off by default — the user asks; the app only speaks the
  // answer if they explicitly turn it on. Choice + voice persist locally.
  const [speakOn, setSpeakOn] = useState(() => { try { return localStorage.getItem('kerp_voice_speak') ==='1'; } catch { return false; } });
  const [voiceURI, setVoiceURI] = useState(() => { try { return localStorage.getItem('kerp_voice_uri') ||''; } catch { return''; } });
  const [voices, setVoices] = useState([]);
  const recRef = useRef(null);
  const branchName = branches.find((b) => b.id === activeBranch)?.name ||'الفرع';

  const supported = typeof window !=='undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const ttsOk = typeof window !=='undefined' &&'speechSynthesis' in window;

  // Real installed voices, Arabic first — so changing the choice actually changes the sound.
  const sortedVoices = useMemo(() => {
    const ar = voices.filter((v) => (v.lang ||'').toLowerCase().startsWith('ar'));
    const rest = voices.filter((v) => !(v.lang ||'').toLowerCase().startsWith('ar'));
    return [...ar, ...rest];
  }, [voices]);
  const selectedVoice = useMemo(
    () => voices.find((v) => v.voiceURI === voiceURI) || sortedVoices[0] || null,
    [voices, voiceURI, sortedVoices]
  );

  useEffect(() => {
    if (!ttsOk) return;
    const load = () => setVoices(window.speechSynthesis.getVoices() || []);
    load();
    window.speechSynthesis.onvoiceschanged = load;
    return () => { try { window.speechSynthesis.onvoiceschanged = null; } catch { /* ignore */ } };
  }, [ttsOk]);

  const toggleSpeak = () => setSpeakOn((v) => {
    const n = !v;
    try { localStorage.setItem('kerp_voice_speak', n ?'1' :'0'); } catch { /* ignore */ }
    if (!n) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
    return n;
  });
  const changeVoice = (uri) => { setVoiceURI(uri); try { localStorage.setItem('kerp_voice_uri', uri); } catch { /* ignore */ } };

  // force = true when the user taps the play button (ignores the on/off toggle)
  const speak = (s, force = false) => {
    if (!ttsOk || !s || (!force && !speakOn)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(s);
      if (selectedVoice) { u.voice = selectedVoice; u.lang = selectedVoice.lang; }
      else u.lang ='ar-EG';
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  };

  const run = (raw, forceSpeak = false) => {
    const res = answerQuestion(raw, { invoices, expenses, payslips, payments, customers, suppliers, items, accounts, journalEntries, installmentPlans, branchId: activeBranch, branchName, today: today(), stockOf }, ctxRef.current);
    if (res.context) ctxRef.current = res.context;
    setAnswer(res);
    setLog((l) => [{ q: raw, a: res.speak }, ...l].slice(0, 8));
    speak(res.speak, forceSpeak);
  };

  const startListening = () => {
    setMicMsg('');
    if (!supported) { setMicMsg('المتصفح لا يدعم الإدخال الصوتي — اكتب سؤالك.'); return; }
    try {
      const R = window.SpeechRecognition || window.webkitSpeechRecognition;
      const rec = new R();
      rec.lang ='ar-EG'; rec.interimResults = false; rec.maxAlternatives = 1;
      rec.onstart = () => { setListening(true); setMicMsg(''); };
      rec.onend = () => setListening(false);
      rec.onerror = (e) => {
        setListening(false);
        const c = e && e.error;
        setMicMsg(
          c ==='not-allowed' || c ==='service-not-allowed'
            ?'المتصفح مانع الميكروفون — اسمح بالوصول للميكروفون من إعدادات الموقع، أو اكتب سؤالك.'
            : c ==='no-speech' ?'مسمعتش صوت — جرّب تاني.'
            : c ==='network' ?'التعرّف على الصوت محتاج إنترنت — أو اكتب سؤالك.'
            :'تعذّر تشغيل الميكروفون هنا — جرّب على موبايلك أو اكتب سؤالك.'
        );
      };
      rec.onresult = (e) => { setMicMsg(''); const said = e.results[0][0].transcript; setText(said); run(said); };
      recRef.current = rec;
      rec.start();
    } catch {
      setListening(false);
      setMicMsg('الميكروفون غير متاح هنا — استخدم النسخة على موبايلك أو اكتب سؤالك.');
    }
  };
  const stopListening = () => { try { recRef.current?.stop(); } catch { /* ignore */ } };

  useEffect(() => () => { try { window.speechSynthesis?.cancel(); recRef.current?.stop(); } catch { /* ignore */ } }, []);

  const submit = () => { if (text.trim()) run(text.trim()); };

  if (user && user.role !== 'admin') {
    return <div className="card" style={{ padding: 20 }}>تحليل الأرباح والبيانات للمدير فقط.</div>;
  }

  return (
    <>
      {!embedded && (
        <div className="page-head">
          <h1>تحليل بالصوت <span className="muted" style={{ fontSize: 14 }}>· {branchName}</span></h1>
        </div>
      )}

      <div className="card" style={{ padding: 20, textAlign:'center', marginBottom: 16 }}>
        <button
          onClick={listening ? stopListening : startListening}
          disabled={!supported}
          style={{
            width: 110, height: 110, borderRadius:'50%', border:'none', cursor:'pointer',
            fontSize: 44, color:'#fff',
            background: listening ?'var(--red, #d64545)' :'var(--primary, #0F4C5C)',
            boxShadow: listening ?'0 0 0 8px rgba(214,69,69,.2)' :'0 4px 14px rgba(0,0,0,.2)',
            transition:'all .2s',
          }}
        ></button>
        <div style={{ marginTop: 12, fontWeight: 700 }}>
          {listening ?'بتكلم... قول سؤالك' : supported ?'اضغط وقول سؤالك' :'المتصفح لا يدعم الصوت — اكتب سؤالك'}
        </div>
        {micMsg && <div style={{ marginTop: 6, color:'var(--amber, #b8860b)', fontSize: 13 }}> {micMsg}</div>}

        <div style={{ display:'flex', gap: 8, marginTop: 14, maxWidth: 520, marginInline:'auto' }}>
          <input
            className="input lg" style={{ flex: 1 }} value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key ==='Enter' && submit()}
            placeholder="أو اكتب سؤالك هنا... مثال: مبيعات النهارده كام" />
          <button className="btn" onClick={submit}>تحليل</button>
          <button className="btn ghost" onClick={() => { setText('لخص لي اليوم'); run('لخص لي اليوم', true); }}>لخص لي اليوم</button>
        </div>

        {ttsOk && (
          <div style={{ display:'flex', gap: 14, alignItems:'center', justifyContent:'center', marginTop: 14, flexWrap:'wrap' }}>
            <label style={{ display:'flex', gap: 6, alignItems:'center', cursor:'pointer', fontSize: 14 }}>
              <input type="checkbox" checked={speakOn} onChange={toggleSpeak} />
              ينطق الإجابة صوتياً
            </label>
            {speakOn && (
              sortedVoices.length ? (
                <select className="input" style={{ maxWidth: 240 }} value={selectedVoice ? selectedVoice.voiceURI :''} onChange={(e) => changeVoice(e.target.value)}>
                  {sortedVoices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name} — {v.lang}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="muted" style={{ fontSize: 13 }}>مفيش أصوات مثبتة في المتصفح — الصوت قد لا يعمل هنا</span>
              )
            )}
          </div>
        )}
      </div>

      {answer && (
        <div className="card" style={{ padding: 20, marginBottom: 16, borderInlineStart:'4px solid var(--primary, #0F4C5C)' }}>
          {(answer.parts || [answer]).map((part, pi) => (
            <div key={pi} style={pi > 0 ? { marginTop: 18, paddingTop: 14, borderTop:'1px solid var(--border, #dde5e8)' } : undefined}>
              <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>{part.title}</div>
              {part.lines.map((ln, i) => (
                <div key={i} style={{ fontSize: i === 0 ? 26 : 15, fontWeight: i === 0 ? 800 : 500, marginTop: i === 0 ? 0 : 6, color: i === 0 ?'var(--primary, #0F4C5C)' :'inherit', fontVariantNumeric:'tabular-nums' }}>{ln}</div>
              ))}
              {part.rows && part.rows.length > 0 && (
                <div className="table-wrap" style={{ marginTop: 12 }}>
                  <table>
                    <tbody>{part.rows.map((r, i) => (
                      <tr key={i}><td>{r.name}</td><td className="num" style={{ fontVariantNumeric: 'tabular-nums' }}>{r.value}</td><td className="muted">{r.note}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
          {ttsOk && <button className="btn ghost sm" style={{ marginTop: 12 }} onClick={() => speak(answer.speak, true)}>اسمع الإجابة</button>}
        </div>
      )}

      <div className="section-title">جرّب تسأل</div>
      <div style={{ display:'flex', gap: 8, flexWrap:'wrap', marginBottom: 18 }}>
        {SUGGESTIONS.map((s) => (
          <button key={s} className="badge" style={{ cursor:'pointer', padding:'8px 12px', fontSize: 13 }}
            onClick={() => { setText(s); run(s); }}>{s}</button>
        ))}
      </div>

      {log.length > 0 && (
        <>
          <div className="section-title">آخر الأسئلة</div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>السؤال</th><th>الإجابة</th></tr></thead>
              <tbody>{log.map((r, i) => <tr key={i}><td className="muted">{r.q}</td><td>{r.a}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
