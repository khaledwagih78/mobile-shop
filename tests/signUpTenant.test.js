import { describe, it, expect, vi, beforeEach, afterEach } from'vitest';

// signUpTenant against a fake Supabase client (email confirmation ON).
const h = vi.hoisted(() => ({ signUpResult: null }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signUp: async () => h.signUpResult } }),
}));

let signUpTenant;
beforeEach(async () => {
  vi.stubEnv('VITE_SUPABASE_URL','https://example.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY','test-anon-key');
  vi.resetModules();
  ({ signUpTenant } = await import('../src/supabase'));
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('signUpTenant (email confirmation ON)', () => {
  it('a new email → needsEmailConfirm', async () => {
    h.signUpResult = { data: { user: { id:'u1', identities: [{ id:'i1' }] }, session: null }, error: null };
    expect(await signUpTenant('new@b.com','secret1','محل')).toEqual({ ok: true, status:'needsEmailConfirm' });
  });

  it('an already-confirmed email (obfuscated user, no identities) → already registered', async () => {
    h.signUpResult = { data: { user: { id:'fake', identities: [] }, session: null }, error: null };
    const r = await signUpTenant('old@b.com','secret1','محل');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/already registered/i);
  });

  it('confirmation off (session returned) → active', async () => {
    h.signUpResult = { data: { user: { id:'u1', identities: [{ id:'i1' }] }, session: { access_token:'x' } }, error: null };
    expect(await signUpTenant('new@b.com','secret1')).toEqual({ ok: true, status:'active' });
  });
});
