// ---------- Encrypted cloud backup (Supabase Storage) ----------
// Reuses the local backup pipeline (src/backup.js) to build an AES-GCM encrypted
// snapshot, then stores it in a private Supabase Storage bucket that only the
// signed-in shop owner can read/write. The file is encrypted BEFORE upload, so
// even with bucket access the data stays protected by the owner's backup password.

import { supabase, ensureCloudAuth, cloudAuthConfigured } from'./supabase';
import { getSetting, setSetting } from'./db';
import { buildBackup, importBackup } from'./backup';

const BUCKET ='backups';

// Cloud backup needs the owner account (authenticated role) to be configured.
export const cloudBackupConfigured = () => cloudAuthConfigured;

async function ensureAuthed() {
  if (!cloudAuthConfigured) throw new Error('النسخ السحابي يحتاج تفعيل حساب المالك في النظام (.env).');
  const ok = await ensureCloudAuth();
  if (!ok) throw new Error('تعذّر تسجيل الدخول للسحابة — تأكد من بيانات حساب المالك.');
}

// Upload one encrypted snapshot. Returns { name, exportedAt }.
export async function uploadCloudBackup(password) {
  await ensureAuthed();
  const { blob, ext, exportedAt } = await buildBackup(password);
  const name =`khaled-backup-${exportedAt.replace(/[:.]/g,'-')}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(name, blob, {
    upsert: false, contentType: blob.type,
  });
  if (error) throw new Error(error.message || 'تعذّر رفع النسخة للسحابة');
  await setSetting('lastCloudBackupAt', exportedAt).catch(() => {});
  pruneCloudBackups().catch(() => {}); // keep the bucket tidy, best-effort
  return { name, exportedAt };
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
  const blob = await downloadCloudBackup(name);
  return importBackup(blob, password);
}

export async function deleteCloudBackup(name) {
  await ensureAuthed();
  const { error } = await supabase.storage.from(BUCKET).remove([name]);
  if (error) throw new Error(error.message || 'تعذّر حذف النسخة');
}

// Keep only the newest `keep` backups.
export async function pruneCloudBackups(keep = 10) {
  const list = await listCloudBackups();
  const old = list.slice(keep).map((f) => f.name);
  if (old.length) await supabase.storage.from(BUCKET).remove(old);
}

// Auto cloud backup: runs at most once per `intervalDays`. Silent (best-effort);
// returns the upload result, or null if it was skipped / not due.
export async function maybeAutoCloudBackup() {
  try {
    if (!cloudAuthConfigured) return null;
    if ((await getSetting('autoCloudBackup', false)) !== true) return null;
    const pw = (await getSetting('cloudBackupPw','')) || '';
    if (!pw) return null; // needs a backup password to encrypt with
    const intervalDays = Number(await getSetting('cloudBackupDays', 1)) || 1;
    const last = await getSetting('lastCloudBackupAt', null);
    if (last && (Date.now() - new Date(last).getTime()) < intervalDays * 86400000) return null;
    return await uploadCloudBackup(pw);
  } catch (e) {
    console.warn('[cloud-backup] auto skipped:', e?.message || e);
    return null;
  }
}
