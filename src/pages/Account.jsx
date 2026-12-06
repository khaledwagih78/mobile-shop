import { useState, useEffect } from'react';
import { connectAccount, resumeSession, resendConfirmation } from'../account';
import { localDataCounts } from'../sync';
import { currentTenantId } from'../supabase';

// Multi-tenant SaaS entry screen: a shop creates or signs in to its cloud
// account (email + password). Shown until this device is bound to an account.
// Email confirmation is ON, so a fresh signup lands on a "check your email" state.
export default function Account() {
  const [mode, setMode] = useState('signin'); //'signin' |'signup'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shopName, setShopName] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo] = useState(''); // set when email confirmation is pending
  const [counts, setCounts] = useState(null); // shop data already on this device
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendMsg, setResendMsg] = useState(null); // { ok, text } after a resend

  const hasLocalData = Boolean(counts && (counts.items || counts.invoices || counts.customers));
  const isSignup = mode === 'signup';

  useEffect(() => {
    let active = true;
    (async () => {
      const c = await localDataCounts().catch(() => null);
      if (active) setCounts(c);
      // A session can already exist here — e.g. the email-confirmation link
      // opened this app. Bind it the same safe way as a normal sign-in.
      if (await currentTenantId()) {
        setLoading(true);
        const r = await resumeSession({ allowWipeWithData: false });
        if (!active) return;
        setLoading(false);
        if (!r.ok) setErr(r.status === 'needsWipeConfirm'
          ?'الجهاز ده عليه بيانات محل. سجّل الدخول تاني وعلّم على «فهمت» عشان نكمّل.'
          : (r.error ||'تعذّر تجهيز الحساب.'));
      }
    })();
    return () => { active = false; };
  }, []);

  const submit = async (e) => {
    if (e) e.preventDefault();
    if (!email || !password || (isSignup && !shopName)) return;
    if (hasLocalData && !confirmWipe) return;
    setErr('');
    setLoading(true);
    try {
      const r = await connectAccount({
        mode, email, password,
        shopName: isSignup ? shopName : undefined,
        allowWipeWithData: confirmWipe,
      });
      if (!r.ok) {
        setErr(r.error ||'تعذّر إتمام العملية، حاول مرة أخرى.');
      } else if (r.status === 'needsEmailConfirm') {
        setSentTo(email.trim());
      }
      // status 'active' → the device is bound and the Shell swaps this screen out.
    } catch {
      setErr('حصل خطأ غير متوقع، حاول لاحقاً.');
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    setResendMsg(null);
    setResending(true);
    try {
      const r = await resendConfirmation(sentTo);
      setResendMsg(r.ok
        ? { ok: true, text:'بعتنا رسالة تأكيد جديدة. بُصّ في الإيميل (وفي سبام/المهملات).' }
        : { ok: false, text: r.error ||'تعذّر إعادة الإرسال، حاول تاني بعد شوية.' });
    } catch {
      setResendMsg({ ok: false, text:'تعذّر إعادة الإرسال، حاول تاني بعد شوية.' });
    } finally {
      setResending(false);
    }
  };

  // Email-confirmation pending state
  if (sentTo) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <div className="login-header">
            <div className="login-brand-bar" />
            <h1 className="login-title">📧 أكّد بريدك الإلكتروني</h1>
            <p className="login-subtitle">بعتنالك رسالة على <b>{sentTo}</b></p>
          </div>
          <p style={{ lineHeight: 1.9, color:'var(--muted, #555)' }}>
            افتح الرسالة واضغط على رابط التأكيد، وبعدها ارجع هنا وسجّل الدخول بنفس
            الإيميل والباسورد. (لو مالقيتهاش، بُصّ في سبام/المهملات.)
          </p>
          <button
            type="button"
            className="login-btn"
            onClick={() => { setSentTo(''); setMode('signin'); setPassword(''); setResendMsg(null); }}
          >
            تمام، هسجّل الدخول
          </button>
          <div style={{ textAlign:'center', marginTop: 14 }}>
            <button
              type="button"
              onClick={resend}
              disabled={resending}
              style={{ background:'none', border:'none', color:'var(--accent, #2563eb)', cursor: resending ? 'default' : 'pointer', fontSize: 14 }}
            >
              {resending ? 'لحظة...' : 'إعادة إرسال رسالة التأكيد'}
            </button>
            {resendMsg && (
              <div className={resendMsg.ok ? undefined : 'login-error'} style={resendMsg.ok ? { color:'var(--green, #15803d)', fontSize: 14, marginTop: 6 } : { marginTop: 6 }}>
                {resendMsg.text}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-header">
          <div className="login-brand-bar" />
          <h1 className="login-title">{isSignup ? 'إنشاء حساب محلك' : 'تسجيل الدخول'}</h1>
          <p className="login-subtitle">
            {isSignup ? 'ابدأ محلك على السحابة — بياناتك خاصة بيك وحدك' : 'ادخل بحساب محلك'}
          </p>
        </div>

        {hasLocalData && (
          <div style={{ background:'#fff7e6', border:'1px solid #f0c36d', borderRadius: 8, padding: 12, marginBottom: 14, lineHeight: 1.8, fontSize: 14 }}>
            ⚠️ الجهاز ده عليه بيانات محل ({counts.items} صنف، {counts.invoices} فاتورة، {counts.customers} عميل).
            لما تدخل بالحساب، بيانات الحساب هي اللي هتظهر مكانها — وقبلها <b>هننزّلك ملف نسخة احتياطية</b> من بيانات الجهاز.
            <label style={{ display:'flex', gap: 8, alignItems:'center', marginTop: 8, cursor:'pointer' }}>
              <input type="checkbox" checked={confirmWipe} onChange={(e) => setConfirmWipe(e.target.checked)} />
              فهمت، كمّل
            </label>
          </div>
        )}

        <form onSubmit={submit}>
          {isSignup && (
            <div className="login-field">
              <label className="login-label">اسم المحل</label>
              <input
                className="login-input"
                value={shopName}
                onChange={(e) => { setShopName(e.target.value); setErr(''); }}
                placeholder="مثال: محل النور للموبايلات"
              />
            </div>
          )}

          <div className="login-field">
            <label className="login-label">الإيميل</label>
            <input
              className="login-input"
              type="email"
              dir="ltr"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setErr(''); }}
              placeholder="owner@example.com"
            />
          </div>

          <div className="login-field">
            <label className="login-label">الباسورد</label>
            <input
              className="login-input"
              type="password"
              dir="ltr"
              value={password}
              onChange={(e) => { setPassword(e.target.value); setErr(''); }}
              placeholder="••••••••"
            />
            {err && <div className="login-error">{err}</div>}
          </div>

          <button
            type="submit"
            className="login-btn"
            disabled={!email || !password || (isSignup && !shopName) || (hasLocalData && !confirmWipe) || loading}
          >
            {loading ? 'لحظة...' : isSignup ? 'إنشاء الحساب' : 'دخول'}
          </button>
        </form>

        <div style={{ textAlign:'center', marginTop: 16 }}>
          <button
            type="button"
            onClick={() => { setMode(isSignup ? 'signin' : 'signup'); setErr(''); }}
            style={{ background:'none', border:'none', color:'var(--accent, #2563eb)', cursor:'pointer', fontSize: 14 }}
          >
            {isSignup ? 'عندك حساب؟ سجّل الدخول' : 'محل جديد؟ اعمل حساب'}
          </button>
        </div>
      </div>
    </div>
  );
}
