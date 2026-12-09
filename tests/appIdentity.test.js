import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

// Each Windows edition must keep its local data in its OWN folder. They all used
// %APPDATA%\khaled-erp-pro, so a trial or customer copy installed on the owner's
// PC opened the owner's shop data, and a "fresh" install was never empty.
const require = createRequire(import.meta.url);
const { appIdentity } = require('../electron/appIdentity.cjs');

describe('appIdentity (Windows data folder per edition)', () => {
  it('the owner edition keeps its existing folder (no data moves)', () => {
    expect(appIdentity({ saas: false, trial: false })).toMatchObject({ name: 'ERP System', dataDir: 'khaled-erp-pro' });
  });
  it('the trial edition gets its own folder', () => {
    expect(appIdentity({ saas: false, trial: true }).dataDir).toBe('khaled-erp-trial');
  });
  it('the customer (SaaS) edition gets its own folder and name', () => {
    expect(appIdentity({ saas: true, trial: false })).toMatchObject({ name: 'ERP-SaaS', dataDir: 'khaled-erp-saas' });
  });
  it('no two editions share a folder', () => {
    const dirs = [
      appIdentity({ saas: false, trial: false }),
      appIdentity({ saas: false, trial: true }),
      appIdentity({ saas: true, trial: false }),
    ].map((x) => x.dataDir);
    expect(new Set(dirs).size).toBe(3);
  });
});
