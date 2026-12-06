import { describe, it, expect, vi, beforeEach } from 'vitest';

// SaaS accounts: a 14-day full trial from the ACCOUNT's creation date (server
// timestamp), then the free plan — unless the account was activated server-side
// (auth app_metadata.plan, which only the owner can set; a customer cannot).
const h = vi.hoisted(() => {
  const state = { session: null, user: null, userError: null };
  const getSession = vi.fn(async () => ({ data: { session: state.session } }));
  const getUser = vi.fn(async () => (state.userError
    ? { data: { user: null }, error: state.userError }
    : { data: { user: state.user }, error: null }));
  return { state, getSession, getUser };
});

vi.mock('../src/supabase', () => ({
  supabase: { auth: { getSession: h.getSession, getUser: h.getUser } },
  IS_SAAS: true,
}));

import {
  deriveSaasPlan, accountInfoFromUser, rememberAccountUser, readAccountInfo,
  clearAccountInfo, refreshAccountInfo, getSaasPlanState, SAAS_TRIAL_DAYS,
} from '../src/accountPlan';

const DAY = 86400000;
const created = '2026-12-01T10:00:00.000Z';
const at = (days) => new Date(new Date(created).getTime() + days * DAY).toISOString();

const user = (meta = {}) => ({ id: 'tenant-1', created_at: created, app_metadata: { provider: 'email', ...meta } });

beforeEach(() => {
  clearAccountInfo(); // also resets the server-check interval
  localStorage.clear();
  h.state.session = null;
  h.state.user = null;
  h.state.userError = null;
  h.getSession.mockClear();
  h.getUser.mockClear();
});

describe('deriveSaasPlan (pure)', () => {
  const info = accountInfoFromUser(user());

  it('is a 14-day trial', () => {
    expect(SAAS_TRIAL_DAYS).toBe(14);
  });

  it('gives the full plan during the trial, counting down the days', () => {
    const s = deriveSaasPlan({ info, now: at(3) });
    expect(s).toMatchObject({ status: 'trial', plan: 'pro', daysLeft: 11 });
  });

  it('drops to the free plan once 14 days have passed', () => {
    const s = deriveSaasPlan({ info, now: at(14.01) });
    expect(s).toMatchObject({ status: 'expired', plan: 'free', daysLeft: 0 });
  });

  it('a clock wound back cannot buy extra days (latest clock seen wins)', () => {
    const s = deriveSaasPlan({ info, now: at(2), lastSeen: at(20) });
    expect(s.status).toBe('expired');
  });

  it('an account activated server-side keeps its plan, trial or not', () => {
    const paid = accountInfoFromUser(user({ plan: 'pro' }));
    expect(deriveSaasPlan({ info: paid, now: at(400) })).toMatchObject({ status: 'active', plan: 'pro' });
  });

  it('an activation with an end date lapses to free after that date', () => {
    const paid = accountInfoFromUser(user({ plan: 'basic', plan_exp: '2027-01-31' }));
    expect(deriveSaasPlan({ info: paid, now: '2027-01-31T20:00:00.000Z' })).toMatchObject({ status: 'active', plan: 'basic', planExp: '2027-01-31' });
    expect(deriveSaasPlan({ info: paid, now: '2027-02-01T08:00:00.000Z' })).toMatchObject({ status: 'expired', plan: 'free' });
  });

  it('app_metadata.plan "free" is not an activation', () => {
    const f = accountInfoFromUser(user({ plan: 'free' }));
    expect(deriveSaasPlan({ info: f, now: at(1) }).status).toBe('trial');
  });

  it('with no account info yet it does not lock the shop out', () => {
    expect(deriveSaasPlan({ info: null, now: at(1) })).toMatchObject({ status: 'unknown', plan: 'pro' });
  });
});

describe('account info cache (works offline / with an expired session)', () => {
  it('remembers the account from the session user, and clears it', () => {
    rememberAccountUser(user({ plan: 'pro' }));
    expect(readAccountInfo()).toMatchObject({ tenant: 'tenant-1', created, plan: 'pro', planExp: null });
    clearAccountInfo();
    expect(readAccountInfo()).toBeNull();
  });

  it('getSaasPlanState uses the cached info with no session at all', () => {
    rememberAccountUser(user());
    expect(getSaasPlanState(new Date(at(20))).status).toBe('expired');
    expect(getSaasPlanState(new Date(at(1))).status).toBe('expired'); // clock ratchet persisted
  });

  it('refreshAccountInfo reads the local session, then the server copy (activation shows up)', async () => {
    h.state.session = { user: user() };
    h.state.user = user({ plan: 'pro' });
    await refreshAccountInfo({ force: true });
    expect(readAccountInfo().plan).toBe('pro');
  });

  it('a failed server check keeps the session-derived info', async () => {
    h.state.session = { user: user() };
    h.state.userError = { message: 'Failed to fetch' };
    await refreshAccountInfo({ force: true });
    expect(readAccountInfo()).toMatchObject({ tenant: 'tenant-1', created, plan: null });
  });

  it('no session leaves the cache untouched', async () => {
    rememberAccountUser(user({ plan: 'pro' }));
    await refreshAccountInfo({ force: true });
    expect(readAccountInfo().plan).toBe('pro');
  });

  it('a stale local session does not overwrite a newer server activation', async () => {
    h.state.session = { user: user() };          // token minted before activation
    h.state.user = user({ plan: 'pro' });        // server already says activated
    await refreshAccountInfo({ force: true });
    await refreshAccountInfo();                  // within the interval: session only
    expect(readAccountInfo().plan).toBe('pro');
  });

  it('a server-side cancellation does take effect', async () => {
    h.state.session = { user: user({ plan: 'pro' }) };
    h.state.user = user();
    await refreshAccountInfo({ force: true });
    expect(readAccountInfo().plan).toBeNull();
  });

  it('does not hit the server more than once per interval', async () => {
    h.state.session = { user: user() };
    h.state.user = user();
    await refreshAccountInfo();
    await refreshAccountInfo();
    expect(h.getUser).toHaveBeenCalledTimes(1);
  });
});
