import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { db } from '../src/db';
import Backup from '../src/pages/Backup';

const cloud = vi.hoisted(() => ({ configured:true }));
vi.mock('../src/supabase', () => ({
  IS_SAAS:true, get cloudConfigured() { return cloud.configured; },
}));
vi.mock('../src/cloudBackup', () => ({
  uploadCloudBackup:vi.fn(), listCloudBackups:vi.fn(), restoreCloudBackup:vi.fn(),
  deleteCloudBackup:vi.fn(), cloudBackupConfigured:() => false,
}));
vi.mock('../src/sync', () => ({
  useSyncStatus:()=>({ state:'offline' }), triggerSync:vi.fn(), markRestoreNeedsFullPush:vi.fn(),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it('does not offer local reset in a cloud edition, even when the internet is off', async () => {
  const root = createRoot(document.createElement('div'));
  const host = document.createElement('div'); document.body.appendChild(host);
  const view = createRoot(host);
  try {
    await act(async () => db.items.put({id:44, name:'بيانات قائمة'}));
    await act(async () => view.render(<Backup />));
    expect(host.textContent).toContain('التفريغ المحلي موقوف');
    expect([...host.querySelectorAll('button')].some(x=>x.textContent.includes('البدء من جديد'))).toBe(false);
    expect(await db.items.get(44)).toHaveProperty('name','بيانات قائمة');
  } finally {
    await act(async () => view.unmount());
    await act(async () => root.unmount());
    host.remove();
  }
});
