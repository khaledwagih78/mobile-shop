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
        upsert(rows, opts) {
          state.upserts.push({ table, rows, onConflict: opts && opts.onConflict });
          // Persist like the real server does (replace on the conflict key).
          const store = rowsOf(table);
          for (const r of rows) {
            const same = (x) => (r.key != null ? x.key === r.key : x.id === r.id) && (x.owner_id || null) === (r.owner_id || null);
            const i = store.findIndex(same);
            if (i >= 0) store[i] = r; else store.push(r);
          }
          return Promise.resolve({ error: null });
        },
        delete() { return { eq: () => Promise.resolve({ error: null }) }; },
      };
    },
    // sync_status(since): { table: [total, changedSince] } for every table.
    rpc(fn, args) {
      state.rpcCalls.push({ fn, args });
      if (state.noRpc || state.failSelect) return Promise.resolve({ data: null, error: { message: 'function not found' } });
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

import { syncAll, bindToTenant, getSyncStatus, markRestoreNeedsFullPush, shouldHeartbeatSync } from'../src/sync';
import { accountGate } from'../src/account';
import { db, getSetting } from'../src/db';

const pushedIds = (table) =>
  h.state.upserts.filter((u) => u.table === table).flatMap((u) => u.rows.map((r) => r.id));

beforeEach(async () => {
  localStorage.clear();
  for (const t of db.tables) await t.clear();
  Object.assign(h.state, { saas: true, session: null, cloud: {}, failSelect: false, upserts: [], selects: [], rpcCalls: [], noRpc: false });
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
    // A restored backup: rows keep their original (old) edit times.
    await db.items.bulkPut([
      { id: 101, name:'restored 1', updatedAt:'2025-01-01T00:00:00.000Z' },
      { id: 102, name:'restored 2', updatedAt:'2025-01-01T00:00:00.000Z' },
    ]);
    markRestoreNeedsFullPush();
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
    await db.items.put({ id: 103, name:'restored', updatedAt:'2025-01-01T00:00:00.000Z' });
    markRestoreNeedsFullPush();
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

  it('with nothing changed it makes ONE status call and downloads/uploads nothing', async () => {
    await steady();
    vi.setSystemTime(at(9));
    await syncAll();
    expect(getSyncStatus().state).toBe('ok');
    expect(h.state.rpcCalls.map((c) => c.fn)).toEqual(['sync_status']);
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
