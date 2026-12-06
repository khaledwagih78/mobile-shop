import { describe, it, expect, vi, beforeEach } from'vitest';

// Onboarding polish: Arabic auth errors, resend-confirmation, the SaaS-aware
// backup nag, and "never leave an unbound session behind".
const h = vi.hoisted(() => {
  const state = {
    tenantId:'t1',
    signInResult: { ok: true },
    signUpResult: { ok: true, status:'needsEmailConfirm' },
    resendResult: { error: null },
    bind: async () => ({ ok: true }),
  };
  const signOutCloud = vi.fn(async () => { state.tenantId = null; });
  const resend = vi.fn(async () => state.resendResult);
  return { state, signOutCloud, resend };
});

vi.mock('../src/supabase', () => ({
  supabase: { auth: { resend: h.resend } },
  IS_SAAS: true,
  signUpTenant: async () => h.state.signUpResult,
  signInCloud: async () => h.state.signInResult,
  signOutCloud: h.signOutCloud,
  currentTenantId: async () => h.state.tenantId,
}));

vi.mock('../src/sync', () => ({
  bindToTenant: (...a) => h.state.bind(...a),
  unbindTenant: async () => {},
  syncAll: async () => {},
  getSyncStatus: () => ({ state:'ok' }),
}));

import { connectAccount, resumeSession, translateAuthError, resendConfirmation, showBackupNag } from'../src/account';

beforeEach(() => {
  Object.assign(h.state, {
    tenantId:'t1',
    signInResult: { ok: true },
    signUpResult: { ok: true, status:'needsEmailConfirm' },
    resendResult: { error: null },
    bind: async () => ({ ok: true }),
  });
  h.signOutCloud.mockClear();
  h.resend.mockClear();
});

const isArabic = (s) => /[؀-ۿ]/.test(s);

describe('translateAuthError', () => {
  it.each([
    ['Invalid login credentials','الإيميل أو الباسورد غلط'],
    ['Email not confirmed','لسه ماأكّدتش الإيميل'],
    ['User already registered','عليه حساب بالفعل'],
    ['Password should be at least 6 characters.','6 حروف'],
    ['email rate limit exceeded','استنى دقيقة'],
    ['For security purposes, you can only request this after 42 seconds.','استنى دقيقة'],
    ['Too many requests','استنى دقيقة'],
  ])('maps %j to Arabic', (en, ar) => {
    expect(translateAuthError(en)).toContain(ar);
  });

  it('passes Arabic messages through unchanged', () => {
    expect(translateAuthError('لا يوجد اتصال سحابي في هذه النسخة.')).toBe('لا يوجد اتصال سحابي في هذه النسخة.');
  });

  it('never shows unknown English to the user', () => {
    const r = translateAuthError('Something odd happened at the edge');
    expect(isArabic(r)).toBe(true);
    expect(isArabic(translateAuthError(''))).toBe(true);
    expect(isArabic(translateAuthError(undefined))).toBe(true);
  });
});

describe('connectAccount surfaces Supabase errors in Arabic', () => {
  it('sign-in with a wrong password', async () => {
    h.state.signInResult = { ok: false, error:'Invalid login credentials' };
    const r = await connectAccount({ mode:'signin', email:'a@b.com', password:'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('الإيميل أو الباسورد غلط');
  });

  it('sign-up with an existing email', async () => {
    h.state.signUpResult = { ok: false, error:'User already registered' };
    const r = await connectAccount({ mode:'signup', email:'a@b.com', password:'secret1', shopName:'x' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('عليه حساب بالفعل');
  });
});

describe('resendConfirmation', () => {
  it('calls supabase.auth.resend with type signup and the trimmed email', async () => {
    const r = await resendConfirmation('  a@b.com ');
    expect(r).toEqual({ ok: true });
    expect(h.resend).toHaveBeenCalledWith({ type:'signup', email:'a@b.com' });
  });

  it('returns an Arabic error when rate limited', async () => {
    h.state.resendResult = { error: { message:'For security purposes, you can only request this after 50 seconds.' } };
    const r = await resendConfirmation('a@b.com');
    expect(r.ok).toBe(false);
    expect(r.error).toContain('استنى دقيقة');
  });

  it('handles a thrown network error', async () => {
    h.resend.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const r = await resendConfirmation('a@b.com');
    expect(r.ok).toBe(false);
    expect(isArabic(r.error)).toBe(true);
  });
});

describe('finishSignedIn never leaves an unbound session behind', () => {
  it('signs out when the bind throws', async () => {
    h.state.bind = async () => { throw new Error('boom'); };
    const r = await connectAccount({ mode:'signin', email:'a@b.com', password:'secret1' });
    expect(r.ok).toBe(false);
    expect(isArabic(r.error)).toBe(true);
    expect(h.signOutCloud).toHaveBeenCalledTimes(1);
  });

  it('signs out when there is no tenant id', async () => {
    h.state.tenantId = null;
    const r = await resumeSession();
    expect(r.ok).toBe(false);
    expect(h.signOutCloud).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when the bind succeeds', async () => {
    const r = await connectAccount({ mode:'signin', email:'a@b.com', password:'secret1' });
    expect(r).toEqual({ ok: true, status:'active' });
    expect(h.signOutCloud).not.toHaveBeenCalled();
  });
});

describe('Dashboard backup nag (showBackupNag)', () => {
  it('legacy builds keep the nag when a backup is overdue', () => {
    expect(showBackupNag({ saas: false, overdue: true })).toBe(true);
    expect(showBackupNag({ saas: false, overdue: false })).toBe(false);
  });
  it('SaaS builds never show the "saved only on this device" nag', () => {
    expect(showBackupNag({ saas: true, overdue: true })).toBe(false);
  });
});
