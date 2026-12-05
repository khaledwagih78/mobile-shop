import { describe, it, expect } from'vitest';
import { connectAccount } from'../src/account';
import { getSetting } from'../src/db';

// No cloud is configured in tests (supabase === null), so auth always fails.
// connectAccount must fail gracefully and must NOT write any tenant data
// (no shop-name settings) before a session exists.
describe('connectAccount (no session established)', () => {
  it('signup failure returns {ok:false} and writes no shop name', async () => {
    const before = await getSetting('bizName', null);
    const r = await connectAccount({ mode:'signup', email:'a@b.com', password:'secret123', shopName:'متجر الاختبار' });
    expect(r.ok).toBe(false);
    expect(await getSetting('bizName', null)).toBe(before);
  });

  it('signin failure returns {ok:false}', async () => {
    const r = await connectAccount({ mode:'signin', email:'a@b.com', password:'secret123' });
    expect(r.ok).toBe(false);
  });
});
