// Multi-tenant SaaS onboarding: create / sign in to a shop account, then bind
// this device to that account's data. Email confirmation is ON, so a fresh
// signup returns no session — callers show a "confirm your email" state. The shop
// name is stored on the account itself (user_metadata.shop_name) and applied
// when the account's data is first adopted (see sync.js).
import { useState, useEffect } from'react';
import { supabase, IS_SAAS, signUpTenant, signInCloud, signOutCloud, currentTenantId } from'./supabase';
import { bindToTenant, unbindTenant, syncAll, getSyncStatus } from'./sync';
import { lockProfit } from'./profitGate';

const KEY_BOUND_TENANT ='kerp_bound_tenant';

// While a bind is running (wipe local, pull the account's data, seed the local
// admin), the app keeps showing the account screen — otherwise the PIN login
// would mount against data that is about to be replaced.
let _binding = false;
const _bindingListeners = new Set();
function setBinding(v) {
  if (v) lockProfit();
  _binding = v;
  for (const cb of _bindingListeners) cb(v);
}

/**
 * Which screen a build should show:
 *  - legacy builds: always the app.
 *  - SaaS: the account screen until this device has been bound to an account
 *    (or while a bind is running). Once bound, the app opens even OFFLINE or
 *    with an expired session — the shop must be able to sell without internet;
 *    only syncing needs a live session.
 */
export const accountGate = ({ saas, bound, binding }) => {
  if (!saas) return'app';
  if (binding || !bound) return'account';
  return'app';
};

export function useAccountGate() {
  const [binding, setBindingState] = useState(_binding);
  useEffect(() => {
    _bindingListeners.add(setBindingState);
    return () => { _bindingListeners.delete(setBindingState); };
  }, []);
  let bound = null;
  try { bound = localStorage.getItem(KEY_BOUND_TENANT); } catch { /* ignore */ }
  return accountGate({ saas: IS_SAAS, bound, binding });
}

// The Dashboard "back up your data — it is saved only on this device" nag.
// True for legacy builds (unchanged). In SaaS the shop's data already lives in
// its cloud account, so that warning would be wrong — hide it there.
export const showBackupNag = ({ saas, overdue }) => Boolean(overdue) && !saas;

const WIPE_CONFIRM_MSG ='الجهاز ده عليه بيانات محل. علّم على «فهمت» تحت عشان نكمّل: هننزّلك ملف نسخة احتياطية منها الأول، وبعدها نحط بيانات حسابك مكانها.';

/**
 * connectAccount({ mode, email, password, shopName?, allowWipeWithData? })
 *   mode 'signup' -> create a shop account.
 *   mode 'signin' -> sign in to an existing account.
 * Returns { ok, status?, error? } where status is:
 *   'active'            -> signed in; device bound to the account's data.
 *   'needsEmailConfirm' -> signup ok but the email must be confirmed first.
 *   'needsWipeConfirm'  -> this device holds shop data; the user must confirm
 *                          replacing it (a backup file is downloaded first).
 */
export async function connectAccount(args = {}) {
  setBinding(true);
  try {
    return await connectAccountInner(args);
  } finally {
    setBinding(false);
  }
}

async function connectAccountInner({ mode, email, password, shopName, allowWipeWithData = false } = {}) {
  if (mode === 'signup') {
    const r = await signUpTenant(email, password, shopName);
    if (!r.ok) return { ok: false, error: translateAuthError(r.error) };
    if (r.status === 'needsEmailConfirm') return { ok: true, status:'needsEmailConfirm' };
    return finishSignedIn({ allowWipeWithData }); // confirmation off → immediate session
  }
  const r = await signInCloud(email, password);
  if (!r.ok) return { ok: false, error: translateAuthError(r.error) };
  return finishSignedIn({ allowWipeWithData });
}

// Supabase auth answers in English ("Invalid login credentials", ...). The shop
// owner reads Arabic, so map the common ones; anything already Arabic (our own
// messages) passes through, and unknown English gets a friendly generic line.
const AUTH_ERRORS = [
  [/invalid login credentials|invalid_credentials/i,'الإيميل أو الباسورد غلط. راجعهم وجرّب تاني.'],
  [/email not confirmed|email_not_confirmed/i,'لسه ماأكّدتش الإيميل. افتح رسالة التأكيد اللي بعتناها واضغط على الرابط، وبعدها سجّل الدخول.'],
  [/already registered|already been registered|user_already_exists|email_exists/i,'الإيميل ده عليه حساب بالفعل. سجّل الدخول بيه بدل ما تعمل حساب جديد.'],
  [/password should be at least|password is too short|weak_password|weak password/i,'الباسورد قصير أو ضعيف — لازم يكون 6 حروف/أرقام على الأقل.'],
  [/rate limit|too many requests|only request this after|over_(email_send|request)_rate_limit/i,'محاولات كتير ورا بعض. استنى دقيقة وجرّب تاني.'],
  [/unable to validate email|invalid format|email_address_invalid/i,'الإيميل مكتوب غلط. راجعه وجرّب تاني.'],
  [/signups not allowed|signup_disabled/i,'إنشاء حسابات جديدة مقفول حالياً.'],
  [/failed to fetch|network|fetch failed/i,'مفيش اتصال بالإنترنت أو السيرفر مش بيرد. اتأكد من النت وجرّب تاني.'],
];
const AUTH_ERROR_FALLBACK ='تعذّر إتمام العملية، حاول مرة أخرى.';

export function translateAuthError(msg) {
  const text = String(msg || '').trim();
  if (!text) return AUTH_ERROR_FALLBACK;
  if (/[؀-ۿ]/.test(text)) return text; // already Arabic
  for (const [re, ar] of AUTH_ERRORS) if (re.test(text)) return ar;
  return AUTH_ERROR_FALLBACK;
}

/**
 * Re-send the sign-up confirmation email (from the "check your email" screen).
 * Returns { ok, error? } with the error already in Arabic.
 */
export async function resendConfirmation(email) {
  if (!supabase) return { ok: false, error:'لا يوجد اتصال سحابي في هذه النسخة.' };
  const addr = String(email || '').trim();
  if (!addr) return { ok: false, error:'اكتب الإيميل الأول.' };
  try {
    const { error } = await supabase.auth.resend({ type:'signup', email: addr });
    if (error) return { ok: false, error: translateAuthError(error.message) };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: translateAuthError(e && e.message) };
  }
}

/**
 * For a session that arrived without connectAccount (e.g. the email-confirmation
 * link opened this app): bind this device to it, with the same safeguards.
 */
export async function resumeSession({ allowWipeWithData = false } = {}) {
  setBinding(true);
  try {
    return await finishSignedIn({ allowWipeWithData });
  } finally {
    setBinding(false);
  }
}

// Once a session exists, bind this device to the account. If the device holds
// shop data and the user has not confirmed replacing it, end the new session
// again (so it cannot linger against the wrong data) and ask for confirmation.
// Any other failure (no account id, the bind itself throwing) also ends the
// session, so no signed-in-but-unbound session is left behind.
async function finishSignedIn({ allowWipeWithData }) {
  const tenantId = await currentTenantId();
  if (!tenantId) {
    await signOutCloud();
    return { ok: false, error:'تعذّر تأكيد الجلسة. سجّل الدخول تاني.' };
  }

  let bind;
  try {
    bind = await bindToTenant(tenantId, { allowWipeWithData });
  } catch {
    await signOutCloud();
    return { ok: false, error:'حصلت مشكلة وإحنا بنجهّز بيانات حسابك على الجهاز ده. اتأكد من النت وسجّل الدخول تاني.' };
  }
  if (bind.reason === 'hasData') {
    await signOutCloud();
    return { ok: false, status:'needsWipeConfirm', error: WIPE_CONFIRM_MSG };
  }
  if (bind.reason === 'backupFailed') {
    await signOutCloud();
    return { ok: false, error:'تعذّر تنزيل نسخة احتياطية من بيانات الجهاز، فماسحناش حاجة. حاول تاني.' };
  }
  return { ok: true, status:'active' };
}

// The signed-in account's email (for display), or '' when signed out.
export async function currentAccountEmail() {
  if (!supabase) return '';
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return (session && session.user && session.user.email) || '';
  } catch { return ''; }
}

// Sign this device out of its shop account: push any pending local edits up
// first, then end the session and drop the account's local data + binding so
// the next account on this device starts clean. Callers reload the page after
// so no in-memory state from the old account survives.
// Refuses (returns { ok:false }) when offline or when the final upload is not
// confirmed, because signing out wipes this device's copy.
export async function signOutAccount() {
  lockProfit();
  if (typeof navigator !=='undefined' && navigator.onLine === false) {
    return { ok: false, error:'الجهاز مش متصل بالإنترنت — اتصل الأول عشان نرفع آخر تعديلاتك قبل الخروج.' };
  }
  if (!(await currentTenantId())) {
    return { ok: false, error:'جلسة الحساب منتهية على الجهاز ده — ادخل تاني الأول (من نفس الكارت) عشان نرفع آخر تعديلاتك قبل الخروج.' };
  }
  await syncAll();
  // Only a clean, completed sync ('ok') proves everything is uploaded. A sync
  // that errored, or was skipped because another one was still running, is not.
  if (getSyncStatus().state !=='ok') {
    return { ok: false, error:'تعذّر التأكد من رفع آخر تعديلاتك للسحابة — حاول تاني بعد شوية قبل تسجيل الخروج.' };
  }
  await signOutCloud();
  await unbindTenant();
  try { localStorage.removeItem('kerp_user'); } catch { /* ignore */ }
  return { ok: true };
}
