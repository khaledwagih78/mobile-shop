// A restored snapshot contains old edit times. SaaS sync uses this marker to
// force a complete push and skip deletion reconciliation until that push succeeds.
export const KEY_RESTORE_PENDING = 'kerp_restore_full_push';

export function markRestoreNeedsFullPush() {
  try { localStorage.setItem(KEY_RESTORE_PENDING, '1'); } catch { /* ignore */ }
}
