// Multi-tenant SaaS onboarding: create / sign in to a shop account, then bind
// this device to that account's data. Email confirmation is ON, so a fresh
// signup returns no session — callers show a "confirm your email" state and the
// shop name is held until the first confirmed sign-in.
import { signUpTenant, signInCloud, currentTenantId } from'./supabase';
import { bindToTenant, triggerSync } from'./sync';
import { setSetting } from'./db';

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
export async function connectAccount({ mode, email, password, shopName } = {}) {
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
