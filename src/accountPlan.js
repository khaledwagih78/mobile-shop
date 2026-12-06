// ---------- SaaS accounts: 14-day trial + server-side activation ----------
// Every shop account gets the full program for SAAS_TRIAL_DAYS counted from the
// ACCOUNT's creation date (auth.users.created_at — a server timestamp, so
// reinstalling the app or clearing the device does not restart it). After that
// the account drops to the free plan until the owner activates it.
//
// Activation lives on the server, in the account's auth app_metadata
// ({ plan: 'basic'|'pro'|'enterprise', plan_exp?: 'YYYY-MM-DD' }). Only the owner
// can set it (Supabase dashboard / SQL); a customer cannot edit app_metadata.
// See supabase/activate-account.sql.
//
// The app must keep working offline and with an expired session, so the account
// info is cached on the device (refreshed whenever a session is readable) and the
// latest clock ever seen is ratcheted so winding the clock back buys nothing.
import { supabase } from './supabase';

export const SAAS_TRIAL_DAYS = 14;
export const SAAS_TRIAL_PLAN = 'pro'; // full features during the trial

const KEY_INFO = 'kerp_account_plan';
const KEY_SEEN = 'kerp_account_seen';
const DAY_MS = 86400000;
const SERVER_CHECK_MS = 10 * 60 * 1000;

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

export function accountInfoFromUser(user) {
  if (!user || !user.id) return null;
  const meta = user.app_metadata || {};
  return {
    tenant: user.id,
    created: user.created_at || null,
    plan: meta.plan ? String(meta.plan) : null,
    planExp: meta.plan_exp ? String(meta.plan_exp) : null,
  };
}

/**
 * Pure: which plan an account behaves as right now.
 * Returns { status: 'active'|'trial'|'expired'|'unknown', plan, daysLeft, planExp }.
 */
export function deriveSaasPlan({ info, now, lastSeen, days = SAAS_TRIAL_DAYS, trialPlan = SAAS_TRIAL_PLAN }) {
  const nowMs = new Date(now).getTime();
  const effNow = Math.max(nowMs, lastSeen ? new Date(lastSeen).getTime() : nowMs);
  const today = new Date(effNow).toISOString().slice(0, 10);

  if (info && info.plan && info.plan !== 'free' && (!info.planExp || today <= info.planExp)) {
    return { status: 'active', plan: info.plan, daysLeft: 0, planExp: info.planExp || null };
  }
  if (!info || !info.created) {
    // Account not known on this device yet: never lock a shop out over it.
    return { status: 'unknown', plan: trialPlan, daysLeft: days, planExp: null };
  }
  const msLeft = new Date(info.created).getTime() + days * DAY_MS - effNow;
  if (msLeft <= 0) return { status: 'expired', plan: 'free', daysLeft: 0, planExp: info.planExp || null };
  return { status: 'trial', plan: trialPlan, daysLeft: Math.ceil(msLeft / DAY_MS), planExp: null };
}

export function readAccountInfo() {
  try { return JSON.parse(lsGet(KEY_INFO)) || null; } catch { return null; }
}

// `fromServer`: the user came from the server (getUser), not the locally stored
// session. The stored session's app_metadata is a snapshot from when its token
// was minted, so it must never overwrite activation info the server already gave
// us for the same account (that would undo a fresh activation or cancellation).
export function rememberAccountUser(user, { fromServer = false } = {}) {
  const info = accountInfoFromUser(user);
  if (!info) return null;
  const prev = readAccountInfo();
  if (!fromServer && prev && prev.fromServer && prev.tenant === info.tenant) {
    info.plan = prev.plan;
    info.planExp = prev.planExp;
    info.fromServer = true;
  } else if (fromServer) {
    info.fromServer = true;
  }
  lsSet(KEY_INFO, JSON.stringify(info));
  return info;
}

// Called when the device is unbound from its account (sign-out).
export function clearAccountInfo() {
  lsDel(KEY_INFO);
  _lastServerCheck = 0;
}

// The latest instant ever observed on this device (only moves forward).
function ratchetSeen(now) {
  const nowIso = new Date(now).toISOString();
  const prev = lsGet(KEY_SEEN);
  const seen = prev && prev > nowIso ? prev : nowIso;
  if (seen !== prev) lsSet(KEY_SEEN, seen);
  return seen;
}

/** Synchronous view from the device cache (for banners rendered inline). */
export function getSaasPlanState(now = new Date()) {
  const lastSeen = ratchetSeen(now);
  return deriveSaasPlan({ info: readAccountInfo(), now, lastSeen });
}

let _lastServerCheck = 0;
let _refreshing = null;

/**
 * Refresh the cached account info: first from the locally stored session (no
 * network), then — at most every 10 minutes, or when forced — from the server, so
 * an activation the owner just set shows up without signing in again.
 * Never throws; with no session the cache is left as it is.
 */
export function refreshAccountInfo({ force = false } = {}) {
  if (!supabase) return Promise.resolve(readAccountInfo());
  if (_refreshing) return _refreshing;
  _refreshing = (async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || !session.user) return readAccountInfo();
      rememberAccountUser(session.user);
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (online && (force || Date.now() - _lastServerCheck > SERVER_CHECK_MS)) {
        _lastServerCheck = Date.now();
        const { data, error } = await supabase.auth.getUser();
        if (!error && data && data.user && data.user.id === session.user.id) rememberAccountUser(data.user, { fromServer: true });
      }
    } catch { /* keep the cache */ }
    return readAccountInfo();
  })().finally(() => { _refreshing = null; });
  return _refreshing;
}

/** Refresh (best-effort) then derive the account's plan state. */
export async function getSaasPlanStateFresh(now = new Date()) {
  await refreshAccountInfo();
  return getSaasPlanState(now);
}
