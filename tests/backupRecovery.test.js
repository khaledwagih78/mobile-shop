import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { db } from '../src/db';
import { buildBackup, verifyBackup, exportBackup, testRestore, importBackup } from '../src/backup';
import { readRecoveryHistory, recordRecoveryEvent } from '../src/backupHistory';
import { rollingBackupNamesToPrune, uploadCloudBackup } from '../src/cloudBackup';

const cloud = vi.hoisted(() => ({ fail: false, uploads: [], removals: [], files: [] }));
vi.mock('../src/supabase', () => ({
  IS_SAAS:true, cloudConfigured: true, cloudAuthConfigured: true, ensureCloudAuth: async () => true,
  supabase: { storage: { from: () => ({
    upload: async (name) => { cloud.uploads.push(name); return { error:cloud.fail ? {message:'network timeout'} : null }; },
    list: async () => ({ data:cloud.files, error: null }),
    remove: async (names) => { cloud.removals.push(names); return { error: null }; },
  }) } },
}));
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  localStorage.setItem('kerp_bound_tenant','shop-a');
  for (const t of db.tables) await t.clear();
  cloud.fail = false; cloud.uploads.length = 0; cloud.removals.length = 0; cloud.files.length = 0;
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('captures one coherent snapshot, reports outbox omissions and prevents an incomplete checkpoint', async () => {
  await db.items.put({ id: 1, name:'test item', stocks:{1:3} });
  await db.invoices.put({ id: 2, total:50, type:'sale' });
  await db.syncQueue.add({ synced:0, table:'invoices', op:'create', payload:{id:2} });
  await db.syncQueue.add({ synced:2, table:'items', op:'update', payload:{id:1} });
  const regular = await buildBackup(null);
  expect(regular.snapshot).toMatchObject({ pending:1, conflicts:1 });
  const raw = JSON.parse(await regular.blob.text());
  expect(raw.tables).not.toHaveProperty('syncQueue');
  expect(raw.snapshot.counts).toMatchObject({ items:1, invoices:1 });
  const checked = await verifyBackup(regular.blob, null);
  expect(checked).toMatchObject({ pending:1, conflicts:1, checkpoint:false, counts:{items:1,invoices:1} });
  expect(readRecoveryHistory().latest['verify:verified']).toMatchObject({pending:1,conflicts:1});
  await expect(buildBackup('offline-test', { checkpoint:true })).rejects.toThrow('معلّقة');
  await expect(importBackup(regular.blob, null)).rejects.toThrow('معلّقة');
  expect(await db.invoices.count()).toBe(1);
  expect(await db.syncQueue.count()).toBe(2);
});

it('detects a malformed backup before replacing any live rows', async () => {
  await db.items.put({id:9,name:'must survive'});
  const raw = JSON.parse(await (await buildBackup(null)).blob.text());
  raw.tables.items.push({ ...raw.tables.items[0] });
  const file = new Blob([JSON.stringify(raw)]);
  await expect(verifyBackup(file,null)).rejects.toThrow('مكرر');
  await expect(importBackup(file,null)).rejects.toThrow('مكرر');
  expect(await db.items.get(9)).toHaveProperty('name','must survive');
});

it('distinguishes browser download initiation, verified encrypted checkpoint and synthetic restore rehearsal', async () => {
  await db.items.put({id:9,name:'never touched',stocks:{1:6}});
  await db.invoices.put({id:8,total:44});
  const dl = await exportBackup(null);
  expect(dl.filename).toMatch(/^khaled-backup-/);
  expect(readRecoveryHistory().latest['download:initiated']).toBeTruthy();
  expect(readRecoveryHistory().latest['checkpoint:verified']).toBeUndefined();
  const checkpoint = await buildBackup('fictional-test-key', { checkpoint:true });
  expect(checkpoint.filename).toMatch(/^khaled-pre-upgrade-.*\.kerp$/);
  await expect(verifyBackup(checkpoint.blob,'bad-password')).rejects.toThrow('كلمة السر');
  const verified = await verifyBackup(checkpoint.blob,'fictional-test-key');
  expect(verified).toMatchObject({checkpoint:true,isEncrypted:true,pending:0,conflicts:0});
  expect(readRecoveryHistory().latest['checkpoint:verified']).toBeTruthy();
  expect(readRecoveryHistory().latest['drill:passed']).toBeUndefined();
  await testRestore();
  expect(readRecoveryHistory().latest['drill:passed']).toBeTruthy();
  expect(await db.items.get(9)).toHaveProperty('name','never touched');
  expect(await db.invoices.get(8)).toHaveProperty('total',44);
  expect(localStorage.getItem('kerp_restore_full_push')).toBeNull();
  expect(JSON.stringify(readRecoveryHistory())).not.toContain('fictional-test-key');
});

it('preserves a protected checkpoint outside ordinary rolling retention', () => {
  const regular = Array.from({length:12},(_,i)=>({name:`khaled-backup-2026-12-24T00-00-${String(i).padStart(2,'0')}-000Z.kerp`}));
  const olderProtected = {name:'khaled-pre-upgrade-2026-12-23T00-00-00-000Z.kerp'};
  const unknown = {name:'manual-older.kerp'};
  expect(rollingBackupNamesToPrune([...regular,olderProtected,unknown])).toEqual([regular[1].name,regular[0].name]);
});

it('records provider upload success/failure separately, without raw reasons or credentials', async () => {
  await uploadCloudBackup('fictional-test-key');
  expect(readRecoveryHistory().latest['upload:uploaded']).toBeTruthy();
  expect(readRecoveryHistory().latest['download:initiated']).toBeUndefined();
  cloud.fail = true;
  await expect(uploadCloudBackup('fictional-test-key')).rejects.toThrow('network timeout');
  expect(readRecoveryHistory().latest['upload:failed'].reason).toBe('timeout');
  expect(JSON.stringify(readRecoveryHistory())).not.toContain('network timeout');
});

it('retains independent last outcomes and isolates account history across switch', () => {
  recordRecoveryEvent('sync','ok');
  recordRecoveryEvent('drill','passed');
  for (let i=0; i<250; i++) recordRecoveryEvent('sync','error',{reason:'network'});
  expect(readRecoveryHistory().events.length).toBe(240);
  expect(readRecoveryHistory().latest['drill:passed']).toBeTruthy();
  localStorage.setItem('kerp_bound_tenant','shop-b');
  expect(readRecoveryHistory().events.length).toBe(0);
  recordRecoveryEvent('download','initiated');
  expect(readRecoveryHistory('shop-a').latest['download:initiated']).toBeUndefined();
});
