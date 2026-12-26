import Dexie from 'dexie';
import { db, nowISO, setSetting } from './db';
import { IS_SAAS, cloudConfigured } from './supabase';
import { markRestoreNeedsFullPush } from './restoreState';
import { recordRecoveryEvent, recoveryReason, recoveryScope } from './backupHistory';

// The device-local outbox is NOT included or replayed from a snapshot. A
// snapshot may include the local effect of unsent operations, but not their
// delivery/acknowledgement state or pending deletions. Capture the counts in
// the same read transaction, and refuse an upgrade checkpoint with pending work.
const backupTables = source => source.tables.filter(t => t.name !== 'syncQueue');
const countsOf = rows => rows.reduce((counts, q) => {
  if (q.synced === 2) counts.conflicts++;
  else if (q.synced !== 1) counts.pending++;
  return counts;
}, { pending: 0, conflicts: 0 });
const checkRecoveryScope = scope => { if (recoveryScope() !== scope) throw new Error('تم تغيير الحساب إلى حساب مختلف؛ أعد المحاولة'); };
const detailsOf = snapshot => ({
  snapshotAt: snapshot.exportedAt, pending: snapshot.snapshot?.pending,
  conflicts: snapshot.snapshot?.conflicts,
});
async function deriveKey(password, salt) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password),'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name:'PBKDF2', salt, iterations: 150000, hash:'SHA-256' }, base,
    { name:'AES-GCM', length: 256 }, false, ['encrypt','decrypt']
  );
}

async function snapshotOf(source, { checkpoint = false, linkedSync = false } = {}) {
  const tables = backupTables(source);
  const queue = source.tables.find(t => t.name === 'syncQueue');
  const enlisted = queue ? [...tables, queue] : tables;
  return source.transaction('r', enlisted, async () => {
    const receipt = countsOf(queue ? await queue.toArray() : []);
    if (checkpoint && (receipt.conflicts || (linkedSync && receipt.pending))) throw new Error('هناك عمليات معلّقة أو تعارضات غير مزامنة؛ راجعها قبل نسخة ما قبل التحديث');
    const data = {
      app:'khaled-erp', version: 2, exportedAt: nowISO(), tables: {},
      snapshot: { ...receipt, schemaVersion: source.verno, checkpoint, linkedSync, excluded: ['syncQueue'], counts: {} },
    };
    for (const table of tables) {
      const rows = await table.toArray();
      data.tables[table.name] = rows;
      data.snapshot.counts[table.name] = rows.length;
    }
    return data;
  });
}

async function encodeBackup(data, password) {
  const json = JSON.stringify(data);
  if (password) {
    const enc = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);
    const cipher = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, key, enc.encode(json));
    const out = new Uint8Array(4 + salt.length + iv.length + cipher.byteLength);
    out.set([0x4b, 0x45, 0x52, 0x50], 0);
    out.set(salt, 4);
    out.set(iv, 20);
    out.set(new Uint8Array(cipher), 32);
    return { blob: new Blob([out], { type:'application/octet-stream' }), ext: 'kerp' };
  }
  return { blob: new Blob([json], { type:'application/json' }), ext: 'json' };
}

// Returned separately from downloading so cloud backup can reuse the bytes.
export async function buildBackup(password, { checkpoint = false } = {}) {
  if (checkpoint && !password) throw new Error('كلمة سر مطلوبة لنسخة ما قبل التحديث');
  const data = await snapshotOf(db, { checkpoint, linkedSync: Boolean(cloudConfigured) });
  const { blob, ext } = await encodeBackup(data, password);
  const day = data.exportedAt.slice(0, 10);
  const filename = checkpoint
    ? `khaled-pre-upgrade-${data.exportedAt.replace(/[:.]/g,'-')}.${ext}`
    : `khaled-backup-${day}.${ext}`;
  return { blob, ext, filename, exportedAt: data.exportedAt, snapshot: data.snapshot };
}

export async function exportBackup(password, { checkpoint = false } = {}) {
  const kind = checkpoint ? 'checkpoint' : 'download';
  const scope = recoveryScope();
  recordRecoveryEvent(kind, 'attempt', {}, scope);
  try {
    const result = await buildBackup(password, { checkpoint });
    checkRecoveryScope(scope);
    const a = document.createElement('a');
    const url = URL.createObjectURL(result.blob);
    try { a.href = url; a.download = result.filename; a.click(); }
    finally { URL.revokeObjectURL(url); }
    // A click is not proof that the browser saved a file to disk.
    recordRecoveryEvent(kind, 'initiated', detailsOf(result), scope);
    // Legacy reminder setting only; not proof of a saved/verified recovery point.
    if (!checkpoint) await setSetting('lastBackupAt', result.exportedAt).catch(() => {});
    return { filename: result.filename, exportedAt: result.exportedAt, snapshot: result.snapshot };
  } catch (error) {
    recordRecoveryEvent(kind, 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}

async function decodeBackup(file, password) {
  let json;
  const buf = new Uint8Array(await file.arrayBuffer());
  const isEncrypted = buf.length >= 4 && buf[0] === 0x4b && buf[1] === 0x45 && buf[2] === 0x52 && buf[3] === 0x50;
  if (isEncrypted) {
    if (buf.length < 48) throw new Error('ملف نسخة احتياطية غير صالح');
    if (!password) throw new Error('هذه النسخة مشفّرة — أدخل كلمة السر');
    const salt = buf.slice(4, 20);
    const iv = buf.slice(20, 32);
    const key = await deriveKey(password, salt);
    try {
      const plain = await crypto.subtle.decrypt({ name:'AES-GCM', iv }, key, buf.slice(32));
      json = new TextDecoder().decode(plain);
    } catch { throw new Error('كلمة السر غير صحيحة أو الملف تالف'); }
  } else { json = new TextDecoder().decode(buf); }
  const data = JSON.parse(json);
  return { data, isEncrypted };
}
const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
function validateBackup(data, target) {
  if (!plainObject(data) || data.app !== 'khaled-erp' || !plainObject(data.tables) ||
      !Object.keys(data.tables).length || !Number.isFinite(Date.parse(data.exportedAt))) {
    throw new Error('ملف نسخة احتياطية غير صالح');
  }
  const tables = backupTables(target);
  const counts = {};
  for (const table of tables) {
    const name = table.name;
    const rows = data.tables[name];
    if (rows === undefined) continue; // older backup, explicitly shown by verification
    if (!Array.isArray(rows)) throw new Error('ملف نسخة احتياطية غير صالح');
    const seen = new Set();
    for (const row of rows) {
      if (!plainObject(row)) throw new Error('ملف نسخة احتياطية غير صالح');
      const keyPath = table.schema.primKey.keyPath;
      const key = Array.isArray(keyPath) ? keyPath.map(k => row[k]) : row[keyPath];
      // All current stores have a simple ID or string key; missing/duplicate keys
      // would let a bulkPut silently collapse records or create new IDs.
      if (typeof key !== 'string' && !(typeof key === 'number' && Number.isFinite(key)) &&
          !(Array.isArray(key) && key.every(k => typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k))))) {
        throw new Error('ملف نسخة احتياطية غير صالح: معرّف سجل مفقود');
      }
      const encoded = JSON.stringify(key);
      if (seen.has(encoded)) throw new Error('ملف نسخة احتياطية غير صالح: معرّف سجل مكرر');
      seen.add(encoded);
    }
    counts[name] = rows.length;
  }
  if (!Object.keys(counts).length) throw new Error('ملف نسخة احتياطية غير صالح: لا توجد جداول معروفة');
  const missing = tables.map(t => t.name).filter(n => !(n in counts));
  const unknown = Object.keys(data.tables).filter(n => !tables.some(t => t.name === n));
  if (data.snapshot) {
    const m = data.snapshot;
    if (!plainObject(m.counts) || !Number.isSafeInteger(m.pending) || m.pending < 0 ||
        !Number.isSafeInteger(m.conflicts) || m.conflicts < 0 ||
        Object.keys(data.tables).some(n => !Array.isArray(data.tables[n]) || m.counts[n] !== data.tables[n].length) ||
        Object.keys(m.counts).some(n => !(n in data.tables))) throw new Error('ملف نسخة احتياطية غير صالح: بيان الجداول لا يطابق الملف');
  }
  return { counts, missing, unknown };
}

// A selected file can be decrypted and checked without any data changes.
export async function verifyBackup(file, password) {
  const scope = recoveryScope();
  recordRecoveryEvent('verify', 'attempt', {}, scope);
  try {
    const { data, isEncrypted } = await decodeBackup(file, password);
    const { counts, missing, unknown } = validateBackup(data, db);
    const checkpoint = data.snapshot?.checkpoint === true && isEncrypted &&
      (data.snapshot.pending === 0 || data.snapshot.linkedSync === false) && data.snapshot.conflicts === 0 && missing.length === 0 && unknown.length === 0;
    recordRecoveryEvent(checkpoint ? 'checkpoint' : 'verify', 'verified', detailsOf(data), scope);
    return { exportedAt: data.exportedAt, isEncrypted, counts, missing, unknown, checkpoint,
      pending: data.snapshot?.pending ?? null, conflicts: data.snapshot?.conflicts ?? null };
  } catch (error) {
    recordRecoveryEvent('verify', 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}

async function replaceSnapshot(target, data, { protectOutbox = false, expectedScope = null } = {}) {
  const tables = backupTables(target);
  const queue = target.tables.find(t => t.name === 'syncQueue');
  await target.transaction('rw', [...tables, ...(queue ? [queue] : [])], async () => {
    if (expectedScope !== null) checkRecoveryScope(expectedScope);
    if (protectOutbox && queue) {
      const { pending, conflicts } = countsOf(await queue.toArray());
      if (pending || conflicts) throw new Error('هناك عمليات معلّقة أو تعارضات غير مزامنة؛ راجعها قبل الاسترجاع');
    }
    for (const table of tables) {
      await table.clear();
      const rows = data.tables[table.name];
      if (rows?.length) await table.bulkPut(rows);
    }
    if (expectedScope !== null) checkRecoveryScope(expectedScope);
  });
}

// Existing manual restore path; no restore rehearsal invokes it.
export async function importBackup(file, password) {
  const scope = recoveryScope();
  recordRecoveryEvent('restore', 'attempt', {}, scope);
  try {
    const { data } = await decodeBackup(file, password);
    const shape = validateBackup(data, db);
    if (shape.unknown.length) throw new Error('ملف نسخة احتياطية غير صالح لهذه النسخة: توجد جداول غير معروفة');
    if (cloudConfigured && (data.snapshot?.pending || data.snapshot?.conflicts)) {
      throw new Error('هذه النسخة تحتوي عمليات معلّقة؛ لا تسترجعها في حساب مرتبط بالسحابة قبل مراجعتها');
    }
    checkRecoveryScope(scope);
    await replaceSnapshot(db, data, { protectOutbox: cloudConfigured, expectedScope:scope });
    if (IS_SAAS) markRestoreNeedsFullPush();
    recordRecoveryEvent('restore', 'completed', detailsOf(data), scope);
    return data.exportedAt;
  } catch (error) {
    recordRecoveryEvent('restore', 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}

// Execute the same encode/validate/replace code on a short-lived, separate
// IndexedDB containing ONLY fictional rows. No settings/auth/sync from the
// actual shop; no restoration flag; always delete the disposable database.
export async function testRestore() {
  const scope = recoveryScope();
  recordRecoveryEvent('drill', 'attempt', {}, scope);
  const target = new Dexie('kerp_restore_drill_' + Date.now() + '_' + Math.random().toString(36).slice(2));
  try {
    const schema = Object.fromEntries(db.tables.map(t => [t.name, [t.schema.primKey.src, ...t.schema.indexes.map(i => i.src)].join(',')]));
    target.version(1).stores(schema);
    await target.items.put({ id: 1001, name:'صنف تجريبي', stocks: { 1: 3 }, costPrice:10 });
    await target.invoices.put({ id: 1002, number:'TEST-01', status:'active', type:'sale', branchId:1, total:20, lines:[{ itemId:1001, qty:1, price:20, cost:10 }] });
    await target.journalEntries.put({ id:1003, refId:1002, lines:[{ debit:20, credit:0 }, { debit:0, credit:20 }] });
    const snapshot = await snapshotOf(target);
    // Exercise the real encrypted backup pathway using a disposable key.
    const password = Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2,'0')).join('');
    const { blob } = await encodeBackup(snapshot, password);
    const { data } = await decodeBackup(blob, password);
    validateBackup(data, target);
    // Prove replacement, not merely parsing or re-reading the original rows.
    await target.items.clear();
    await target.invoices.clear();
    await target.journalEntries.clear();
    await replaceSnapshot(target, data, { protectOutbox: true });
    const item = await target.items.get(1001);
    const invoice = await target.invoices.get(1002);
    const journal = await target.journalEntries.get(1003);
    if (item?.stocks?.[1] !== 3 || item?.costPrice !== 10 || invoice?.total !== 20 || invoice?.lines?.[0]?.itemId !== item.id ||
        journal?.refId !== invoice?.id || journal.lines.reduce((n, row) => n + row.debit - row.credit, 0) !== 0 ||
        await target.items.count() !== 1 || await target.invoices.count() !== 1 ||
        await target.journalEntries.count() !== 1 || await target.syncQueue.count() !== 0) {
      throw new Error('فشل اختبار استعادة البيانات التجريبية');
    }
    await target.delete();
    recordRecoveryEvent('drill', 'passed', detailsOf(snapshot), scope);
    return { passed: true };
  } catch (error) {
    try { await target.delete(); } catch { /* only the temporary fictional database */ }
    recordRecoveryEvent('drill', 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}
