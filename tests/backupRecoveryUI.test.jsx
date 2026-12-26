import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { db } from '../src/db';
import { buildBackup } from '../src/backup';
import { readRecoveryHistory } from '../src/backupHistory';
import Backup from '../src/pages/Backup';

vi.mock('../src/supabase', () => ({ IS_SAAS:true, cloudConfigured:true }));
vi.mock('../src/cloudBackup', () => ({
  uploadCloudBackup:vi.fn(), listCloudBackups:vi.fn(), restoreCloudBackup:vi.fn(),
  deleteCloudBackup:vi.fn(), cloudBackupConfigured:() => false,
}));
vi.mock('../src/sync', () => ({ useSyncStatus:()=>({ state:'offline' }), triggerSync:vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it('renders safe file verification and an isolated encrypted restore test in the actual backup page', async () => {
  vi.stubGlobal('crypto',webcrypto);
  localStorage.clear();
  localStorage.setItem('kerp_bound_tenant','test-tenant');
  const host = document.createElement('div'); document.body.appendChild(host);
  const view = createRoot(host);
  try {
    await act(async () => db.items.put({id:44,name:'بيانات قائمة', stocks:{1:7}}));
    const fixture = await buildBackup(null);
    await act(async () => view.render(<Backup />));
    expect(host.textContent).toContain('اختبار استعادة بيانات وهمية');
    expect(host.textContent).toContain('لم نتأكد من اكتمال المزامنة الحالية');
    const input = [...host.querySelectorAll('input[type=file]')][1];
    Object.defineProperty(input,'files',{configurable:true,value:[fixture.blob]});
    await act(async () => {
      input.dispatchEvent(new Event('change',{bubbles:true}));
      await vi.waitFor(()=>expect(readRecoveryHistory().latest['verify:verified']).toBeTruthy());
    });
    expect(host.textContent).toContain('الفحص ناجح دون تغيير البيانات الحالية');
    expect(readRecoveryHistory().latest['drill:passed']).toBeUndefined();
    await act(async () => {
      [...host.querySelectorAll('button')].find(b=>b.textContent==='اختبار استعادة بيانات وهمية').click();
      await vi.waitFor(()=>expect(readRecoveryHistory().latest['drill:passed']).toBeTruthy());
    });
    expect(host.textContent).toContain('نجح اختبار استعادة بيانات وهمية');
    expect(await db.items.get(44)).toMatchObject({name:'بيانات قائمة', stocks:{1:7}});
    expect(localStorage.getItem('kerp_restore_full_push')).toBeNull();
  } finally {
    await act(async () => view.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
