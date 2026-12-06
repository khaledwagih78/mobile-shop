// Supabase client — publishable (anon) key is safe to expose in client-side code.
// Reads from environment variables (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) with fallback.
import { createClient } from'@supabase/supabase-js';

// No hardcoded fallbacks. A build with no VITE_SUPABASE_* configured does NOT
// connect to any cloud at all — sync becomes a silent no-op. This keeps demo /
// trial builds fully offline and makes it impossible for any build to quietly
// sync to a project whose key was baked in by accident.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

// True only when a project URL + key were provided at build time.
export const cloudConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// `null` when unconfigured — callers must guard (see sync.js / cloudBackup.js).
export const supabase = cloudConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

// ---------- cloud owner sign-in ----------
// The secured schema (supabase/schema.sql) locks every business table so only a
// signed-in user (role `authenticated`) can read/write; the public (role `anon`)
// can read ONLY the `public_catalog` view (name + sale price). For sync to work
// the app must therefore sign in as the shop's owner account first.
//
// Credentials come from the shop's .env (set once per shop; see schema.sql):
//   VITE_SUPABASE_OWNER_EMAIL / VITE_SUPABASE_OWNER_PASSWORD
//
// If no credentials are configured, sign-in is skipped and the app keeps using
// the plain anon connection — which still works against the OLD open schema, so
// shops that don't use the public storefront are unaffected.
const OWNER_EMAIL = import.meta.env.VITE_SUPABASE_OWNER_EMAIL ||'';
const OWNER_PASSWORD = import.meta.env.VITE_SUPABASE_OWNER_PASSWORD ||'';

export const cloudAuthConfigured = Boolean(OWNER_EMAIL && OWNER_PASSWORD);

// Multi-tenant SaaS build: opted in EXPLICITLY with VITE_SAAS=1 (set only in
// .env.saas / the SaaS dev env). It is never inferred from missing owner
// credentials: the legacy web build also has no baked creds, and it must keep the
// single-owner sync path against the legacy schema (no owner_id, no account gate).
export const IS_SAAS = cloudConfigured && !cloudAuthConfigured && import.meta.env.VITE_SAAS ==='1';
export const isSaasMode = () => IS_SAAS;

let _authInFlight = null;

/**
 * Ensures the Supabase client has a signed-in owner session before syncing.
 * - No credentials configured  -> returns true (stay on anon; legacy open schema).
 * - Already has a valid session -> returns true.
 * - Otherwise signs in with the owner email/password.
 * Returns true if the connection is ready to sync, false if sign-in failed.
 */
export async function ensureCloudAuth() {
  if (!supabase) return false; // no cloud configured in this build

  // 1) Already signed in on THIS device (persisted session). This is how the
  //    web / mobile build authenticates — after a one-time manual cloud sign-in
  //    the Supabase session is kept on the device and resumed automatically.
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session) return true;
  } catch { /* fall through */ }

  // 2) No session, and no owner credentials baked into this build → stay
  //    unauthenticated. With RLS this returns NOTHING, so a stranger who opens a
  //    public URL (or a demo build) can never reach the owner's data.
  if (!cloudAuthConfigured) return false;

  // De-dupe concurrent callers (sync heartbeat can fire in parallel)
  if (_authInFlight) return _authInFlight;

  _authInFlight = (async () => {
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email: OWNER_EMAIL,
        password: OWNER_PASSWORD,
      });
      if (error) {
        console.warn('[cloud-auth] sign-in failed:', error.message);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('[cloud-auth] sign-in error:', e?.message || e);
      return false;
    } finally {
      _authInFlight = null;
    }
  })();

  return _authInFlight;
}

// ---------- manual cloud sign-in (web / mobile) ----------
// Lets the owner connect a device (e.g. a phone) to their cloud by entering the
// Supabase owner email + password once. Only the SESSION is persisted on-device
// (by supabase-js), never the password. Builds that bake owner creds (the desktop
// owner build) don't need this.
export async function signInCloud(email, password) {
  if (!supabase) return { ok: false, error: 'لا يوجد اتصال سحابي في هذه النسخة.' };
  const { error } = await supabase.auth.signInWithPassword({
    email: String(email || '').trim(),
    password: String(password || ''),
  });
  if (error) return { ok: false, error: error.message || 'فشل تسجيل الدخول للسحابة.' };
  return { ok: true };
}

// Signs THIS device out only. The default global scope would revoke the refresh
// tokens of every device on the account and bounce them all to the sign-in screen.
export async function signOutCloud() {
  if (supabase) { try { await supabase.auth.signOut({ scope:'local' }); } catch { /* ignore */ } }
}

export async function cloudSignedIn() {
  if (!supabase) return false;
  try { const { data: { session } } = await supabase.auth.getSession(); return !!session; } catch { return false; }
}

// ---------- multi-tenant SaaS: self-service account layer ----------
// A shop self-registers with email + password. Email confirmation is ON, so
// signUp returns NO session until the user confirms; callers show a
// "check your email" state and only proceed once a session exists.
// The shop name is stored on the ACCOUNT (user_metadata.shop_name), not on the
// device, so it is applied to the right account however the user first signs in
// (in-app sign-in, or the session arriving via the email-confirmation link).
export async function signUpTenant(email, password, shopName) {
  if (!supabase) return { ok: false, error: 'لا يوجد اتصال سحابي في هذه النسخة.' };
  const { data, error } = await supabase.auth.signUp({
    email: String(email || '').trim(),
    password: String(password || ''),
    options: shopName ? { data: { shop_name: String(shopName) } } : undefined,
  });
  if (error) return { ok: false, error: error.message || 'فشل إنشاء الحساب.' };
  // With email confirmation ON, signing up an email that already has a
  // confirmed account returns no error, just an obfuscated user with no
  // identities — and no email is sent. Report it as "already registered".
  const user = data && data.user;
  if (user && !(data && data.session) && Array.isArray(user.identities) && user.identities.length === 0) {
    return { ok: false, error: 'User already registered' };
  }
  // data.session is null while email confirmation is pending.
  return { ok: true, status: data && data.session ? 'active' : 'needsEmailConfirm' };
}

// The signed-in account id = the tenant id. Read from the locally stored
// session (no network round-trip): a transient getUser() failure must not look
// like "signed out". The server still enforces scope via RLS on every request.
export async function currentTenantId() {
  if (!supabase) return null;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return (session && session.user && session.user.id) || null;
  } catch { return null; }
}

// The signed-in account's metadata (e.g. { shop_name }), or {}.
export async function currentTenantMeta() {
  if (!supabase) return {};
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return (session && session.user && session.user.user_metadata) || {};
  } catch { return {}; }
}
