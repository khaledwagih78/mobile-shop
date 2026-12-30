import { describe, it, expect, vi, beforeEach, afterEach } from'vitest';

// A small in-memory fake of the Supabase client, so the real sync engine runs
// end-to-end (push, pull, bind/adopt) without a network.
const h = vi.hoisted(() => {
  const SYNC_TABLES_FOR_FAKE = ['items','customers','suppliers','invoices','payments','stockMoves','expenses','recurringExpenses','employees','empRecords','users','branches','lines','transactions','profiles','auditLog','deliveries','requests','productions','accounts','journalEntries','installmentPlans','leads','priceLists','coupons','assets','payslips','projects','workOrders','repVisits','cashCloses'];
  const state = {
    saas: true,
    session: null,   // { user: { id, user_metadata } }
    cloud: {},       // table -> [{ id|key, data, _at }]
    failSelect: false,
    upserts: [],     // { table, rows, onConflict }
    selects: [],     // { table, cols }
    rpcCalls: [],    // { fn, args }
    noRpc: false,    // simulate a project without the sync_status function
    failDelete: false,
    deleteCalls: [],
    beforeUpsert: null,
    stockEpoch: null,
    tombstones: [],
    loseArchiveAck: false,
    failTombstones: false,
  };
  const rowsOf = (t) => state.cloud[t] || (state.cloud[t] = []);
  function query(table) {
    const q = {
      _gte: null, _range: null,
      select(cols) { state.selects.push({ table, cols }); return q; },
      gte(_col, v) { q._gte = v; return q; },
      order() { return q; },
      range(a, b) { q._range = [a, b]; return q; },
      then(res, rej) {
        if (state.failSelect) return Promise.resolve({ data: null, error: { message:'network down' } }).then(res, rej);
        let rows = rowsOf(table);
        if (q._gte) rows = rows.filter((r) => r._at >= q._gte);
        if (q._range) rows = rows.slice(q._range[0], q._range[1] + 1);
        return Promise.resolve({ data: rows.map((r) => ({ id: r.id, data: r.data, _at: r._at })), error: null }).then(res, rej);
      },
    };
    return q;
  }
  const client = {
    from(table) {
      return {
        select(cols) { return query(table).select(cols); },
        async upsert(rows, opts) {
          if (state.beforeUpsert) await state.beforeUpsert(table);
          state.upserts.push({ table, rows, onConflict: opts && opts.onConflict });
          // Persist like the real server does (replace on the conflict key).
          const store = rowsOf(table);
          for (const r of rows) {
            if (state.tombstones.some(t => t.owner_id === r.owner_id && t.table_name === table && t.row_id === r.id)) continue;
            const same = (x) => (r.key != null ? x.key === r.key : x.id === r.id) && (x.owner_id || null) === (r.owner_id || null);
            const i = store.findIndex(same);
            if (state.stockEpoch && table === 'items') {
              const old = store[i]?.data;
              const remote = old?.stockSyncV1 || { epoch: state.stockEpoch, opening: old?.stocks || r.data.stockSyncV1?.opening || r.data.stocks || {}, origins: {} };
              const merged = mergeStock(remote, r.data.stockSyncV1);
              r.data = { ...r.data, stocks: merged.stocks, stockSyncV1: merged.state };
            }
            if (i >= 0) store[i] = r; else store.push(r);
          }
          return Promise.resolve({ error: null });
        },
        delete() {
          const filters = {};
          const q = {
            eq(name, value) { filters[name] = value; return q; },
            then(resolve, reject) {
              state.deleteCalls.push({ table, ...filters });
              if (state.failDelete) return Promise.resolve({ error: { message: 'network down' } }).then(resolve, reject);
              state.cloud[table] = rowsOf(table).filter(row => !Object.entries(filters).every(([k, v]) => row[k] === v));
              return Promise.resolve({ error: null }).then(resolve, reject);
            },
          };
          return q;
        },
      };
    },
    // sync_status(since): { table: [total, changedSince] } for every table.
    rpc(fn, args) {
      state.rpcCalls.push({ fn, args });
      if (state.noRpc || state.failSelect) return Promise.resolve({ data: null, error: { message: 'function not found' } });
      if (fn === 'stock_sync_epoch_v1') return Promise.resolve({ data: state.stockEpoch, error: null });
      if (fn === 'sync_v1_tombstone_page') {
        if (state.failTombstones) return Promise.resolve({ error:{ message:'tombstones temporarily unavailable' } });
        const rows = state.tombstones.filter(t => t.owner_id === state.session?.user.id && t.seq > args.p_after).slice(0,250);
        return Promise.resolve({ data:rows,error:null });
      }
      if (fn === 'sync_v1_archive') {
        const owner_id = state.session?.user.id;
        const {p_table:table,p_id:id,p_expected:expected,p_epoch:epoch} = args;
        if (!owner_id || !state.stockEpoch || epoch !== state.stockEpoch || !['coupons','leads','priceLists','recurringExpenses'].includes(table)) {
          return Promise.resolve({ error:{ message:'not permitted' } });
        }
        const match = t => t.owner_id === owner_id && t.id === id;
        if (state.tombstones.some(t => t.owner_id === owner_id && t.table_name === table && t.row_id === id)) {
          return Promise.resolve({ data:'already_archived',error:null });
        }
        const old = rowsOf(table).find(match)?.data;
        if (old && (old.updatedAt || old.createdAt || '') !== expected) return Promise.resolve({ data:'conflict',error:null });
        state.tombstones.push({owner_id, table_name:table, row_id:id, seq:state.tombstones.length+1, deleted_at:new Date().toISOString()});
        state.cloud[table] = rowsOf(table).filter(r => !match(r));
        if (state.loseArchiveAck) { state.loseArchiveAck = false; return Promise.resolve({ error:{ message:'response lost' } }); }
        return Promise.resolve({ data:'archived',error:null });
      }
      const out = {};
      for (const t of [...SYNC_TABLES_FOR_FAKE, 'settings']) {
        const rows = rowsOf(t);
        out[t] = [rows.length, args && args.since ? rows.filter((r) => r._at >= args.since).length : rows.length];
      }
      return Promise.resolve({ data: out, error: null });
    },
    auth: {
      getSession: async () => ({ data: { session: state.session } }),
      signOut: async () => { state.session = null; return { error: null }; },
    },
  };
  return { state, client };
});

vi.mock('../src/supabase', () => ({
  supabase: h.client,
  cloudConfigured: true,
  cloudAuthConfigured: false,
  IS_SAAS: true,
  isSaasMode: () => h.state.saas,
  ensureCloudAuth: async () => !!h.state.session,
  currentTenantId: async () => (h.state.session && h.state.session.user.id) || null,
  currentTenantMeta: async () => (h.state.session && h.state.session.user.user_metadata) || {},
  signOutCloud: async () => { h.state.session = null; },
  signInCloud: async () => ({ ok: true }),
  signUpTenant: async () => ({ ok: true, status:'active' }),
  cloudSignedIn: async () => !!h.state.session,
}));

import { syncAll, bindToTenant, getSyncStatus, shouldHeartbeatSync } from'../src/sync';
import { mergeStock, STOCK_EPOCH_KEY } from '../src/stockSync';
import { accountGate } from'../src/account';
import { importBackup } from '../src/backup';
import { db, getSetting, saveInvoice, saveReturn, stockOf, queueArchive, queueSync, recordOperationReviewed } from'../src/db';
import { REVIEW_KIND, REVIEW_RECEIPT_KIND, combineReviewEvents, reviewReceipts, isEventReviewed } from '../src/operationReview';

const pushedIds = (table) =>
  h.state.upserts.filter((u) => u.table === table).flatMap((u) => u.rows.map((r) => r.id));
const restoreItems = (items) => importBackup(new Blob([JSON.stringify({
  app:'khaled-erp', version:2, exportedAt:'2025-01-01T00:00:00.000Z', tables:{ items },
})], { type:'application/json' }));

beforeEach(async () => {
  localStorage.clear();
  for (const t of db.tables) await t.clear();
  Object.assign(h.state, { saas: true, session: null, cloud: {}, failSelect: false, upserts: [], selects: [], rpcCalls: [], noRpc: false, failDelete: false, deleteCalls: [], beforeUpsert: null, stockEpoch: null, tombstones: [], loseArchiveAck: false, failTombstones: false });
  // jsdom has no object URLs; the safety backup download needs them.
  URL.createObjectURL = () =>'blob:test';
  URL.revokeObjectURL = () => {};
});
afterEach(() => { vi.useRealTimers(); });

describe('legacy single-owner builds keep their old sync path (C1)', () => {
  it('pushes legacy rows (no owner_id, conflict on id) and never wipes local data', async () => {
    h.state.saas = false;
    h.state.session = { user: { id:'owner-uid', user_metadata: {} } };
    await db.items.put({ id: 1, name:'real item' });
    await syncAll();
    expect(await db.items.count()).toBe(1);
    const up = h.state.upserts.find((u) => u.table === 'items');
    expect(up.onConflict).toBe('id');
    expect(up.rows[0]).not.toHaveProperty('owner_id');
  });
});

describe('account gate works offline once the device is bound (C3)', () => {
  it('shows the app for a bound device even without a live session', () => {
    expect(accountGate({ saas: true, bound:'t1', binding: false })).toBe('app');
  });
  it('shows the account screen for an unbound device or while binding', () => {
    expect(accountGate({ saas: true, bound: null, binding: false })).toBe('account');
    expect(accountGate({ saas: true, bound:'t1', binding: true })).toBe('account');
  });
  it('never gates legacy builds', () => {
    expect(accountGate({ saas: false, bound: null, binding: false })).toBe('app');
  });
});

describe('re-binding the same account does not blind-push old rows (C4)', () => {
  it('only pushes what changed since the last push', async () => {
    h.state.session = { user: { id:'t1', user_metadata: {} } };
    const now = new Date().toISOString();
    localStorage.setItem('kerp_bound_tenant', 't1');
    localStorage.setItem('kerp_last_push_at', now);
    localStorage.setItem('kerp_last_pull_at', now);
    await db.items.put({ id: 5, name:'old', updatedAt:'2020-01-01T00:00:00.000Z' });
    await bindToTenant('t1');
    expect(pushedIds('items')).not.toContain(5);
  });
});

describe('edits made after a failed first adopt are still uploaded (C5)', () => {
  it('uses the bind time as the push cursor, not the later pull time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
    h.state.session = { user: { id:'t2', user_metadata: {} } };
    h.state.failSelect = true;
    await bindToTenant('t2');                       // adopt pull fails
    vi.setSystemTime(new Date('2026-12-06T10:00:10Z'));
    await db.invoices.put({ id: 77, total: 100 });  // shop keeps selling
    vi.setSystemTime(new Date('2026-12-06T10:03:20Z'));
    h.state.failSelect = false;
    await syncAll();                                // adopt pull succeeds now
    await syncAll();                                // normal push
    expect(pushedIds('invoices')).toContain(77);
  });
});

describe('local business data is never silently wiped (C2 / I4)', () => {
  it('syncAll refuses to touch data bound to a different account', async () => {
    h.state.session = { user: { id:'t2', user_metadata: {} } };
    localStorage.setItem('kerp_bound_tenant', 't1');
    await db.items.put({ id: 9, name:'account A data' });
    await syncAll();
    expect(await db.items.count()).toBe(1);
    expect(getSyncStatus().state).toBe('error');
  });
  it('bindToTenant refuses an unbound device with data unless confirmed', async () => {
    h.state.session = { user: { id:'t3', user_metadata: {} } };
    await db.customers.put({ id: 3, name:'c' });
    const r = await bindToTenant('t3');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('hasData');
    expect(await db.customers.count()).toBe(1);
  });
  it('with confirmation it takes a safety backup and then adopts', async () => {
    h.state.session = { user: { id:'t3', user_metadata: {} } };
    await db.customers.put({ id: 3, name:'c' });
    const r = await bindToTenant('t3', { allowWipeWithData: true });
    expect(r.ok).toBe(true);
    expect(await db.customers.count()).toBe(0);
    expect(localStorage.getItem('kerp_bound_tenant')).toBe('t3');
  });
});

describe('fresh device signed in via the email-confirm link (I3 / I2)', () => {
  it('adopts the account and applies the shop name from the account', async () => {
    h.state.session = { user: { id:'t4', user_metadata: { shop_name:'محل س' } } };
    await syncAll();
    expect(localStorage.getItem('kerp_bound_tenant')).toBe('t4');
    expect(await getSetting('bizName', null)).toBe('محل س');
  });
  it('never overwrites an existing shop name of the account', async () => {
    h.state.session = { user: { id:'t7', user_metadata: { shop_name:'Typo' } } };
    h.state.cloud.settings = [{ key:'bizName', data: { key:'bizName', value:'Real' }, _at:'2026-01-01T00:00:00Z' }];
    await bindToTenant('t7');
    expect(await getSetting('bizName', null)).toBe('Real');
  });
});

describe('seeding defaults only after a complete adopt (I1)', () => {
  it('a failed adopt leaves an admin login but seeds no default accounts', async () => {
    h.state.session = { user: { id:'t5', user_metadata: {} } };
    h.state.failSelect = true;
    await bindToTenant('t5');
    expect(await db.accounts.count()).toBe(0);
    const users = await db.users.toArray();
    expect(users.some((u) => u.role === 'admin')).toBe(true);
  });
  it('a clean adopt of a new (empty) account seeds the defaults', async () => {
    h.state.session = { user: { id:'t6', user_metadata: {} } };
    await bindToTenant('t6');
    expect(await db.accounts.count()).toBeGreaterThan(0);
  });
});

describe('restoring a backup into an account uploads all of it', () => {
  it('fully pushes restored rows (old edit times) and never reconciles them away', async () => {
    h.state.session = { user: { id:'t9', user_metadata: {} } };
    const now = new Date().toISOString();
    localStorage.setItem('kerp_bound_tenant', 't9');
    localStorage.setItem('kerp_last_push_at', now);
    localStorage.setItem('kerp_last_pull_at', now);
    // The real restore path must set the full-push flag; restored rows keep their original edit times.
    await restoreItems([
      { id: 101, name:'restored 1', updatedAt:'2025-01-01T00:00:00.000Z' },
      { id: 102, name:'restored 2', updatedAt:'2025-01-01T00:00:00.000Z' },
    ]);
    expect(localStorage.getItem('kerp_restore_full_push')).toBe('1');
    await syncAll();
    expect(pushedIds('items')).toEqual(expect.arrayContaining([101, 102]));
    expect(await db.items.count()).toBe(2);
    expect(localStorage.getItem('kerp_restore_full_push')).toBe(null);
  });
  it('keeps the full-push flag and skips deletions while the upload fails', async () => {
    h.state.session = { user: { id:'t9', user_metadata: {} } };
    const now = new Date().toISOString();
    localStorage.setItem('kerp_bound_tenant', 't9');
    localStorage.setItem('kerp_last_push_at', now);
    await restoreItems([{ id: 103, name:'restored', updatedAt:'2025-01-01T00:00:00.000Z' }]);
    const realFrom = h.client.from;
    h.client.from = (t) => ({ ...realFrom(t), upsert: () => Promise.resolve({ error: { message:'upload failed' } }) });
    try { await syncAll(); } finally { h.client.from = realFrom; }
    expect(await db.items.count()).toBe(1);
    expect(localStorage.getItem('kerp_restore_full_push')).toBe('1');
  });
});

describe('the wipe drops queued deletes from the previous data (I5)', () => {
  it('clears pending delete operations', async () => {
    await db.syncQueue.add({ table:'accounts', op:'delete', payload: { id: 1 }, synced: 0, createdAt:'x' });
    h.state.session = { user: { id:'t8', user_metadata: {} } };
    await bindToTenant('t8');
    expect(await db.syncQueue.filter((q) => q.op === 'delete').count()).toBe(0);
  });
});

// ---------- lighter sync (fewer requests / less egress) ----------
describe('light sync: one status call, then only what changed', () => {
  const T0 = new Date('2026-12-07T09:00:00Z').getTime();
  const at = (min) => new Date(T0 + min * 60000);
  const cloudRow = (id, name, min) => ({ owner_id: 's1', id, data: { id, name, updatedAt: at(min).toISOString() }, _at: at(min).toISOString() });

  // A bound device that has adopted its account and done its first push.
  async function steady() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(0));
    h.state.session = { user: { id: 's1', user_metadata: {} } };
    localStorage.setItem('kerp_bound_tenant', 's1');
    await syncAll(); // adopt (pull first) + seed
    vi.setSystemTime(at(1));
    await syncAll(); // first push of the seeded defaults + settings
    vi.setSystemTime(at(3));
    await syncAll(); // re-reads its own just-pushed rows once (60s clock-skew window)
    vi.setSystemTime(at(5));
    await syncAll(); // ...and settles: from here on nothing changes
    Object.assign(h.state, { selects: [], upserts: [], rpcCalls: [] });
  }

  it('with nothing changed it checks capability and status without downloads or uploads', async () => {
    await steady();
    vi.setSystemTime(at(9));
    await syncAll();
    expect(getSyncStatus().state).toBe('ok');
    expect(h.state.rpcCalls.map((c) => c.fn)).toEqual(['stock_sync_epoch_v1', 'sync_status']);
    expect(h.state.selects).toEqual([]);
    expect(h.state.upserts).toEqual([]);
  });

  it('downloads only the table another device changed', async () => {
    await steady();
    h.state.cloud.items.push(cloudRow(500, 'from device B', 8));
    vi.setSystemTime(at(9));
    await syncAll();
    expect((await db.items.get(500)).name).toBe('from device B');
    expect([...new Set(h.state.selects.map((s) => s.table))]).toEqual(['items']);
  });

  it('a row deleted on the server is removed here, checking ids of that table only', async () => {
    await steady();
    h.state.cloud.items.push(cloudRow(600, 'to delete', 8));
    vi.setSystemTime(at(9));
    await syncAll();
    expect(await db.items.get(600)).toBeTruthy();
    vi.setSystemTime(at(14));
    await syncAll(); // settle (re-read / re-send window passes)
    h.state.cloud.items = h.state.cloud.items.filter((r) => r.id !== 600);
    Object.assign(h.state, { selects: [] });
    vi.setSystemTime(at(20));
    await syncAll();
    expect(await db.items.get(600)).toBeUndefined();
    expect([...new Set(h.state.selects.map((s) => s.table))]).toEqual(['items']);
  });

  it('a sale made while a sync is running is never deleted by the count check', async () => {
    await steady();
    vi.setSystemTime(at(9));
    const realRpc = h.client.rpc;
    // The invoice is written after this sync's upload step, before its download step.
    h.client.rpc = async (...a) => { await db.invoices.put({ id: 900, total: 50, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }); return realRpc(...a); };
    try { await syncAll(); } finally { h.client.rpc = realRpc; }
    expect(await db.invoices.get(900)).toBeTruthy();
    vi.setSystemTime(at(10));
    await syncAll(); // next sync uploads it
    expect(pushedIds('invoices')).toContain(900);
    expect(await db.invoices.get(900)).toBeTruthy();
  });

  it('a count that never matches re-checks ids at most every 15 minutes (never worse than before)', async () => {
    await steady();
    // A server row older than the cursor that this device never got: counts differ for good.
    h.state.cloud.items.push(cloudRow(950, 'old row', -100));
    const idChecks = () => h.state.selects.filter((s) => s.table === 'items' && s.cols === 'id').length;
    vi.setSystemTime(at(9));
    await syncAll();
    expect(idChecks()).toBe(1);
    vi.setSystemTime(at(10));
    await syncAll();
    vi.setSystemTime(at(20));
    await syncAll();
    expect(idChecks()).toBe(1);
    vi.setSystemTime(at(25));
    await syncAll();
    expect(idChecks()).toBe(2);
  });

  it('uploads a setting only when it changed, once', async () => {
    await steady();
    await db.settings.put({ key: 'bizPhone', value: '0100' });
    vi.setSystemTime(at(9));
    await syncAll();
    const sent = h.state.upserts.filter((u) => u.table === 'settings').flatMap((u) => u.rows.map((r) => r.key));
    expect(sent).toEqual(['bizPhone']);
    h.state.upserts = [];
    vi.setSystemTime(at(14));
    await syncAll();
    expect(h.state.upserts.filter((u) => u.table === 'settings')).toEqual([]);
  });

  it('a setting changed on another device is applied and not echoed back', async () => {
    await steady();
    h.state.cloud.settings.push({ owner_id: 's1', key: 'taxRate', data: { key: 'taxRate', value: 5 }, _at: at(8).toISOString() });
    vi.setSystemTime(at(9));
    await syncAll();
    expect(await getSetting('taxRate', null)).toBe(5);
    vi.setSystemTime(at(14));
    await syncAll();
    expect(h.state.upserts.filter((u) => u.table === 'settings')).toEqual([]);
  });

  it('falls back to checking every table when the status call is unavailable', async () => {
    await steady();
    h.state.noRpc = true;
    h.state.cloud.customers.push({ owner_id: 's1', id: 700, data: { id: 700, name: 'c' }, _at: at(8).toISOString() });
    vi.setSystemTime(at(9));
    await syncAll();
    expect(await db.customers.get(700)).toBeTruthy();
    expect(getSyncStatus().state).toBe('ok');
  });

  it('legacy builds never call the status function', async () => {
    h.state.saas = false;
    h.state.session = { user: { id: 'owner', user_metadata: {} } };
    await syncAll();
    await syncAll();
    expect(h.state.rpcCalls).toEqual([]);
  });
});

describe('heartbeat slows down while the app is in the background', () => {
  it('syncs every minute when visible, every 5 minutes when hidden', () => {
    expect(shouldHeartbeatSync({ hidden: false, msSinceLast: 60_000 })).toBe(true);
    expect(shouldHeartbeatSync({ hidden: true, msSinceLast: 60_000 })).toBe(false);
    expect(shouldHeartbeatSync({ hidden: true, msSinceLast: 5 * 60_000 })).toBe(true);
  });
});

describe('reconnect and incomplete pushes preserve pending changes', () => {
  async function existingDevice() {
    h.state.session = { user: { id: 'demo-shop', user_metadata: {} } };
    localStorage.setItem('kerp_bound_tenant', 'demo-shop');
    localStorage.setItem('kerp_last_push_at', '2026-01-01T00:00:00.000Z');
  }

  it('keeps an offline delete pending until it reaches the intended shop and retries without deleting another shop', async () => {
    await existingDevice();
    h.state.cloud.expenses = [
      { id: 9021, owner_id: 'demo-shop', data: { id: 9021 } },
      { id: 9021, owner_id: 'another-shop', data: { id: 9021 } },
    ];
    const q = await db.syncQueue.add({ table: 'expenses', op: 'delete', payload: { id: 9021 }, synced: 0 });
    h.state.failDelete = true;
    await syncAll();
    expect(getSyncStatus().state).toBe('error');
    expect((await db.syncQueue.get(q)).synced).toBe(0);
    expect(h.state.selects).toHaveLength(0);
    h.state.failDelete = false;
    await syncAll();
    expect((await db.syncQueue.get(q)).synced).toBe(1);
    expect(h.state.deleteCalls).toHaveLength(2);
    expect(h.state.cloud.expenses).toEqual([{ id: 9021, owner_id: 'another-shop', data: { id: 9021 } }]);
  });

  it('does not mark a new offline deletion completed when it was added during an earlier push', async () => {
    await existingDevice();
    await db.invoices.put({ id: 23, number: 'SYNTHETIC' });
    const first = await db.syncQueue.add({ table: 'invoices', op: 'add', payload: { id: 23 }, synced: 0 });
    let later;
    h.state.beforeUpsert = async table => {
      if (table === 'invoices' && later == null) {
        later = await db.syncQueue.add({ table: 'expenses', op: 'delete', payload: { id: 98 }, synced: 0 });
      }
    };
    await syncAll();
    expect(later).toBeDefined();
    expect((await db.syncQueue.get(first)).synced).toBe(1);
    expect((await db.syncQueue.get(later)).synced).toBe(0);
    await syncAll();
    expect((await db.syncQueue.get(later)).synced).toBe(1);
    expect(h.state.deleteCalls).toContainEqual({ table: 'expenses', id: 98, owner_id: 'demo-shop' });
  });
});

it('keeps both sales and the correct stock when two offline devices sell the same item in one branch', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const at = minute => new Date('2026-12-15T08:' + String(minute).padStart(2, '0') + ':00.000Z');
  vi.setSystemTime(at(0));
  h.state.session = { user: { id: 'two-offline', user_metadata: {} } };
  h.state.stockEpoch = 'test-epoch';
  const base = { id: 70001, name: 'صنف اختبار', stocks: { 1: 10 }, updatedAt: at(0).toISOString(), branchUpdatedAt: { 1: at(0).toISOString() }, costPrice: 50 };
  h.state.cloud.items = [{ id: base.id, owner_id: 'two-offline', data: base, _at: at(0).toISOString() }];
  function cursors() {
    localStorage.setItem('kerp_bound_tenant', 'two-offline');
    localStorage.setItem(STOCK_EPOCH_KEY, JSON.stringify({ tenant: 'two-offline', epoch: h.state.stockEpoch }));
    localStorage.setItem('kerp_last_push_at', at(0).toISOString());
    localStorage.setItem('kerp_last_pull_at', at(0).toISOString());
  }
  const sale = qty => saveInvoice({
    type: 'sale', branchId: 1, lines: [{ itemId: base.id, name: base.name, qty, price: 100, factor: 1, cost: 50 }],
    total: qty * 100, subtotal: qty * 100, tax: 0, discount: 0, paid: qty * 100, remaining: 0,
  });
  // Device A and B each start from the same last synchronized stock. Simulate
  // switching devices by restoring B's independent local state and cursors.
  cursors();
  await db.items.put(base);
  vi.setSystemTime(at(2));
  const a = await sale(2);
  await syncAll();
  expect(stockOf(h.state.cloud.items.find(x => x.id === base.id).data, 1)).toBe(8);

  for (const table of db.tables) await table.clear();
  localStorage.clear();
  localStorage.setItem('kerp_device_block', '4095');
  cursors();
  await db.items.put(base);
  vi.setSystemTime(at(4));
  const b = await sale(3);
  await syncAll();
  expect(a.id).not.toBe(b.id);
  expect(h.state.cloud.invoices.map(x => x.id)).toEqual(expect.arrayContaining([a.id, b.id]));
  const cloud = stockOf(h.state.cloud.items.find(x => x.id === base.id).data, 1);
  expect(cloud, 'both 2 + 3 units must be deducted, not just one device snapshot').toBe(5);
  expect(stockOf(await db.items.get(base.id), 1)).toBe(5);
  await syncAll({ forceFull: true });
  expect(stockOf(h.state.cloud.items.find(x => x.id === base.id).data, 1)).toBe(5);
  expect(stockOf(await db.items.get(base.id), 1)).toBe(5);

  vi.setSystemTime(at(6));
  const returned = await saveReturn({
    type: 'sale_return', branchId: 1, lines: [{ itemId: base.id, name: base.name, qty: 1, price: 100, cost: 50, saleInvoiceId: b.id, saleNumber: b.number }],
    subtotal: 100, total: 100, tax: 0, discount: 0, paid: 100, remaining: 0,
  });
  await syncAll();
  expect(h.state.cloud.invoices.map(x => x.id)).toContain(returned.id);
  expect(stockOf(await db.items.get(base.id), 1)).toBe(6);

  vi.setSystemTime(at(8));
  const newId = await db.items.add({ name: 'صنف جديد', stocks: { 1: 20 }, costPrice: 12 });
  await saveInvoice({ type: 'sale', branchId: 1,
    lines: [{ itemId: newId, name: 'صنف جديد', qty: 4, price: 18, cost: 12 }],
    subtotal: 72, total: 72, tax: 0, discount: 0, paid: 72, remaining: 0,
  });
  await syncAll();
  expect(stockOf(h.state.cloud.items.find(x => x.id === newId).data, 1)).toBe(16);

  // A stock change written after the item batch was captured must survive the
  // pull and be uploaded in the following tick, not erased by the older batch.
  vi.setSystemTime(at(10));
  let wroteDuringPush = false;
  h.state.beforeUpsert = async table => {
    if (table !== 'items' || wroteDuringPush) return;
    wroteDuringPush = true;
    vi.setSystemTime(at(11));
    await sale(1);
  };
  await syncAll({ forceFull: true });
  expect(wroteDuringPush).toBe(true);
  expect(stockOf(await db.items.get(base.id), 1)).toBe(5);
  h.state.beforeUpsert = null;
  await syncAll();
  expect(stockOf(h.state.cloud.items.find(x => x.id === base.id).data, 1)).toBe(5);
});

it('keeps writes local when a staged account has not enrolled the existing device', async () => {
  h.state.session = { user: { id: 'staged', user_metadata: {} } };
  h.state.stockEpoch = 'test-epoch';
  localStorage.setItem('kerp_bound_tenant', 'staged');
  localStorage.setItem('kerp_last_push_at', new Date().toISOString());
  await db.items.add({ name: 'غير مرفوع', stocks: { 1: 4 } });
  await syncAll();
  expect(h.state.upserts).toHaveLength(0);
  expect(getSyncStatus().state).toBe('error');
  expect(await db.items.count()).toBe(1);
});

it('saves a sale with no connection, reopens the database, and uploads it once after reconnecting', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get');
  try {
    online.mockReturnValue(false);
    const tenant = 'cashier-offline';
    h.state.stockEpoch = 'offline-epoch';
    h.state.session = null; // no usable remote session during the outage
    const stamp = new Date(Date.now() - 300_000).toISOString();
    localStorage.setItem('kerp_bound_tenant', tenant);
    localStorage.setItem('kerp_last_push_at', stamp);
    localStorage.setItem('kerp_last_pull_at', stamp);
    localStorage.setItem(STOCK_EPOCH_KEY, JSON.stringify({ tenant, epoch: h.state.stockEpoch }));
    expect(accountGate({ saas: true, bound: tenant, binding: false })).toBe('app');

    const item = { id: 9001, name: 'صنف بيع أوفلاين', stocks: { 1: 10 }, costPrice: 30, updatedAt: stamp };
    h.state.cloud.items = [{ id: item.id, owner_id: tenant, _at: stamp, data: item }];
    await db.items.put(item);
    const { id } = await saveInvoice({
      type: 'sale', branchId: 1,
      lines: [{ itemId: item.id, name: item.name, qty: 2, factor: 1, cost: 30, price: 50 }],
      subtotal: 100, tax: 0, discount: 0, total: 100, paid: 100, remaining: 0,
    });
    await syncAll();
    expect(getSyncStatus().state).toBe('offline');
    expect(h.state.upserts).toHaveLength(0);
    db.close();
    await db.open();
    expect((await db.invoices.get(id)).total).toBe(100);
    expect(stockOf(await db.items.get(item.id), 1)).toBe(8);
    const outbox = () => db.syncQueue.where('synced').equals(0).toArray();
    expect((await outbox()).some(op => op.payload?.id === id)).toBe(true);

    online.mockReturnValue(true);
    h.state.session = { user: { id: tenant, user_metadata: {} } };
    await syncAll();
    expect((await outbox()).some(op => op.payload?.id === id)).toBe(false);
    await syncAll({ forceFull: true });
    expect(h.state.cloud.invoices.map(row => row.id)).toEqual([id]);
    const reviews = h.state.cloud.auditLog.filter(row => row.data.reviewKind === 'operation-review-v1');
    expect(reviews).toHaveLength(1);
    expect(reviews[0].data.entityId).toBe(id);
    expect(stockOf(h.state.cloud.items[0].data, 1)).toBe(8);
  } finally { online.mockRestore(); }
});

describe('staged deletion markers', () => {
  const owner = 'archive-shop';
  const stockEpoch = 'archive-epoch';
  const initial = '2026-12-15T08:00:00.000Z';
  const old = { id:123, code:'OLDCOUPON', updatedAt:initial };
  function enroll() {
    h.state.session = { user:{ id:owner,user_metadata:{} } };
    h.state.stockEpoch = stockEpoch;
    localStorage.setItem('kerp_bound_tenant',owner);
    localStorage.setItem('kerp_last_push_at',initial);
    localStorage.setItem('kerp_last_pull_at',initial);
    localStorage.setItem(STOCK_EPOCH_KEY,JSON.stringify({ tenant:owner,epoch:stockEpoch }));
  }

  async function seed() {
    enroll();
    await db.coupons.put(old);
    h.state.cloud.coupons = [
      { id:old.id,owner_id:owner,data:old,_at:initial },
      { id:old.id,owner_id:'another-shop',data:old,_at:initial },
    ];
  }

  it('keeps a delete pending if the reply is lost, archives once, and quarantines a stale offline update on another device', async () => {
    await seed();
    await queueArchive('coupons',old.id);
    expect(await db.coupons.get(old.id)).toBeUndefined();
    const [localDelete] = await db.syncQueue.toArray();
    expect(localDelete.payload.archivedCopy.code).toBe('OLDCOUPON');
    h.state.loseArchiveAck = true;
    await syncAll();
    expect((await db.syncQueue.get(localDelete.id)).synced).toBe(0);
    expect(h.state.tombstones).toHaveLength(1);
    await syncAll();
    expect((await db.syncQueue.get(localDelete.id)).synced).toBe(1);
    expect(h.state.tombstones).toHaveLength(1);
    expect(h.state.cloud.coupons.map(row=>row.owner_id)).toEqual(['another-shop']);

    // Device B has not seen the marker and edits its cached copy offline.
    for (const table of db.tables) await table.clear();
    localStorage.clear();
    enroll();
    await db.coupons.put(old);
    await db.coupons.update(old.id,{code:'EDITED-OFFLINE'});
    await queueSync('coupons','update',{ id:old.id,code:'EDITED-OFFLINE' });
    await syncAll();
    expect(await db.coupons.get(old.id)).toBeUndefined();
    expect(await db.syncConflicts.get('coupons:'+old.id)).toMatchObject({
      snapshot:{code:'EDITED-OFFLINE'}, needsReview:true,
    });
    const blocked = (await db.syncQueue.toArray()).find(q=>q.op==='update');
    expect(blocked).toMatchObject({ synced:2, conflict:'server_archive', conflictReported:1 });
    expect(getSyncStatus().error).toContain('مراجعة العمليات');
    const notices = () => h.state.cloud.auditLog.filter(row => row.data.operationId === blocked.reviewEvent.id);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].data.conflict).toBe('server_archive');
    await syncAll({ forceFull:true });
    expect(notices()).toHaveLength(1);
    expect(h.state.cloud.coupons.map(row=>row.owner_id)).toEqual(['another-shop']);
  });

  it('leaves a later server edit untouched and retains the pending archive for review', async () => {
    await seed();
    await queueArchive('coupons',old.id);
    h.state.cloud.coupons[0].data = { ...old, code:'SERVER-EDIT', updatedAt:'2026-12-15T08:50:00.000Z' };
    await syncAll();
    expect(getSyncStatus().error).toContain('اتعدّل على جهاز آخر');
    expect(h.state.tombstones).toHaveLength(0);
    expect(h.state.cloud.coupons[0].data.code).toBe('SERVER-EDIT');
    expect((await db.syncQueue.toArray())[0].synced).toBe(0);
  });

  it('does not erase local data or claim a sync when the tombstone page fails', async () => {
    await seed();
    h.state.failTombstones = true;
    await syncAll();
    expect(await db.coupons.get(old.id)).toMatchObject({ code:'OLDCOUPON' });
    expect(h.state.upserts).toHaveLength(0);
    expect(getSyncStatus().state).toBe('error');
  });
});

it('keeps a conflicting change pending and stops before pushing stale stock', async () => {
  h.state.session = { user:{ id:'invoice-conflict',user_metadata:{} } };
  h.state.stockEpoch = 'stage-epoch';
  localStorage.setItem('kerp_bound_tenant','invoice-conflict');
  localStorage.setItem('kerp_last_push_at',new Date(Date.now()-500).toISOString());
  localStorage.setItem(STOCK_EPOCH_KEY,JSON.stringify({ tenant:'invoice-conflict', epoch:h.state.stockEpoch }));
  const itemId = await db.items.add({ name:'صنف', stocks:{1:6}, costPrice:20 });
  const sale = await saveInvoice({ type:'sale', branchId:1,
    lines:[{ itemId,name:'صنف',qty:2,price:40,cost:20 }], subtotal:80,total:80,paid:80,remaining:0,
  });
  h.state.beforeUpsert = async table => {
    if (table === 'invoices') throw new Error('invoice lifecycle: conflicting saved revision');
  };
  await syncAll();
  expect(getSyncStatus().state).toBe('error');
  expect(h.state.upserts.find(u=>u.table==='items')).toBeUndefined();
  expect((await db.invoices.get(sale.id)).total).toBe(80);
  expect((await db.syncQueue.where('synced').equals(0).toArray()).some(q=>q.payload?.id===sale.id)).toBe(true);
});


it('shares review and receipt by stable IDs across tenants bound to the same shop, retry/reopen does not repeat the operation', async () => {
  const tenant='review-shop';
  const stamp=new Date().toISOString();
  h.state.session={ user:{ id:tenant, user_metadata:{} } };
  localStorage.setItem('kerp_bound_tenant',tenant);
  localStorage.setItem('kerp_last_push_at',stamp);
  localStorage.setItem('kerp_last_pull_at',stamp);
  const manager={ id:88,name:'مدير اختبار',role:'admin',pin:'synthetic-12345' };
  await db.users.put(manager);
  const itemId=await db.items.add({ name:'صنف تجربة',stocks:{1:4},costPrice:20,salePrice:50 });
  const { id }=await saveInvoice({type:'sale',branchId:1,userId:manager.id,userName:manager.name,
    lines:[{itemId,qty:1,price:50,cost:20,factor:1}],subtotal:50,total:50,paid:50,remaining:0});
  await syncAll();
  const remoteEvent=()=>h.state.cloud.auditLog.filter(r=>r.data.reviewKind===REVIEW_KIND&&r.data.entityId===id);
  expect(remoteEvent()).toHaveLength(1);
  const eventId=remoteEvent()[0].id;
  const before=await db.invoices.get(id);
  const receipt=await recordOperationReviewed(eventId,manager);
  const duplicate=await recordOperationReviewed(eventId,manager);
  expect(duplicate.id).toBe(receipt.id);
  expect((await db.syncQueue.toArray()).filter(q=>q.payload?.id===receipt.id)).toHaveLength(1);
  db.close(); await db.open();
  expect(await db.auditLog.get(receipt.id)).toMatchObject({reviewKind:REVIEW_RECEIPT_KIND,operationId:eventId,userId:manager.id});
  // Simulate the server accepting a receipt but the client losing its reply.
  const realFrom=h.client.from;
  let loseAck=true;
  h.client.from=table=>{
    const real=realFrom(table);
    if(table!=='auditLog')return real;
    return {...real,upsert:async(rows,opts)=>{
      const result=await real.upsert(rows,opts);
      if(loseAck&&rows.some(r=>r.id===receipt.id)){ loseAck=false; return {error:{message:'ack lost'}}; }
      return result;
    }};
  };
  try{
    await syncAll();
    expect((await db.syncQueue.toArray()).find(q=>q.payload?.id===receipt.id).synced).toBe(0);
    await syncAll();
  }finally{h.client.from=realFrom;}
  expect((await db.syncQueue.toArray()).find(q=>q.payload?.id===receipt.id).synced).toBe(1);
  expect(h.state.cloud.auditLog.filter(r=>r.data.reviewKind===REVIEW_RECEIPT_KIND&&r.data.operationId===eventId)).toHaveLength(1);
  expect(await db.invoices.get(id)).toEqual(before);
  expect(stockOf(await db.items.get(itemId),1)).toBe(3);
  // A second device has no local queue or UI flags. Pull its shop records.
  for(const table of db.tables) await table.clear();
  localStorage.clear();
  localStorage.setItem('kerp_bound_tenant',tenant);
  localStorage.setItem('kerp_bind_at',stamp);
  await syncAll();
  const audit=await db.auditLog.toArray();
  const observed=combineReviewEvents([],audit).find(e=>e.id===eventId);
  expect(observed).toBeDefined();
  expect(isEventReviewed(observed,reviewReceipts(audit))).toBe(true);
  expect(isEventReviewed({...observed,conflict:'server_archive'},reviewReceipts(audit))).toBe(false);
  expect((await recordOperationReviewed(eventId,manager)).id).toBe(receipt.id);
  expect(await db.syncQueue.count()).toBe(0);
  expect(await db.invoices.count()).toBe(1);
  expect(stockOf(await db.items.get(itemId),1)).toBe(3);
});
