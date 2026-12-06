import { describe, it, expect, vi, beforeEach } from 'vitest';

// In the SaaS build the plan is derived from the ACCOUNT (trial / server-side
// activation) — never from the locally stored `plan` setting, which a restored
// backup or an old picker click could have set to 'full'.
const h = vi.hoisted(() => ({
  settings: {},
  state: { now: null },
}));

vi.mock('../src/supabase', () => ({ supabase: null, IS_SAAS: true }));
vi.mock('../src/db', () => ({
  getSetting: async (k, d) => (k in h.settings ? h.settings[k] : d),
}));

import { getEffectivePlan } from '../src/trial';
import { rememberAccountUser, clearAccountInfo } from '../src/accountPlan';

const DAY = 86400000;

beforeEach(() => {
  clearAccountInfo();
  localStorage.clear();
  h.settings = { plan: 'full', licenseCode: '' };
});

describe('getEffectivePlan (SaaS)', () => {
  it('a stored "full" plan does not bypass an expired trial', async () => {
    rememberAccountUser({ id: 't', created_at: new Date(Date.now() - 20 * DAY).toISOString(), app_metadata: {} });
    expect(await getEffectivePlan()).toBe('free');
  });

  it('is the full trial plan within 14 days of account creation', async () => {
    rememberAccountUser({ id: 't', created_at: new Date(Date.now() - 2 * DAY).toISOString(), app_metadata: {} });
    h.settings.plan = 'free'; // what ensureSeed stores for a new, empty account
    expect(await getEffectivePlan()).toBe('pro');
  });

  it('a server-side activation wins', async () => {
    rememberAccountUser({ id: 't', created_at: new Date(Date.now() - 90 * DAY).toISOString(), app_metadata: { plan: 'pro' } });
    expect(await getEffectivePlan()).toBe('pro');
  });
});
