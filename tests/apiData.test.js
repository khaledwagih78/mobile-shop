import { describe, it, expect, beforeEach } from 'vitest';
import { runLocalRequest, createApiKey } from '../src/apiData.js';
import { setSetting } from '../src/db.js';

// Integration: the data-layer plan gate + real key hashing path (fake-indexeddb
// + jsdom localStorage + Web Crypto). Guards against a lapsed plan still serving.
beforeEach(() => {
  try { localStorage.removeItem('kerp_api'); } catch { /* ignore */ }
});

describe('runLocalRequest plan gate', () => {
  it('returns 403 plan_required when the plan is below enterprise', async () => {
    await setSetting('plan', 'free');
    const res = await runLocalRequest({ method: 'GET', path: '/v1/ping', token: 'anything' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('plan_required');
  });

  it('serves on enterprise with a real generated key', async () => {
    await setSetting('plan', 'enterprise');
    const { raw } = await createApiKey({ name: 'test' });
    const res = await runLocalRequest({ method: 'GET', path: '/v1/ping', token: raw });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.version).toBe('v1');
  });

  it('still rejects a wrong token on enterprise (401)', async () => {
    await setSetting('plan', 'enterprise');
    await createApiKey({ name: 'test' });
    const res = await runLocalRequest({ method: 'GET', path: '/v1/ping', token: 'not-the-key' });
    expect(res.status).toBe(401);
  });
});
