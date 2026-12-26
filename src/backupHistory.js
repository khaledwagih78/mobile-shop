// Device-local, account-scoped operational metadata. Deliberately outside the
// business database: not synced, restored, or sent to the cloud; no password,
// record payload, customer name, filename from disk, or raw server exception.
const PREFIX = 'kerp_recovery_history_v1:';
const MAX_ENTRIES = 240;
const listeners = new Set();
export const recoveryScope = () => {
  try { return localStorage.getItem('kerp_bound_tenant') || 'local'; }
  catch { return 'local'; }
};
const empty = () => ({ events: [], latest: {} });
export function readRecoveryHistory(scope = recoveryScope()) {
  try {
    const raw = localStorage.getItem(PREFIX + scope);
    const h = raw ? JSON.parse(raw) : empty();
    return Array.isArray(h?.events) && h.latest && typeof h.latest === 'object' ? h : empty();
  } catch { return empty(); }
}
export function subscribeRecoveryHistory(listener) {
  listeners.add(listener);
  const onStorage = e => { if (!e.key || e.key.startsWith(PREFIX) || e.key === 'kerp_bound_tenant') listener(); };
  globalThis.addEventListener?.('storage', onStorage);
  return () => { listeners.delete(listener); globalThis.removeEventListener?.('storage', onStorage); };
}

// Keep categorical reasons only; a remote error string may contain secrets.
export function recoveryReason(err) {
  const s = String(err?.message || err || '');
  if (/كلمة السر|كلمة سر|password|decrypt/i.test(s)) return 'password';
  if (/مهلة|timeout/i.test(s)) return 'timeout';
  if (/مؤرشف|conflict|pending|معلقة|معلّقة|بانتظار|غير مزامن/i.test(s)) return 'pending';
  if (/جلسة|تسجيل الدخول|unauthoriz|forbidden|auth/i.test(s)) return 'auth';
  if (/محل تاني|حساب مختلف|tenant/i.test(s)) return 'account';
  if (/غير صالح|ملف|JSON|snapshot|format|manifest|syntax/i.test(s)) return 'format';
  if (/offline|غير متصل|network|الإنترنت|internet/i.test(s)) return 'network';
  if (/quota|storage|مساحة|capacity/i.test(s)) return 'storage';
  return 'unknown';
}
export function recordRecoveryEvent(kind, status, details = {}, scope = recoveryScope()) {
  // Best effort; never block, retry, or change sync because recording failed.
  const e = { kind, status, at: new Date().toISOString() };
  if (details.reason) e.reason = details.reason;
  if (details.snapshotAt) e.snapshotAt = details.snapshotAt;
  if (Number.isSafeInteger(details.pending)) e.pending = details.pending;
  if (Number.isSafeInteger(details.conflicts)) e.conflicts = details.conflicts;
  try {
    const h = readRecoveryHistory(scope);
    const prev = h.events[0];
    // Heartbeats while offline can otherwise swamp the useful history.
    if (kind === 'sync' && ['offline','idle'].includes(status) &&
        prev?.kind === kind && prev?.status === status) return;
    h.events = [e, ...h.events].slice(0, MAX_ENTRIES);
    h.latest[kind + ':' + status] = e;
    localStorage.setItem(PREFIX + scope, JSON.stringify(h));
  } catch { /* history is optional telemetry, not authority */ }
  for (const listener of listeners) { try { listener(); } catch { /* ignore UI errors */ } }
}
