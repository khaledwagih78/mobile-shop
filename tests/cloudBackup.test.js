import { describe, it, expect } from'vitest';
import { maybeAutoCloudBackup, cloudBackupConfigured } from'../src/cloudBackup';
import { setSetting } from'../src/db';

// SaaS / customer builds bake no owner credentials. The legacy encrypted file
// backup uploads to ONE shared `backups` bucket, which would be a cross-tenant
// hole in a multi-tenant project — so it must never run in such builds, even if
// a shop has auto-backup switched on with a password set.
describe('shared cloud-file backup is disabled without owner credentials', () => {
  it('reports cloud backup as not configured', () => {
    expect(cloudBackupConfigured()).toBe(false);
  });

  it('auto backup is a no-op even when switched on with a password', async () => {
    await setSetting('autoCloudBackup', true);
    await setSetting('cloudBackupPw', 'secret-pass');
    await expect(maybeAutoCloudBackup()).resolves.toBe(null);
  });
});
