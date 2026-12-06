// Multi-tenant SaaS onboarding: create / sign in to a shop account, then bind
// this device to that account's data. Email confirmation is ON, so a fresh
// signup returns no session — callers show a "confirm your email" state and the
// shop name is held until the first confirmed sign-in.
import { useState, useEffect } from'react';
import { supabase, signUpTenant, signInCloud, signOutCloud, currentTenantId } from'./supabase';
import { bindToTenant, unbindTenant, syncAll, triggerSync, getSyncStatus } from'./sync';
import { setSetting } from'./db';

// While connectAccount is binding the device to an account (wipe local, pull the
// account's data, re-seed the local admin), the app must keep showing the
// account screen — otherwise the PIN login mounts against data that is about to
// be replaced and remembers a user id that no longer exists.
let _binding = false;
const _bindingListeners = new Set();
function setBinding(v) {
  _binding = v;
  for (const cb of _bindingListeners) cb(v);
}

// Reactive cloud session state: null while loading, then true/false. Updates on
// sign-in / sign-out / email confirmation via Supabase's auth state changes.
// Reports false while an account bind is still in progress.
export function useCloudSession() {
  const [signedIn, setSignedIn] = useState(supabase ? null : false);
  const [binding, setBindingState] = useState(_binding);
  useEffect(() => {
    _bindingListeners.add(setBindingState);
    return () => { _bindingListeners.delete(setBindingState); };
  }, []);
  useEffect(() => {
    if (!supabase) { setSignedIn(false); return undefined; }
    let active = true;
    supabase.auth.getSession().then(({ data }) => { if (active) setSignedIn(!!data.session); }).catch(() => { if (active) setSignedIn(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => { if (active) setSignedIn(!!session); });
    return () => { active = false; try { sub.subscription.unsubscribe(); } catch { /* ignore */ } };
  }, []);
  if (signedIn === null) return null;
  return signedIn && !binding;
}

const KEY_PENDING_SHOP ='kerp_pending_shop_name';

/**
 * connectAccount({ mode, email, password, shopName? })
 *   mode 'signup' -> create a shop account.
 *   mode 'signin' -> sign in to an existing account.
 * Returns { ok, status?, error? } where status is:
 *   'active'            -> signed in; device bound to the account's data.
 *   'needsEmailConfirm' -> signup ok but the email must be confirmed first.
 * No tenant data (shop name, sync) is written before a session exists.
 */
export async function connectAccount(args = {}) {
  setBinding(true);
  try {
    return await connectAccountInner(args);
  } finally {
    setBinding(false);
  }
}

async function connectAccountInner({ mode, email, password, shopName } = {}) {
  if (mode === 'signup') {
    const r = await signUpTenant(email, password);
    if (!r.ok) return { ok: false, error: r.error };
    if (r.status === 'needsEmailConfirm') {
      try { if (shopName) localStorage.setItem(KEY_PENDING_SHOP, String(shopName)); } catch { /* ignore */ }
      return { ok: true, status: 'needsEmailConfirm' };
    }
    return finishSignedIn(shopName); // confirmation off → immediate session
  }

  const r = await signInCloud(email, password);
  if (!r.ok) return { ok: false, error: r.error };
  return finishSignedIn(shopName);
}

// The signed-in account's email (for display), or '' when signed out.
export async function currentAccountEmail() {
  if (!supabase) return '';
  try {
    const { data: { user } } = await supabase.auth.getUser();
    return (user && user.email) || '';
  } catch { return ''; }
}

// Sign this device out of its shop account: push any pending local edits up
// first, then end the session and drop the account's local data + binding so
// the next account on this device starts clean. Callers reload the page after
// so no in-memory state from the old account survives.
// Refuses (returns { ok:false }) when offline or when the final upload fails,
// because signing out wipes this device's copy — unpushed edits would be lost.
export async function signOutAccount() {
  if (typeof navigator !=='undefined' && navigator.onLine === false) {
    return { ok: false, error: 'الجهاز مش متصل بالإنترنت — اتصل الأول عشان نرفع آخر تعديلاتك قبل الخروج.' };
  }
  await syncAll();
  // Only a clean, completed sync ('ok') proves everything is uploaded. A sync
  // that errored, or was skipped because another one was still running, is not.
  if (getSyncStatus().state !=='ok') {
    return { ok: false, error: 'تعذّر التأكد من رفع آخر تعديلاتك للسحابة — حاول تاني بعد شوية قبل تسجيل الخروج.' };
  }
  await signOutCloud();
  await unbindTenant();
  try { localStorage.removeItem('kerp_user'); } catch { /* ignore */ }
  return { ok: true };
}

// Once a session exists: adopt the account's cloud data FIRST (bindToTenant
// wipes local + pulls), THEN apply a pending/explicit shop name so it is not
// wiped by the adopt and gets pushed up on the next sync. A returning sign-in
// with no pending name keeps the account's existing shop name untouched.
async function finishSignedIn(shopName) {
  const tenantId = await currentTenantId();
  if (!tenantId) return { ok: false, error: 'تعذّر تأكيد الجلسة.' };

  await bindToTenant(tenantId);

  let pending = null;
  try { pending = localStorage.getItem(KEY_PENDING_SHOP); } catch { /* ignore */ }
  const name = shopName || pending;
  if (name) {
    await setSetting('bizName', String(name));
    try { localStorage.removeItem(KEY_PENDING_SHOP); } catch { /* ignore */ }
    triggerSync();
  }
  return { ok: true, status: 'active' };
}
