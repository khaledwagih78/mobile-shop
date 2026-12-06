import { useState, useEffect } from'react';
import { supabase, ensureCloudAuth, cloudAuthConfigured, currentTenantId } from'./supabase';
import { db, nowISO, setApplyingRemote, isBootstrapAdmin, ensureSeed } from'./db';

// Re-exported for tests and callers; defined in db.js (ensureSeed needs it too).
export { isBootstrapAdmin };

// Must stay in sync with supabase/schema.sql
export const SYNC_TABLES = ['items','customers','suppliers','invoices','payments','stockMoves','expenses','recurringExpenses','employees','empRecords','users','branches','lines','transactions','profiles','auditLog','deliveries','requests','productions','accounts','journalEntries','installmentPlans','leads','priceLists','coupons','assets','payslips','projects','workOrders','repVisits','cashCloses',
];

// Helper to determine the latest edit timestamp of a record
const editTime = (r) => (r && (r.updatedAt || r.createdAt)) ||'';

// Build one cloud row from a local record for a multi-tenant push. The row is
// scoped to the signed-in tenant (owner_id), the local record is stored whole in
// `data`, and `_at` is the PUSH time (the cursor other devices pull against).
export const buildPushRow = (record, ownerId, at) => ({
  owner_id: ownerId,
  id: record.id,
  data: record,
  _at: at,
});

// Timestamps stored in localStorage to enable incremental delta syncing
const KEY_LAST_PUSH ='kerp_last_push_at';
const KEY_LAST_PULL ='kerp_last_pull_at';
const KEY_LAST_RECONCILE ='kerp_last_reconcile_at';
// Which cloud account (tenant) the local data currently belongs to. When the
// signed-in account differs from this, the device adopts the account's data
// (wipe local, full pull) instead of pushing the old/foreign rows up.
const KEY_BOUND_TENANT ='kerp_bound_tenant';

// 60-second safety window to absorb potential clock skew across devices
const SKEW_WINDOW_MS = 60_000;

let _status = { state:'idle', at: null, error: null };
const _listeners = new Set();

function setState(s) {
  _status = s;
  for (const cb of _listeners) cb(s);
}

// Non-hook read of the latest sync status (e.g. to verify a final upload).
export function getSyncStatus() {
  return _status;
}

export function useSyncStatus() {
  const [s, setS] = useState(_status);
  useEffect(() => {
    _listeners.add(setS);
    return () => _listeners.delete(setS);
  }, []);
  return s;
}

/**
 * Pushes only newly modified / created local records to Supabase (Delta Push),
 * plus processes pending deletion records from syncQueue.
 */
async function pushIncremental(forceFull = false) {
  const errors = [];
  const pushStart = nowISO();

  // Multi-tenant: every write is scoped to the signed-in tenant. Without a
  // session there is no tenant to stamp, so we never write (RLS would reject it
  // anyway, and we must not scatter unscoped rows). Abort the push cleanly.
  const ownerId = await currentTenantId();
  if (!ownerId) {
    errors.push('لا يوجد تسجيل دخول للحساب — لم تتم المزامنة.');
    return errors;
  }

  // 1. Process deletions queued in syncQueue
  const deleteOps = await db.syncQueue
    .filter((q) => q.synced === 0 && q.op ==='delete')
    .toArray();

  for (const { table, payload } of deleteOps) {
    if (!SYNC_TABLES.includes(table)) continue;
    const { error } = await supabase.from(table).delete().eq('id', payload.id);
    if (error) {
      console.warn(`[sync] delete ${table}#${payload.id}:`, error.message);
      errors.push(`حذف ${table}: ${error.message}`);
    }
  }

  // 2. Determine incremental cutoff
  let lastPush = null;
  try { lastPush = localStorage.getItem(KEY_LAST_PUSH); } catch { /* ignore */ }

  const useIncremental = !forceFull && Boolean(lastPush);
  const cutoff = useIncremental
    ? new Date(new Date(lastPush).getTime() - SKEW_WINDOW_MS).toISOString()
    : null;

  // 3. Upsert modified records per table
  for (const tableName of SYNC_TABLES) {
    let recordsToPush = [];
    if (useIncremental && cutoff) {
      // Delta: read only records edited or created after cutoff
      recordsToPush = await db[tableName]
        .filter((r) => editTime(r) >= cutoff)
        .toArray();
    } else {
      // Full push: read all records
      recordsToPush = await db[tableName].toArray();
    }

    // Never upload the local bootstrap admin — keep it device-local to avoid
    // accumulating duplicate "المدير" logins in the shared cloud.
    if (tableName === 'users') {
      recordsToPush = recordsToPush.filter((r) => !isBootstrapAdmin(r));
    }

    if (!recordsToPush.length) continue;

    for (let i = 0; i < recordsToPush.length; i += 500) {
      // `_at` is the PUSH time, not the record's own edit time: it is the cursor
      // other devices use for incremental pulls (`_at >= lastPull`), so it must
      // reflect when the row reached the server. (Conflict resolution still uses
      // the record's own updatedAt — newer-wins.) Rows are scoped to the tenant.
      const batch = recordsToPush
        .slice(i, i + 500)
        .map((r) => buildPushRow(r, ownerId, pushStart));
      const { error } = await supabase
        .from(tableName)
        .upsert(batch, { onConflict:'owner_id,id' });
      if (error) {
        const msg =`upsert ${tableName}: ${error.message}`;
        console.warn('[sync]', msg);
        errors.push(msg);
      }
    }
  }

  // 4. Sync Settings
  const settings = await db.settings.toArray();
  if (settings.length) {
    const { error } = await supabase
      .from('settings')
      .upsert(
        settings.map((r) => ({ owner_id: ownerId, key: r.key, data: r, _at: pushStart })),
        { onConflict:'owner_id,key' },
      );
    if (error) {
      const msg =`upsert settings: ${error.message}`;
      console.warn('[sync]', msg);
      errors.push(msg);
    }
  }

  // Mark all processed queued ops as synced
  await db.syncQueue.where('synced').equals(0).modify({ synced: 1 });

  // Update last push time only if there were no push errors
  if (errors.length === 0) {
    try { localStorage.setItem(KEY_LAST_PUSH, pushStart); } catch { /* ignore */ }
  }

  return errors;
}

/**
 * Pulls changes from Supabase.
 * - Incremental by default (only rows with _at >= lastPullAt).
 * - Periodically reconciles deletions (every 15 min or on forceFull) using lightweight ID checks.
 */
async function pullIncremental(canDelete, forceFull = false) {
  const errors = [];
  const pullStart = nowISO();

  let lastPull = null;
  let lastReconcile = 0;
  try {
    lastPull = localStorage.getItem(KEY_LAST_PULL);
    lastReconcile = Number(localStorage.getItem(KEY_LAST_RECONCILE)) || 0;
  } catch { /* ignore */ }

  const useIncremental = !forceFull && Boolean(lastPull);
  const cutoff = useIncremental
    ? new Date(new Date(lastPull).getTime() - SKEW_WINDOW_MS).toISOString()
    : null;

  // Periodic reconcile for deletions: run if forceFull or if 15 minutes elapsed
  const shouldReconcile = canDelete && (forceFull || (Date.now() - lastReconcile > 15 * 60 * 1000));

  for (const tableName of SYNC_TABLES) {
    let serverRecords = [];
    let offset = 0;
    let pageErr = false;

    // 1. Fetch updated rows
    while (true) {
      let query = supabase.from(tableName).select('data, _at');
      if (useIncremental && cutoff) {
        query = query.gte('_at', cutoff);
      }
      // Stable ordering so range paging can't skip/duplicate rows mid-upsert.
      query = query.order('id', { ascending: true }).range(offset, offset + 999);

      const { data, error } = await query;
      if (error) {
        const msg =`pull ${tableName}: ${error.message}`;
        console.warn('[sync]', msg);
        errors.push(msg);
        pageErr = true;
        break;
      }
      if (!data?.length) break;
      serverRecords.push(...data.map((r) => r.data));
      if (data.length < 1000) break;
      offset += 1000;
    }

    if (pageErr) continue;

    // 2. Apply newer-wins merge for fetched records with smart branch stock merging
    if (serverRecords.length) {
      const local = await db[tableName].toArray();
      const localMap = new Map(local.map((r) => [r.id, r]));
      const toPut = [];
      for (const sr of serverRecords) {
        const lr = localMap.get(sr.id);
        if (!lr) {
          toPut.push(sr);
          continue;
        }
        if (tableName === 'items' && sr.stocks && lr.stocks) {
          // Merge stocks per branch: preserve newest update for each branch
          const mergedStocks = { ...sr.stocks, ...lr.stocks };
          const srBranchTimes = sr.branchUpdatedAt || {};
          const lrBranchTimes = lr.branchUpdatedAt || {};
          const allBranches = new Set([...Object.keys(sr.stocks), ...Object.keys(lr.stocks)]);
          for (const b of allBranches) {
            const srTime = srBranchTimes[b] || editTime(sr);
            const lrTime = lrBranchTimes[b] || editTime(lr);
            mergedStocks[b] = srTime >= lrTime ? sr.stocks[b] : lr.stocks[b];
          }
          const baseRecord = editTime(sr) >= editTime(lr) ? sr : lr;
          toPut.push({
            ...baseRecord,
            stocks: mergedStocks,
            branchUpdatedAt: { ...lrBranchTimes, ...srBranchTimes },
          });
        } else if (editTime(sr) >= editTime(lr)) {
          toPut.push(sr);
        }
      }
      if (toPut.length) {
        setApplyingRemote(true);
        try {
          await db[tableName].bulkPut(toPut);
        } finally {
          setApplyingRemote(false);
        }
      }
    }

    // 3. Reconcile deletions if scheduled (ID-only query, never re-downloads full data).
    //    CRITICAL: the id list MUST be fully paged. PostgREST caps a single response
    //    at 1000 rows, so an unpaged select('id') on a table with more rows (e.g. a
    //    2000+ item catalog) would return only the first 1000 ids and this routine
    //    would then wrongly delete every local row beyond that page.
    if (shouldReconcile) {
      const serverIds = new Set();
      let idOffset = 0;
      let idPageErr = false;
      while (true) {
        const { data: idRows, error: idErr } = await supabase
          .from(tableName)
          .select('id')
          .order('id', { ascending: true })
          .range(idOffset, idOffset + 999);
        if (idErr) { idPageErr = true; break; }
        if (!idRows?.length) break;
        for (const r of idRows) serverIds.add(Number(r.id));
        if (idRows.length < 1000) break;
        idOffset += 1000;
      }
      if (!idPageErr) {
        const localIds = await db[tableName].toCollection().primaryKeys();
        let toDelete = localIds.filter((id) => !serverIds.has(Number(id)));
        // Never reconcile-delete the device-local bootstrap admin: it is
        // intentionally never pushed, so it is always "missing" on the server.
        if (tableName === 'users' && toDelete.length) {
          const rows = await db[tableName].bulkGet(toDelete);
          toDelete = toDelete.filter((_, i) => !isBootstrapAdmin(rows[i]));
        }
        if (toDelete.length) {
          setApplyingRemote(true);
          try {
            await db[tableName].bulkDelete(toDelete);
          } finally {
            setApplyingRemote(false);
          }
        }
      }
    }
  }

  // Settings pull
  const { data: settRows, error: settErr } = await supabase.from('settings').select('data');
  if (settErr) {
    const msg =`pull settings: ${settErr.message}`;
    console.warn('[sync]', msg);
    errors.push(msg);
  } else if (settRows?.length) {
    await db.settings.bulkPut(settRows.map((r) => r.data));
  }

  if (errors.length === 0) {
    try {
      localStorage.setItem(KEY_LAST_PULL, pullStart);
      if (shouldReconcile) localStorage.setItem(KEY_LAST_RECONCILE, String(Date.now()));
    } catch { /* ignore */ }
  }

  return errors;
}

// ---------- multi-tenant: binding the local DB to one cloud account ----------

// Clear all synced business data locally (never touches device-local prefs in
// localStorage). Used when adopting a different account's data or signing out.
async function wipeLocalTenantData() {
  setApplyingRemote(true);
  try {
    for (const t of SYNC_TABLES) { await db[t].clear(); }
    await db.settings.clear();
  } finally {
    setApplyingRemote(false);
  }
}

function clearSyncCursors() {
  try {
    localStorage.removeItem(KEY_LAST_PUSH);
    localStorage.removeItem(KEY_LAST_PULL);
    localStorage.removeItem(KEY_LAST_RECONCILE);
  } catch { /* ignore */ }
}

// Pull-first exactly when the device is bound to the signed-in account but has
// not completed a push yet (just adopted / fresh): adopt the cloud before any
// push. Not when bound to a different account (that path wipes + re-adopts), nor
// when signed out.
export const shouldPullFirst = ({ boundTenant, sessionTenant, hasPushed }) =>
  Boolean(sessionTenant) && boundTenant === sessionTenant && !hasPushed;

// Bind this device to a cloud account. If it currently holds another account's
// data (or none), replace it with that account's cloud snapshot: wipe local,
// reset cursors, record the account, then full-sync (adopt). Called after the
// account's session is established (see connectAccount).
export async function bindToTenant(tenantId) {
  let bound = null;
  try { bound = localStorage.getItem(KEY_BOUND_TENANT); } catch { /* ignore */ }
  if (bound !== tenantId) {
    await wipeLocalTenantData();
    clearSyncCursors();
    try { localStorage.setItem(KEY_BOUND_TENANT, tenantId); } catch { /* ignore */ }
  }
  await syncAll({ forceFull: true });
  // After adopting the account's data, guarantee the local bootstrap exists (a
  // brand-new tenant has an empty cloud, so the wipe left no admin/branch/
  // accounts to log in with). No-op for an existing tenant that pulled its own.
  try { await ensureSeed(); } catch { /* ignore */ }
}

// Sign-out side of binding: drop the account's local data and the binding so the
// next account starts clean. (The Supabase session itself is cleared by
// signOutCloud in supabase.js.)
export async function unbindTenant() {
  await wipeLocalTenantData();
  clearSyncCursors();
  try { localStorage.removeItem(KEY_BOUND_TENANT); } catch { /* ignore */ }
}

let _syncing = false;
const SYNC_TIMEOUT_MS = 25_000;

function withTimeout(promise, ms, message) {
  let t;
  const timer = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}

/**
 * Main sync entry point.
 * Options:
 * - forceFull: boolean (if true, bypasses delta timestamps and syncs all records)
 */
export async function syncAll(options = {}) {
  const forceFull = Boolean(options && options.forceFull);
  if (_syncing) return;
  // No cloud configured in this build (e.g. a trial/demo build) → stay local.
  if (!supabase) {
    setState({ state: 'idle', at: _status.at, error: null });
    return;
  }
  if (!navigator.onLine) {
    setState({ state:'offline', at: _status.at, error: null });
    return;
  }

  _syncing = true;
  setState({ state:'syncing', at: _status.at, error: null });

  try {
    // Sign in as the shop owner first (required by the secured schema).
    // No-op when no owner credentials are configured (legacy open schema).
    const authed = await ensureCloudAuth();
    if (!authed && cloudAuthConfigured) {
      setState({
        state:'error',
        at: _status.at,
        error:'تعذّر تسجيل الدخول للسحابة — تأكد من بيانات حساب المالك (VITE_SUPABASE_OWNER_EMAIL / PASSWORD)',
      });
      _syncing = false;
      return;
    }

    // Multi-tenant: resolve the signed-in account (tenant).
    const sessionTenant = await currentTenantId();
    if (!sessionTenant) {
      // Not signed in to any account → nothing to sync; stay local-only.
      setState({ state:'idle', at: _status.at, error: null });
      _syncing = false;
      return;
    }
    let boundTenant = null;
    let adoptedInline = false;
    try { boundTenant = localStorage.getItem(KEY_BOUND_TENANT); } catch { /* ignore */ }
    if (boundTenant !== sessionTenant) {
      adoptedInline = true;
      // The local data belongs to a different (or no) account than the one now
      // signed in. Adopt the signed-in account's data INLINE (wipe local, reset
      // cursors, record the account) instead of pushing stale/foreign rows up
      // under it. Falling through then pull-firsts (no push cursor) to download it.
      await wipeLocalTenantData();
      clearSyncCursors();
      try { localStorage.setItem(KEY_BOUND_TENANT, sessionTenant); } catch { /* ignore */ }
      boundTenant = sessionTenant;
    }

    const allErrors = await withTimeout(
      (async () => {
        let hasPushed = false;
        try { hasPushed = !!localStorage.getItem(KEY_LAST_PUSH); } catch { /* ignore */ }
        if (shouldPullFirst({ boundTenant, sessionTenant, hasPushed })) {
          // Freshly bound to this account: adopt the cloud before any push.
          const pullStart = nowISO();
          const pullErrors = await pullIncremental(false, true);
          // Mark "pushed up to now" so the NEXT sync does an incremental push of
          // only genuinely new local edits — not a blind re-push of what we pulled.
          if (pullErrors.length === 0) {
            try { localStorage.setItem(KEY_LAST_PUSH, pullStart); } catch { /* ignore */ }
          }
          return pullErrors;
        }
        const pushErrors = await pushIncremental(forceFull);
        // Only allow pulling deletions if the push completed cleanly
        const pullErrors = await pullIncremental(pushErrors.length === 0, forceFull);
        return [...pushErrors, ...pullErrors];
      })(),
      SYNC_TIMEOUT_MS,'انتهت مهلة المزامنة — تأكد من الاتصال بالإنترنت وتوافر خادم Supabase',
    );

    // An inline adopt wiped the local data; make sure the device still has its
    // local bootstrap (admin login, default branch, chart of accounts).
    if (adoptedInline) {
      try { await ensureSeed(); } catch { /* ignore */ }
    }

    if (allErrors.length) {
      const summary = allErrors.slice(0, 3).join('\n');
      const more = allErrors.length > 3 ?`\n... و${allErrors.length - 3} أخطاء أخرى` :'';
      setState({ state:'error', at: _status.at, error: summary + more });
    } else {
      setState({ state:'ok', at: nowISO(), error: null });
    }
  } catch (err) {
    console.warn('[sync]', err.message);
    setState({ state:'error', at: _status.at, error: err.message });
  } finally {
    _syncing = false;
  }
}

let _debounce = null;
export function triggerSync() {
  clearTimeout(_debounce);
  _debounce = setTimeout(() => syncAll(), 2500);
}

/**
 * Registers PWA Background Sync via Service Worker if supported by the browser.
 */
export function registerBackgroundSync() {
  if (typeof navigator !=='undefined' &&'serviceWorker' in navigator &&'SyncManager' in window) {
    navigator.serviceWorker.ready
      .then((reg) => reg.sync.register('kerp-sync'))
      .catch((e) => console.debug('[sync] BackgroundSync not registered:', e.message));
  }
}

/**
 * Starts auto sync:
 * - Runs immediately
 * - Triggers on'online' event
 * - Triggers on tab focus / phone unlock ('visibilitychange')
 * - Heartbeat interval every 60 seconds
 * - Tries registering Service Worker Background Sync
 */
// Bump when a fix requires every device to re-pull once. On boot, a device whose
// stored version is older clears ONLY its pull cursors, forcing a single full
// re-pull so it recovers any rows a previous buggy cursor skipped.
//
// We deliberately do NOT clear the PUSH cursor: pushes are blind upserts (no
// newer-wins), so forcing a full re-push would let a stale device overwrite the
// cloud's newer rows with its own older copies. A full pull alone heals safely.
const SYNC_FIX_VERSION = '2';

function runSyncMigrations() {
  try {
    if (localStorage.getItem('kerp_sync_fix') !== SYNC_FIX_VERSION) {
      localStorage.removeItem(KEY_LAST_PULL);
      localStorage.removeItem(KEY_LAST_RECONCILE);
      localStorage.setItem('kerp_sync_fix', SYNC_FIX_VERSION);
    }
  } catch { /* ignore */ }
}

export function startAutoSync() {
  runSyncMigrations();
  syncAll();

  // Best-effort encrypted cloud backup on startup (throttled to its own interval).
  if (typeof window !=='undefined') {
    setTimeout(() => {
      import('./cloudBackup').then((m) => m.maybeAutoCloudBackup()).catch(() => {});
    }, 8000);
  }

  if (typeof window !=='undefined') {
    window.addEventListener('online', () => syncAll());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState ==='visible') {
        syncAll();
      }
    });
    setInterval(() => syncAll(), 60_000);
  }

  registerBackgroundSync();
}
