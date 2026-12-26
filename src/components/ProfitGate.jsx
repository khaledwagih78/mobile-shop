import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../auth';
import { Modal } from './UI';
import { configureProfitPassword, isProfitUnlocked, lockProfit, profitPasswordConfigured, subscribeProfitGate, unlockProfit } from '../profitGate';

export function useProfitUnlocked() {
  const user = useAuth()?.user;
  return useSyncExternalStore(subscribeProfitGate, () => isProfitUnlocked(user), () => false);
}

export function ProfitPasswordModal({ onClose, onUnlocked, change = false }) {
  const user = useAuth()?.user;
  const [configured, setConfigured] = useState(null);
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    profitPasswordConfigured(user).then(r => { if (active) setConfigured(r); })
      .catch(() => { if (active) setErr('تعذّر فتح إعدادات كلمة سر الأرباح.'); });
    return () => { active = false; };
  }, [user?.id, user?.role]);
  if (user?.role !== 'admin') return null;
  const setup = change || configured === false;
  const submit = async () => {
    if (configured === null || busy) return;
    setErr('');
    setBusy(true);
    try {
      if (setup) {
        if (pw !== confirm) throw new Error('كلمتا السر غير متطابقتين.');
        await configureProfitPassword(user, pin, pw);
        // Initial setup may open the view immediately. A deliberate reset
        // always leaves it locked, so the new password is required next time.
        if (!change && await unlockProfit(user, pw)) { onUnlocked?.(); }
        onClose();
      } else {
        if (!await unlockProfit(user, pw)) throw new Error('لم يُفتح القفل. راجع كلمة السر أو انتظر دقيقة لو تكررت المحاولات.');
        onUnlocked?.();
        onClose();
      }
    } catch (e) { setErr(e.message || 'تعذّر إظهار الأرباح.'); }
    finally { setPw(''); setConfirm(''); setPin(''); setBusy(false); }
  };
  return <Modal title={setup ? 'تعيين كلمة سر الأرباح' : 'إظهار الأرباح'} onClose={busy ? () => {} : onClose}>
    <p className="muted" style={{ marginBottom: 10 }}>
      {setup ? 'كلمة سر مستقلة لهذا المحل فقط؛ تسري على الأجهزة بعد مزامنة الإعدادات. يلزم رمز دخول المدير لتعيينها.'
        : 'المدير فقط يستطيع إظهار الأرباح لمدة 10 دقائق. القفل يحمي العرض على الشاشة، وليس تشفيرًا للبيانات.'}
    </p>
    {configured !== null && <>
      {setup && <div className="field"><label>رمز دخول المدير</label>
        <input className="input" type="password" autoComplete="current-password" value={pin} onChange={e => setPin(e.target.value)} />
      </div>}
      <div className="field"><label>{setup ? 'كلمة سر الأرباح الجديدة (10 أحرف/أرقام على الأقل، يفضّل جملة)' : 'كلمة سر الأرباح'}</label>
        <input className="input lg" type="password" autoFocus={!setup} autoComplete={setup ? 'new-password' : 'current-password'} value={pw} onChange={e=>setPw(e.target.value)}
          onKeyDown={e=>{ if (!setup && e.key === 'Enter') submit(); }} />
      </div>
      {setup && <div className="field"><label>تأكيد كلمة السر الجديدة</label>
        <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} />
      </div>}
    </>}
    {err && <p role="alert" style={{ color:'var(--red)' }}>{err}</p>}
    <div style={{ display:'flex', gap:8 }}>
      <button className="btn block" disabled={busy || configured === null} onClick={submit}>{busy ? 'جاري التحقق…' : setup ? 'حفظ كلمة السر' : 'إظهار الأرباح'}</button>
      <button className="btn ghost" disabled={busy} onClick={onClose}>إلغاء</button>
    </div>
  </Modal>;
}
export function ProfitLockButton({ className = 'btn ghost' }) {
  const user = useAuth()?.user;
  const unlocked = useProfitUnlocked();
  const [asking, setAsking] = useState(false);
  if (user?.role !== 'admin') return null;
  return <>
    <button type="button" className={className} onClick={() => unlocked ? lockProfit() : setAsking(true)}>
      {unlocked ? 'إخفاء الأرباح' : 'إظهار الأرباح'}
    </button>
    {asking && <ProfitPasswordModal onClose={() => setAsking(false)} />}
  </>;
}
export function ProfitGate({ children, message }) {
  const user = useAuth()?.user;
  const unlocked = useProfitUnlocked();
  if (unlocked) return children;
  return <div className="card empty">
    <p>{user?.role !== 'admin' ? 'عرض الأرباح للمدير فقط.' : message || 'الأرباح مخفية — أدخل كلمة سر الأرباح عشان تظهر.'}</p>
    <ProfitLockButton />
  </div>;
}
export function ProfitPasswordSettings() {
  const user = useAuth()?.user;
  const [show, setShow] = useState(false);
  if (user?.role !== 'admin') return null;
  return <div className="card" style={{maxWidth:640}}>
    <h2>قفل عرض الأرباح</h2>
    <p>مدير المحل فقط؛ إغلاق تلقائي خلال 10 دقائق وعند تغيير المستخدم. كلمة سر المحل تُزامَن ضمن الإعدادات بعد نجاح المزامنة.</p>
    <button className="btn ghost" onClick={()=>setShow(true)}>تعيين / تغيير كلمة سر الأرباح</button>
    {show && <ProfitPasswordModal change onClose={()=>setShow(false)} />}
  </div>;
}
