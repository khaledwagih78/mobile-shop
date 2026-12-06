import { useState, useEffect } from'react';
import { supabase, ensureCloudAuth, cloudAuthConfigured, currentTenantId, currentTenantMeta, isSaasMode } from'./supabase';
import { db, nowISO, setApplyingRemote, isBootstrapAdmin, ensureSeed, ensureLocalAdmin, getSetting, setSetting } from'./db';
import { clearAccountInfo } from'./accountPlan';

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
// When the device was (re)bound to its account. After the adopt pull succeeds the
// push cursor is set to THIS time — not the pull time — so anything the shop
// edited between the bind and a (possibly much later) successful pull still uploads.
const KEY_BIND_AT ='kerp_bind_at';
// Set after a backup is restored into a SaaS account. Restored rows keep their
// original (old) edit times, so an incremental push would skip them and the next
// reconcile would then delete them locally as "not on the server". While set,
// pushes are FULL and deletions are not reconciled; cleared after a clean push.
const KEY_RESTORE_PENDING ='kerp_restore_full_push';

export function markRestoreNeedsFullPush() {
  try { localStorage.setItem(KEY_RESTORE_PENDING,'1'); } catch { /* ignore */ }
}

// 60-second safety window to absorb potential clock skew across devices
const SKEW_WINDOW_MS = 60_000;

// Settings have no edit timestamps, so this device remembers a short fingerprint
// of each setting as last sent to / received from the cloud, and uploads only the
// ones that differ. (Before, every device re-uploaded and re-downloaded ALL
// settings — logo image included — every minute, and two devices could keep
// overwriting each other's change forever.)
const KEY_SETTINGS_SENT ='kerp_settings_sent';
const KEY_TABLE_RECONCILE ='kerp_table_reconcile_at';
const fingerprint = (value) => {
  const s = JSON.stringify(value);
  let h = 0x811c9dc5; // FNV-1a 32-bit
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${s.length}:${(h >>> 0).toString(36)}`;
};
const readSettingsSent = () => { try { return JSON.parse(localStorage.getItem(KEY_SETTINGS_SENT)) || {}; } catch { return {}; } };
const writeSettingsSent = (m) => { try { localStorage.setItem(KEY_SETTINGS_SENT, JSON.stringify(m)); } catch { /* ignore */ } };

// SaaS: one server call (public.sync_status, see supabase/sync-status.sql) returns
// every table's row count and how many rows changed since the pull cursor. Then
// only changed tables are downloaded, and a table's ids are fetched for deletion
// checks only when its row count differs from this device's. A missing or failing
// function just falls back to the old per-table checks.
async function fetchSyncStatus(since) {
  try {
    const { data, error } = await supabase.rpc('sync_status', { since });
    if (error || !data || typeof data !=='object') return null;
    return data; // { table: [total, changedSince] }
  } catch { return null; }
}

// Rows this device would expect the server to hold for a table (the bootstrap
// admin is device-local and never uploaded).
async function syncableCount(tableName) {
  if (tableName ==='users') return (await db.users.toArray()).filter((r) => !isBootstrapAdmin(r)).length;
  return db[tableName].count();
}

// Heartbeat: every minute while the app is on screen; every 5 minutes while it
// sits in the background (a phone in a pocket, a minimised window).
export const shouldHeartbeatSync = ({ hidden, msSinceLast }) => !hidden || msSinceLast >= 5 * 60_000;
let _lastSyncStart = 0;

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
// `ownerId` = the signed-in tenant in SaaS builds (rows are scoped to it and
// conflict on (owner_id, id)); null in legacy single-owner builds, which keep the
// old row shape { id, data, _at } conflicting on id (the legacy schema has no
// owner_id column).
async function pushIncremental(forceFull = false, ownerId = null) {
  const errors = [];
  const pushStart = nowISO();
  const tenant = Boolean(ownerId);
  const toRow = (r) => (tenant ? buildPushRow(r, ownerId, pushStart) : { id: r.id, data: r, _at: pushStart });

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
      const batch = recordsToPush.slice(i, i + 500).map(toRow);
      const { error } = await supabase
        .from(tableName)
        .upsert(batch, { onConflict: tenant ?'owner_id,id' :'id' });
      if (error) {
        const msg =`upsert ${tableName}: ${error.message}`;
        console.warn('[sync]', msg);
        errors.push(msg);
      }
    }
  }

  // 4. Sync Settings — only the ones that changed since last sent/received
  const allSettings = await db.settings.toArray();
  const sent = readSettingsSent();
  const settings = forceFull ? allSettings : allSettings.filter((r) => sent[r.key] !== fingerprint(r));
  if (settings.length) {
    const { error } = await supabase
      .from('settings')
      .upsert(
        settings.map((r) => (tenant
          ? { owner_id: ownerId, key: r.key, data: r, _at: pushStart }
          : { key: r.key, data: r, _at: pushStart })),
        { onConflict: tenant ?'owner_id,key' :'key' },
      );
    if (error) {
      const msg =`upsert settings: ${error.message}`;
      console.warn('[sync]', msg);
      errors.push(msg);
    } else {
      for (const r of settings) sent[r.key] = fingerprint(r);
      writeSettingsSent(sent);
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

  // SaaS incremental pulls ask the server once what changed (null = unknown).
  const status = isSaasMode() && useIncremental ? await fetchSyncStatus(cutoff) : null;

  // Periodic full deletion reconcile: every 15 minutes, or every 6 hours when the
  // status call is available (it already flags any table whose count differs).
  const reconcileEveryMs = status ? 6 * 60 * 60 * 1000 : 15 * 60 * 1000;
  const shouldReconcile = canDelete && (forceFull || (Date.now() - lastReconcile > reconcileEveryMs));

  // Rows edited on this device since shortly before this sync began may not be on
  // the server yet (they were made while the sync ran) — never reconcile them away.
  const protectSince = new Date(new Date(pullStart).getTime() - SKEW_WINDOW_MS).toISOString();

  // Per-table time of the last count-triggered id check (see below).
  let tableReconcileAt = {};
  try { tableReconcileAt = JSON.parse(localStorage.getItem(KEY_TABLE_RECONCILE)) || {}; } catch { /* ignore */ }
  let tableReconcileDirty = false;

  for (const tableName of SYNC_TABLES) {
    let serverRecords = [];
    let offset = 0;
    let pageErr = false;
    const st = status && Array.isArray(status[tableName]) ? status[tableName] : null;

    // 1. Fetch updated rows (skipped when the server says nothing changed)
    while (!st || st[1] > 0) {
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
    let reconcileTable = shouldReconcile;
    if (!reconcileTable && canDelete && st && (await syncableCount(tableName)) !== Number(st[0])) {
      // Count differs → check this table's ids — but at most every 15 minutes per
      // table, so a mismatch that never resolves costs no more than the old
      // 15-minute reconcile did.
      const last = Number(tableReconcileAt[tableName]) || 0;
      if (Date.now() - last >= 15 * 60 * 1000) {
        reconcileTable = true;
        tableReconcileAt[tableName] = Date.now();
        tableReconcileDirty = true;
      }
    }
    if (reconcileTable) {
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
        if (toDelete.length) {
          const rows = await db[tableName].bulkGet(toDelete);
          toDelete = toDelete.filter((_, i) => {
            const r = rows[i];
            // Never reconcile-delete the device-local bootstrap admin: it is
            // intentionally never pushed, so it is always "missing" on the server.
            if (tableName === 'users' && isBootstrapAdmin(r)) return false;
            // ...nor a row edited here while this sync was running (not uploaded yet).
            if (editTime(r) >= protectSince) return false;
            return true;
          });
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

  if (tableReconcileDirty) {
    try { localStorage.setItem(KEY_TABLE_RECONCILE, JSON.stringify(tableReconcileAt)); } catch { /* ignore */ }
  }

  // Settings pull — only the ones changed since the cursor (all of them on a full
  // pull). What arrives is recorded as "sent" so it is not uploaded straight back.
  const stSettings = status && Array.isArray(status.settings) ? status.settings : null;
  if (!stSettings || stSettings[1] > 0) {
    let settQuery = supabase.from('settings').select('data');
    if (useIncremental && cutoff) settQuery = settQuery.gte('_at', cutoff);
    const { data: settRows, error: settErr } = await settQuery;
    if (settErr) {
      const msg =`pull settings: ${settErr.message}`;
      console.warn('[sync]', msg);
      errors.push(msg);
    } else if (settRows?.length) {
      const incoming = settRows.map((r) => r.data).filter((r) => r && r.key != null);
      await db.settings.bulkPut(incoming);
      const sent = readSettingsSent();
      for (const r of incoming) sent[r.key] = fingerprint(r);
      writeSettingsSent(sent);
    }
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
// localStorage), including queued deletes that belonged to the old data — those
// must never be replayed against the next account. Used when adopting an
// account's data or signing out.
async function wipeLocalTenantData() {
  setApplyingRemote(true);
  try {
    for (const t of SYNC_TABLES) { await db[t].clear(); }
    await db.settings.clear();
    await db.syncQueue.clear();
  } finally {
    setApplyingRemote(false);
  }
}

function clearSyncCursors() {
  try {
    localStorage.removeItem(KEY_LAST_PUSH);
    localStorage.removeItem(KEY_LAST_PULL);
    localStorage.removeItem(KEY_LAST_RECONCILE);
    localStorage.removeItem(KEY_SETTINGS_SENT);
    localStorage.removeItem(KEY_TABLE_RECONCILE);
  } catch { /* ignore */ }
}

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

// Real shop data on this device (not just the seeded defaults)?
export async function localDataCounts() {
  const [items, invoices, customers] = await Promise.all([db.items.count(), db.invoices.count(), db.customers.count()]);
  return { items, invoices, customers };
}
export async function localHasBusinessData() {
  const c = await localDataCounts();
  return c.items > 0 || c.invoices > 0 || c.customers > 0;
}

// Replace the device's data with an account: wipe, reset cursors, record the
// account and the bind time. The following sync pull-firsts to download it.
async function adoptTenant(tenantId) {
  await wipeLocalTenantData();
  clearSyncCursors();
  lsSet(KEY_BOUND_TENANT, tenantId);
  lsSet(KEY_BIND_AT, nowISO());
}

// A new account's name lives in its metadata (set at sign-up). Apply it only when
// the adopted account has no shop name yet — never overwrite a real one.
async function applyShopNameFromAccount() {
  const current = await getSetting('bizName','');
  if (current) return;
  const meta = await currentTenantMeta();
  if (meta && meta.shop_name) await setSetting('bizName', String(meta.shop_name));
}

// Pull-first exactly when the device is bound to the signed-in account but has
// not completed a push yet (just adopted / fresh): adopt the cloud before any
// push. Not when bound to a different account, nor when signed out.
export const shouldPullFirst = ({ boundTenant, sessionTenant, hasPushed }) =>
  Boolean(sessionTenant) && boundTenant === sessionTenant && !hasPushed;

/**
 * Bind this device to a cloud account (after its session exists).
 * - Already bound to it → just a normal sync (never a blind full re-push).
 * - Bound to nothing/another account → replace the local data with the
 *   account's cloud copy. If the device holds real shop data, this is refused
 *   unless the user confirmed (allowWipeWithData), and then a backup file of that
 *   data is downloaded FIRST; if the backup cannot be made, nothing is wiped.
 * Returns { ok, reason? }: ok = the sync finished cleanly.
 */
export async function bindToTenant(tenantId, { allowWipeWithData = false } = {}) {
  // Wait for any sync already in flight (heartbeat, focus, online) so the adopt
  // below runs on its own, not alongside it.
  while (_inflight) { try { await _inflight; } catch { /* ignore */ } }

  if (lsGet(KEY_BOUND_TENANT) === tenantId) {
    await syncAll();
  } else {
    if (await localHasBusinessData()) {
      if (!allowWipeWithData) return { ok: false, reason:'hasData' };
      try {
        const { exportBackup } = await import('./backup');
        await exportBackup(null);
      } catch (e) {
        return { ok: false, reason:'backupFailed', error: (e && e.message) || String(e) };
      }
    }
    await adoptTenant(tenantId);
    await syncAll({ forceFull: true });
  }
  return { ok: getSyncStatus().state ==='ok' };
}

// Sign-out side of binding: drop the account's local data and the binding so the
// next account starts clean. (The Supabase session itself is cleared by
// signOutCloud in supabase.js.)
export async function unbindTenant() {
  await wipeLocalTenantData();
  clearSyncCursors();
  clearAccountInfo();
  try {
    localStorage.removeItem(KEY_BOUND_TENANT);
    localStorage.removeItem(KEY_BIND_AT);
  } catch { /* ignore */ }
}

let _syncing = false;
let _inflight = null; // the running sync, so callers can wait for it
const SYNC_TIMEOUT_MS = 25_000;
const SYNC_TIMEOUT_FULL_MS = 120_000; // a first full adopt of a big shop is slow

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
export function syncAll(options = {}) {
  const forceFull = Boolean(options && options.forceFull);
  // One sync at a time; a caller arriving mid-sync gets the running one to await.
  if (_syncing) return _inflight || Promise.resolve();
  // No cloud configured in this build (e.g. a trial/demo build) → stay local.
  if (!supabase) {
    setState({ state: 'idle', at: _status.at, error: null });
    return Promise.resolve();
  }
  if (!navigator.onLine) {
    setState({ state:'offline', at: _status.at, error: null });
    return Promise.resolve();
  }
  _syncing = true;
  _lastSyncStart = Date.now();
  _inflight = runSync(forceFull).finally(() => { _syncing = false; _inflight = null; });
  return _inflight;
}

const TIMEOUT_MSG ='انتهت مهلة المزامنة — تأكد من الاتصال بالإنترنت وتوافر خادم Supabase';

// Legacy single-owner builds (owner desktop, current web link): exactly the
// pre-multi-tenant behaviour against the legacy schema — no owner_id, no account
// binding, no wipes.
function runLegacySync(forceFull) {
  return withTimeout((async () => {
    // A brand-new device (never pushed, no shop data) pulls first instead of
    // scattering its seed rows into the cloud.
    if (!lsGet(KEY_LAST_PUSH) && !(await localHasBusinessData())) {
      const pullStart = nowISO();
      const pullErrors = await pullIncremental(false, true);
      if (pullErrors.length === 0) lsSet(KEY_LAST_PUSH, pullStart);
      return pullErrors;
    }
    const pushErrors = await pushIncremental(forceFull, null);
    const pullErrors = await pullIncremental(pushErrors.length === 0, forceFull);
    return [...pushErrors, ...pullErrors];
  })(), SYNC_TIMEOUT_MS, TIMEOUT_MSG);
}

// Multi-tenant SaaS builds. Returns the error list, or null when it already set
// the status itself (nothing to sync / refused).
async function runTenantSync(forceFull) {
  const sessionTenant = await currentTenantId();
  let bound = lsGet(KEY_BOUND_TENANT);

  if (!sessionTenant) {
    setState(bound
      ? { state:'error', at: _status.at, error:'انتهت جلسة حساب المحل على الجهاز ده — ادخل تاني من الإعدادات عشان المزامنة ترجع. (البرنامج شغّال عادي وبياناتك محفوظة على الجهاز.)' }
      : { state:'idle', at: _status.at, error: null });
    return null;
  }

  if (bound !== sessionTenant) {
    if (!bound && !(await localHasBusinessData())) {
      // Fresh device whose session arrived some other way (e.g. the email
      // confirmation link): nothing local to lose, so adopt the account.
      await adoptTenant(sessionTenant);
      bound = sessionTenant;
    } else {
      // Never wipe or upload shop data on our own here: the data belongs to
      // another account, or the user has not confirmed replacing it.
      setState({ state:'error', at: _status.at, error: bound
        ?'الجهاز ده مربوط ببيانات حساب محل تاني — سجّل الخروج من الإعدادات الأول قبل الدخول بحساب مختلف.'
        :'الجهاز ده عليه بيانات محل — كمّل ربطه بالحساب من شاشة الحساب عشان مانمسحش حاجة من غير موافقتك.' });
      return null;
    }
  }

  const restorePending = Boolean(lsGet(KEY_RESTORE_PENDING));
  const fullRun = forceFull || restorePending;
  return withTimeout((async () => {
    const hasPushed = Boolean(lsGet(KEY_LAST_PUSH));
    if (shouldPullFirst({ boundTenant: bound, sessionTenant, hasPushed })) {
      // Freshly bound: adopt the cloud before any push.
      const pullStart = nowISO();
      const pullErrors = await pullIncremental(false, true);
      if (pullErrors.length === 0) {
        // Push cursor = bind time, so edits made since the bind still upload.
        lsSet(KEY_LAST_PUSH, lsGet(KEY_BIND_AT) || pullStart);
        // Only now, with the account's data complete, fill in missing defaults.
        await ensureSeed();
        await applyShopNameFromAccount();
      } else {
        // Incomplete adopt: just keep the device usable (an admin login); seeding
        // fixed-id defaults now would overwrite the account's real rows later.
        await ensureLocalAdmin();
      }
      return pullErrors;
    }
    const pushErrors = await pushIncremental(fullRun, sessionTenant);
    if (restorePending && pushErrors.length === 0) {
      try { localStorage.removeItem(KEY_RESTORE_PENDING); } catch { /* ignore */ }
    }
    // Deletions are reconciled only after a clean push. For a restore that means
    // only once every restored row is confirmed on the server (the flag above is
    // cleared by that same clean push), so they can never be "reconciled away".
    const pullErrors = await pullIncremental(pushErrors.length === 0, forceFull);
    return [...pushErrors, ...pullErrors];
  })(), fullRun ? SYNC_TIMEOUT_FULL_MS : SYNC_TIMEOUT_MS, TIMEOUT_MSG);
}

async function runSync(forceFull) {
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
      return;
    }

    const allErrors = isSaasMode() ? await runTenantSync(forceFull) : await runLegacySync(forceFull);
    if (allErrors === null) return; // tenant path already reported its status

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
// v3: settings became incremental — one full re-pull so every device has them all.
const SYNC_FIX_VERSION = '3';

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
    setInterval(() => {
      const hidden = typeof document !=='undefined' && document.visibilityState ==='hidden';
      if (shouldHeartbeatSync({ hidden, msSinceLast: Date.now() - _lastSyncStart })) syncAll();
    }, 60_000);
  }

  registerBackgroundSync();
}
