// An isolated, in-memory PostgreSQL check. No URL, access keys, network or shop data.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const packageUrl = process.env.ERP_PGLITE_MODULE || '@electric-sql/pglite';
const { PGlite } = await import(packageUrl);
const pg = await PGlite.create();
const repoFile = name => readFile(new URL('../supabase/' + name, import.meta.url), 'utf8');
const owner = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const epoch = '00000000-0000-0000-0000-000000000003';
const base = { id: 7, stocks: { 1: 10, 2: 1 }, updatedAt: '2026-12-12T10:00:00.000Z' };
const save = (who, row) => pg.query(
  'insert into public.items (owner_id,id,data) values ($1,$2,$3) on conflict (owner_id,id) do update set data=excluded.data',
  [who, row.id, row],
);
const get = async () => (await pg.query('select data from public.items where id=7')).rows[0].data;
const take = (actor, seq, diff, snapshot, time) => ({
  ...base, _syncEpoch: epoch,
  stocks: { 1: snapshot, 2: 1 }, updatedAt: time,
  stockSyncV1: { epoch, opening: base.stocks, origins: { [actor]: { seq, byBranch: diff } } },
});
try {
  await pg.exec(`create role anon; create role authenticated;
    create schema auth; grant usage on schema auth to authenticated;
    create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('test.uid', true), '')::uuid $$;`);
  await pg.exec(await repoFile('schema.saas.sql'));
  await pg.exec(await repoFile('stock-sync-v1.STAGING.sql'));
  await pg.exec(`grant select,insert,update,delete on all tables in schema public to authenticated;
    revoke all on public.stock_sync_v1_tenants, public.sync_deletion_v1 from authenticated;
    insert into public.stock_sync_v1_tenants (owner_id,epoch) values ('${owner}', '${epoch}');`);
  await pg.exec(`set role authenticated; set test.uid = '${owner}';`);
  assert.equal((await pg.query('select stock_sync_epoch_v1() as epoch')).rows[0].epoch, epoch);
  await assert.rejects(save(other, base), /row-level security/);
  // Simulate the preexisting item as it would have looked before migration.
  await pg.exec(`reset role; alter table public.items disable trigger stock_v1_guard;
    insert into public.items(owner_id,id,data) values ('${owner}', 7, '${JSON.stringify(base)}');
    alter table public.items enable trigger stock_v1_guard;
    set role authenticated;`);
  const first = take('A', 1, { 1: -2 }, 8, '2026-12-12T10:04:00.000Z');
  const second = take('B', 1, { 1: -3 }, 7, '2026-12-12T10:03:00.000Z');
  await save(owner, first);
  await save(owner, second);
  assert.deepEqual((await get()).stocks, { 1: 5, 2: 1 });
  await save(owner, second);
  await save(owner, first);
  assert.deepEqual((await get()).stocks, { 1: 5, 2: 1 });
  await save(owner, take('A', 2, { 1: -1, 2: 2 }, 9, '2026-12-12T10:09:00.000Z'));
  await save(owner, first);
  assert.deepEqual((await get()).stocks, { 1: 6, 2: 3 });
  await assert.rejects(save(owner, base), /update all devices first/);
  await assert.rejects(pg.exec('delete from public.items where id=7'), /delete requires reconciliation/);
  await assert.rejects(pg.exec('insert into public.invoices(id,data) values (7,\'{}\')'), /update all devices first/);
  assert.deepEqual((await get()).stocks, { 1: 6, 2: 3 });
  const storeInvoice = data => pg.query(
    'insert into public.invoices(owner_id,id,data) values ($1,$2,$3) on conflict(owner_id,id) do update set data=excluded.data',
    [owner, 60, { id:60,_syncEpoch:epoch,...data }],
  );
  const sale = { status:'active', updatedAt:'2026-12-12T10:04:00Z' };
  await storeInvoice(sale);
  const cancellation = { status:'cancelled', updatedAt:'2026-12-12T10:05:00Z',
    lifecycleV1:{ id:'first-cancel',kind:'cancel',predecessor:null,fromStatus:'active' } };
  await storeInvoice(cancellation);
  await storeInvoice(cancellation);
  await assert.rejects(storeInvoice({ ...sale, updatedAt:'2026-12-12T10:20:00Z' }), /conflicting saved revision/);
  await assert.rejects(storeInvoice({ ...cancellation, lifecycleV1:{...cancellation.lifecycleV1,id:'second-distinct-cancel'} }), /conflicting saved revision/);
  assert.equal((await pg.query("select data->>'status' status from public.invoices where id=60")).rows[0].status,'cancelled');
  const restore = { status:'active', updatedAt:'2026-12-12T10:06:00Z',
    lifecycleV1:{id:'valid-restore',kind:'restore',predecessor:'first-cancel',fromStatus:'cancelled'} };
  await storeInvoice(restore);
  await storeInvoice(restore);
  await assert.rejects(storeInvoice(cancellation), /conflicting saved revision/);
  assert.equal((await pg.query("select data->>'status' status from public.invoices where id=60")).rows[0].status,'active');
  const saveCoupon = (who,id,code,updatedAt) => pg.query(
    'insert into public.coupons(owner_id,id,data) values ($1,$2,$3) on conflict(owner_id,id) do update set data=excluded.data',
    [who,id,{id,code,updatedAt,_syncEpoch:epoch}],
  );
  const archive = (id,rev) => pg.query("select public.sync_v1_archive('coupons',$1,$2,$3) as result",[id,rev,epoch]);
  const t1 = '2026-12-12T10:10:00Z', t2 = '2026-12-12T10:11:00Z';
  await saveCoupon(owner,50,'OLD',t1);
  await assert.rejects(pg.exec('delete from public.coupons where id=50'), /delete requires reconciliation/);
  assert.equal((await archive(50,t1)).rows[0].result,'archived');
  assert.equal((await archive(50,t1)).rows[0].result,'already_archived');
  await saveCoupon(owner,50,'STALE-DEVICE',t2);
  assert.equal((await pg.query('select count(*)::int n from public.coupons where id=50')).rows[0].n,0);
  const markers = (await pg.query('select * from public.sync_v1_tombstone_page(0)')).rows;
  assert.equal(markers.length,1);
  assert.equal(Number(markers[0].row_id),50);
  assert.equal(markers[0].table_name,'coupons');
  assert.equal('archived_data' in markers[0],false);
  await assert.rejects(pg.query('select archived_data from public.sync_deletion_v1'), /permission denied/);
  await saveCoupon(owner,51,'SERVER-EDIT',t2);
  assert.equal((await archive(51,t1)).rows[0].result,'conflict');
  assert.equal((await pg.query("select data->>'code' code from public.coupons where id=51")).rows[0].code,'SERVER-EDIT');
  await assert.rejects(pg.query("select public.sync_v1_archive('invoices',7,'',$1)",[epoch]), /requires separate reconciliation/);
  await pg.exec(`set test.uid = '${other}';`);
  assert.equal((await pg.query('select * from public.sync_v1_tombstone_page(0)')).rows.length,0);
  await saveCoupon(other,50,'INDEPENDENT',t1);
  assert.equal((await pg.query("select data->>'code' code from public.coupons where id=50")).rows[0].code,'INDEPENDENT');
  assert.equal((await pg.query('select stock_sync_epoch_v1() as epoch')).rows[0].epoch, null);
  assert.equal((await pg.query('select count(*)::int n from public.items')).rows[0].n, 0);
  await save(other, base);
  assert.deepEqual((await get()).stocks, { 1: 10, 2: 1 });
  console.log('PASS: stock convergence, retries, out-of-order, branch isolation, old client block, invoice lifecycle, permanent archive markers, conflicts, tenant isolation');
} finally {
  await pg.close();
}
