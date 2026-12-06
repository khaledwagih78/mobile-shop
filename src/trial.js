// ---------- time-limited trial / demo builds ----------
// A build becomes a trial build ONLY when it was compiled with VITE_TRIAL_DAYS>0
// (see `vite build --mode trial` + .env.trial). Owner/normal builds have it unset
// and every function here is inert for them.
//
// The trial NEVER writes the `plan` setting (which syncs and can be re-selected in
// the picker). Instead the effective plan is DERIVED on read: while the trial is
// live the app behaves as `TRIAL_PLAN` (full), and the moment it ends it falls back
// to `free`. A real activation code always overrides the trial. The only persisted
// trial state is device-local (localStorage): the start date + the latest clock we
// have ever seen (so winding the system clock back can't extend the trial).

import { getSetting } from './db';
import { IS_SAAS } from './supabase';
import { getSaasPlanStateFresh } from './accountPlan';

const DAYS = Number(import.meta.env.VITE_TRIAL_DAYS) || 0;

export const IS_TRIAL = DAYS > 0;
export const TRIAL_DAYS = DAYS;
export const TRIAL_PLAN = import.meta.env.VITE_TRIAL_PLAN || 'pro';

const KEY = 'kerp_trial';
const DAY_MS = 86400000;

// Pure date math — no storage, no globals — so it is trivially testable.
// `now` and `lastSeen` are ISO strings (or Date); returns the trial view.
export function computeTrial({ start, lastSeen, now, days, plan }) {
  const startMs = new Date(start).getTime();
  // Resist clock rollback: the effective "now" is the latest instant we have
  // ever observed, never an earlier one the user's clock was moved back to.
  const effNow = Math.max(new Date(now).getTime(), new Date(lastSeen || now).getTime());
  const endMs = startMs + days * DAY_MS;
  const msLeft = endMs - effNow;
  const expired = msLeft <= 0;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    daysLeft: Math.max(0, Math.ceil(msLeft / DAY_MS)),
    expired,
    plan: expired ? 'free' : plan,
  };
}

function read() {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
}
function write(o) {
  try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* ignore */ }
}

// Device-local trial state. Initialises the start date on first run, and ratchets
// `lastSeen` forward so a backward clock change cannot buy extra days.
export function getTrial(now = new Date()) {
  if (!IS_TRIAL) return { isTrial: false, expired: false, daysLeft: 0, plan: null };
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  let rec = read();
  if (!rec || !rec.start) rec = { start: nowIso, lastSeen: nowIso };
  // lastSeen only ever moves forward
  const lastSeen = rec.lastSeen && rec.lastSeen > nowIso ? rec.lastSeen : nowIso;
  if (lastSeen !== rec.lastSeen || !read()) write({ start: rec.start, lastSeen });
  return { isTrial: true, ...computeTrial({ start: rec.start, lastSeen, now: nowIso, days: TRIAL_DAYS, plan: TRIAL_PLAN }) };
}

// The plan the app should behave as, right now. Order of precedence:
//   1) a valid activation code (its plan, already stored by applyLicenseCode)
//   2) an active trial  -> TRIAL_PLAN (full)
//   3) an expired trial -> free
//   4) not a trial build -> the stored plan as usual
// SaaS builds instead derive it from the shop ACCOUNT (14-day trial from account
// creation, or a server-side activation) and ignore the local `plan` setting.
export async function getEffectivePlan() {
  if (IS_SAAS) return (await getSaasPlanStateFresh()).plan;
  const stored = await getSetting('plan', 'full');
  if (!IS_TRIAL) return stored;
  const code = await getSetting('licenseCode', '');
  if (code) return stored; // a real license always wins over the trial
  const t = getTrial();
  return t.expired ? 'free' : TRIAL_PLAN;
}
