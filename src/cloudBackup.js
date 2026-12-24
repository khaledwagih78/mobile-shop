// ---------- Encrypted cloud backup (Supabase Storage) ----------
// Reuses the local backup pipeline (src/backup.js) to build an AES-GCM encrypted
// snapshot, then stores it in a private Supabase Storage bucket that only the
// signed-in shop owner can read/write. The file is encrypted BEFORE upload, so
// even with bucket access the data stays protected by the owner's backup password.

import { supabase, ensureCloudAuth, cloudAuthConfigured } from'./supabase';
import { getSetting, setSetting } from'./db';
import { buildBackup, importBackup } from'./backup';
import { recordRecoveryEvent, recoveryReason, recoveryScope } from './backupHistory';

const BUCKET ='backups';
const checkScope = scope => { if (recoveryScope() !== scope) throw new Error('تم تغيير الحساب إلى حساب مختلف؛ أعد المحاولة'); };

// Cloud backup needs the owner account (authenticated role) to be configured.
export const cloudBackupConfigured = () => cloudAuthConfigured;

async function ensureAuthed() {
  if (!cloudAuthConfigured) throw new Error('النسخ السحابي يحتاج تفعيل حساب المالك في النظام (.env).');
  const ok = await ensureCloudAuth();
  if (!ok) throw new Error('تعذّر تسجيل الدخول للسحابة — تأكد من بيانات حساب المالك.');
}

// Upload one encrypted snapshot. Returns { name, exportedAt }.
export async function uploadCloudBackup(password) {
  const scope = recoveryScope();
  recordRecoveryEvent('upload', 'attempt', {}, scope);
  try {
    if (!password) throw new Error('كلمة سر النسخة السحابية مطلوبة');
    await ensureAuthed();
    const { blob, ext, exportedAt, snapshot } = await buildBackup(password);
    checkScope(scope);
    const name =`khaled-backup-${exportedAt.replace(/[:.]/g,'-')}.${ext}`;
    const { error } = await supabase.storage.from(BUCKET).upload(name, blob, {
      upsert: false, contentType: blob.type,
    });
    if (error) throw new Error(error.message || 'تعذّر رفع النسخة للسحابة');
    recordRecoveryEvent('upload', 'uploaded', { snapshotAt: exportedAt, ...snapshot }, scope);
    await setSetting('lastCloudBackupAt', exportedAt).catch(() => {});
    pruneCloudBackups().catch(error => recordRecoveryEvent('prune', 'failed', { reason: recoveryReason(error) }, scope));
    return { name, exportedAt, snapshot };
  } catch (error) {
    recordRecoveryEvent('upload', 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}

// List stored backups (newest first).
export async function listCloudBackups() {
  await ensureAuthed();
  const { data, error } = await supabase.storage.from(BUCKET).list('', {
    limit: 100, sortBy: { column:'name', order:'desc' },
  });
  if (error) throw new Error(error.message || 'تعذّر قراءة النسخ السحابية');
  return (data || []).filter((f) => f.name && f.name !=='.emptyFolderPlaceholder');
}

export async function downloadCloudBackup(name) {
  await ensureAuthed();
  const { data, error } = await supabase.storage.from(BUCKET).download(name);
  if (error) throw new Error(error.message || 'تعذّر تنزيل النسخة');
  return data; // Blob
}

// Download + restore a cloud backup. Returns the backup's exportedAt date.
export async function restoreCloudBackup(name, password) {
  const scope = recoveryScope();
  recordRecoveryEvent('cloudRestore', 'attempt', {}, scope);
  try {
    const blob = await downloadCloudBackup(name);
    checkScope(scope);
    const restoredAt = await importBackup(blob, password);
    recordRecoveryEvent('cloudRestore', 'completed', { snapshotAt: restoredAt }, scope);
    return restoredAt;
  } catch (error) {
    recordRecoveryEvent('cloudRestore', 'failed', { reason: recoveryReason(error) }, scope);
    throw error;
  }
}

export async function deleteCloudBackup(name) {
  await ensureAuthed();
  const { error } = await supabase.storage.from(BUCKET).remove([name]);
  if (error) throw new Error(error.message || 'تعذّر حذف النسخة');
}

// Prune only ordinary rotation filenames; an independently retained
// pre-upgrade copy is outside this set and is never removed by rotation.
export const rollingBackupNamesToPrune = (list, keep = 10) => list
  .filter(f => /^khaled-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.(kerp|json)$/.test(f.name))
  .sort((a, b) => b.name.localeCompare(a.name))
  .slice(keep).map(f => f.name);

export async function pruneCloudBackups(keep = 10) {
  const list = await listCloudBackups();
  const old = rollingBackupNamesToPrune(list, keep);
  if (old.length) {
    const { error } = await supabase.storage.from(BUCKET).remove(old);
    if (error) throw new Error(error.message || 'تعذّر تنظيف النسخ السحابية');
  }
}

// Auto cloud backup: runs at most once per `intervalDays`. Silent (best-effort);
// returns the upload result, or null if it was skipped / not due.
export async function maybeAutoCloudBackup() {
  try {
    if (!cloudAuthConfigured) return null;
    if ((await getSetting('autoCloudBackup', false)) !== true) return null;
    const pw = (await getSetting('cloudBackupPw','')) || '';
    const intervalDays = Number(await getSetting('cloudBackupDays', 1)) || 1;
    const last = await getSetting('lastCloudBackupAt', null);
    if (last && (Date.now() - new Date(last).getTime()) < intervalDays * 86400000) return null;
    return await uploadCloudBackup(pw);
  } catch (e) {
    console.warn('[cloud-backup] auto skipped:', e?.message || e);
    return null;
  }
}
