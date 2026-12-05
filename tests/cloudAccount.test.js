import { describe, it, expect } from'vitest';
import { signUpTenant, currentTenantId } from'../src/supabase';

// In the test environment no VITE_SUPABASE_* vars are set, so the client is
// null (unconfigured build). The account helpers must degrade gracefully.
describe('cloud account layer (unconfigured build)', () => {
  it('signUpTenant returns a friendly error when no cloud is configured', async () => {
    const r = await signUpTenant('owner@example.com', 'secret123');
    expect(r.ok).toBe(false);
    expect(typeof r.error).toBe('string');
    expect(r.error.length).toBeGreaterThan(0);
  });

  it('currentTenantId resolves null when no cloud is configured', async () => {
    await expect(currentTenantId()).resolves.toBe(null);
  });
});
