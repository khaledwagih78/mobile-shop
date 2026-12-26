// Local screen-privacy lock, not encryption or server authorization.
// Password verifier lives in the current shop's tenant-scoped settings (the
// existing account binding/sync clears that table when adopting another shop).
// A separate password and salt per shop; no defaults, no test overrides.
import { liveQuery } from 'dexie';
import { db, getSetting } from './db';

const KEY = 'profitPasswordV1';
const ITERATIONS = 210_000;
export const PROFIT_UNLOCK_MS = 10 * 60 * 1000;
const LOCKOUT_MS = 60 * 1000;
const listeners = new Set();
let session = null;
let generation = 0;
let timer = null;
let subscription = null;
let detach = null;
const attempts = new Map();

const ls = key => { try { return localStorage.getItem(key); } catch { return null; } };
const scope = () => ls('kerp_bound_tenant') || 'local-shop';
const principal = () => ls('kerp_user');
const emit = () => listeners.forEach(fn => { try { fn(); } catch { /* ignore */ } });
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const bytesOf = value => Uint8Array.from(value.match(/../g).map(b => parseInt(b, 16)));
const safeRecord = r => r?.version === 1 && r.scope === scope() &&
  r.iterations === ITERATIONS && /^[0-9a-f]{32}$/.test(r.salt) && /^[0-9a-f]{64}$/.test(r.digest);
const fingerprint = r => safeRecord(r) ? [r.scope, r.salt, r.digest].join(':') : null;
const matchingAdmin = async (user) => {
  if (user?.role !== 'admin' || String(user.id) !== principal()) return null;
  const current = await db.users.get(user.id);
  return current?.role === 'admin' && String(current.id) === principal() ? current : null;
};
const derive = async (password, salt) => {
  const crypto = globalThis.crypto;
  if (!crypto?.subtle || !crypto?.getRandomValues) {
    throw new Error('القفل يحتاج متصفح آمن (HTTPS) أو نسخة الكمبيوتر الداعمة للتشفير.');
  }
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: 'PBKDF2', salt: bytesOf(salt), iterations: ITERATIONS, hash: 'SHA-256',
  }, key, 256));
};
const equal = (a, b) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
};

export async function profitPasswordConfigured(user) {
  if (!await matchingAdmin(user)) return false;
  return Boolean(safeRecord(await getSetting(KEY)));
}

export function profitSessionGeneration() { return generation; }
// True only while an admin has unlocked profits in this very session/shop. Used by
// data paths (e.g. the local API) that have no React user in scope.
export function isProfitSessionActive() {
  return Boolean(session && session.until > Date.now() && session.scope === scope() && session.userId === principal());
}
export function isProfitUnlocked(user) {
  return Boolean(session && session.until > Date.now() && session.scope === scope() &&
    session.userId === principal() && user?.role === 'admin' && session.userId === String(user.id));
}
export function subscribeProfitGate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function lockProfit() {
  generation++;
  const changed = session !== null;
  session = null;
  if (timer) clearTimeout(timer);
  timer = null;
  subscription?.unsubscribe();
  subscription = null;
  detach?.();
  detach = null;
  if (changed) emit();
}

// Reverify the actual signed-in local admin's PIN on setup/reset; the
// independent profit password is never stored in plaintext. A reset always
// locks current sessions; normal account settings sync carries the verifier.
// It does not magically remove offline copies or retroactively revoke them.
export async function configureProfitPassword(user, adminPin, password) {
  const startedScope = scope(), startedUser = principal(), attempt = generation;
  const admin = await matchingAdmin(user);
  if (!admin || typeof adminPin !== 'string' || String(admin.pin) !== adminPin || !adminPin) {
    throw new Error('يلزم رمز دخول المدير الصحيح لتعيين كلمة سر الأرباح.');
  }
  if (typeof password !== 'string' || password.length < 10 || password.length > 128 || password === adminPin) {
    throw new Error('اكتب كلمة سر مستقلة من 10 أحرف/أرقام على الأقل (غير رمز دخول المدير).');
  }
  const crypto = globalThis.crypto;
  if (!crypto?.subtle || !crypto?.getRandomValues) throw new Error('القفل يحتاج اتصال HTTPS أو نسخة الكمبيوتر الداعمة للتشفير.');
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const digest = hex(await derive(password, salt));
  const confirmed = await matchingAdmin(user);
  if (!confirmed || String(confirmed.pin) !== adminPin ||
      startedScope !== scope() || startedUser !== principal() || attempt !== generation) {
    throw new Error('تغيّر الحساب أو الجلسة. أعد المحاولة.');
  }
  await db.transaction('rw', db.settings, db.users, async () => {
    const current = await matchingAdmin(user);
    if (!current || String(current.pin) !== adminPin || scope() !== startedScope ||
        principal() !== startedUser || generation !== attempt) throw new Error('تغيّر الحساب أو الجلسة.');
    await db.settings.put({ key: KEY, value: { version: 1, scope: startedScope, salt, digest, iterations: ITERATIONS } });
  });
  lockProfit();
}

function watchSession(user, record) {
  const key = fingerprint(record), start = generation;
  subscription = liveQuery(async () => ({
    key: fingerprint(await getSetting(KEY)),
    admin: await matchingAdmin(user),
  })).subscribe({
    next: value => {
      if (generation === start && (key !== value.key || !value.admin || !isProfitUnlocked(user))) lockProfit();
    },
    error: () => { if (generation === start) lockProfit(); },
  });
  const verify = () => { if (!isProfitUnlocked(user)) lockProfit(); };
  const storageChanged = event => {
    if (event.key == null || ['kerp_user','kerp_bound_tenant'].includes(event.key)) lockProfit();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', storageChanged);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', verify);
  detach = () => {
    if (typeof window !== 'undefined') window.removeEventListener('storage', storageChanged);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', verify);
  };
}

export async function unlockProfit(user, password) {
  const startedScope = scope(), startedUser = principal(), attempt = generation;
  const id = startedScope + ':' + startedUser;
  if (!await matchingAdmin(user)) return false;
  const meter = attempts.get(id) || { failures: 0, until: 0, running: false };
  if (meter.until > Date.now() || meter.running) return false;
  meter.running = true;
  attempts.set(id, meter);
  try {
    const record = await getSetting(KEY);
    if (!safeRecord(record) || typeof password !== 'string' || !password.length || password.length > 128) return false;
    const actual = await derive(password, record.salt);
    const confirmed = await matchingAdmin(user);
    const latest = await getSetting(KEY);
    if (!confirmed || scope() !== startedScope || principal() !== startedUser ||
        generation !== attempt || fingerprint(record) !== fingerprint(latest)) return false;
    if (!equal(actual, bytesOf(record.digest))) {
      meter.failures++;
      if (meter.failures >= 5) { meter.until = Date.now() + LOCKOUT_MS; meter.failures = 0; }
      return false;
    }
    meter.failures = 0;
    meter.until = 0;
    lockProfit();
    session = { userId: startedUser, scope: startedScope, until: Date.now() + PROFIT_UNLOCK_MS };
    timer = setTimeout(lockProfit, PROFIT_UNLOCK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    watchSession(user, record);
    emit();
    return true;
  } finally { meter.running = false; }
}
