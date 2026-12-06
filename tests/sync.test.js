import { describe, it, expect } from'vitest';
import { isBootstrapAdmin, buildPushRow, shouldPullFirst, bindToTenant } from'../src/sync';
import { db } from'../src/db';

describe('shouldPullFirst', () => {
  it('is true on a freshly bound tenant that has not pushed yet', () => {
    expect(shouldPullFirst({ boundTenant: 't1', sessionTenant: 't1', hasPushed: false })).toBe(true);
  });
  it('is false once the device has pushed', () => {
    expect(shouldPullFirst({ boundTenant: 't1', sessionTenant: 't1', hasPushed: true })).toBe(false);
  });
  it('is false when bound to a different tenant (a rebind/adopt is needed, not pull-first)', () => {
    expect(shouldPullFirst({ boundTenant: 't1', sessionTenant: 't2', hasPushed: false })).toBe(false);
  });
  it('is false when not signed in', () => {
    expect(shouldPullFirst({ boundTenant: null, sessionTenant: null, hasPushed: false })).toBe(false);
  });
});

describe('bindToTenant', () => {
  it('replaces local data and records the new tenant when switching tenants', async () => {
    try { localStorage.setItem('kerp_bound_tenant', 't1'); localStorage.setItem('kerp_last_push_at', 'x'); } catch { /* ignore */ }
    await db.items.clear();
    await db.items.put({ id: 1, name: 'previous tenant item' });
    expect(await db.items.count()).toBe(1);

    // Replacing real shop data requires explicit confirmation (and downloads a
    // safety backup first — jsdom has no object URLs, so stub them).
    URL.createObjectURL = () =>'blob:test';
    URL.revokeObjectURL = () => {};
    await bindToTenant('t2', { allowWipeWithData: true }); // no cloud in tests → syncAll is a no-op

    expect(await db.items.count()).toBe(0);
    expect(localStorage.getItem('kerp_bound_tenant')).toBe('t2');
    expect(localStorage.getItem('kerp_last_push_at')).toBe(null);
  });
});

describe('buildPushRow', () => {
  it('stamps owner_id, keeps id, wraps the record as data, and uses the push time for _at', () => {
    expect(buildPushRow({ id: 5, updatedAt: 'x' }, 'uid-1', 't0')).toEqual({
      owner_id: 'uid-1',
      id: 5,
      data: { id: 5, updatedAt: 'x' },
      _at: 't0',
    });
  });
});

describe('isBootstrapAdmin', () => {
  it('matches the untouched auto-seeded admin', () => {
    expect(isBootstrapAdmin({ name:'المدير', role:'admin', pin:'1234' })).toBe(true);
    // PIN stored as a number should still match
    expect(isBootstrapAdmin({ name:'المدير', role:'admin', pin: 1234 })).toBe(true);
  });

  it('does NOT match once the owner customises it', () => {
    // changed PIN -> real account, must sync
    expect(isBootstrapAdmin({ name:'المدير', role:'admin', pin:'9988' })).toBe(false);
    // renamed admin -> real account, must sync
    expect(isBootstrapAdmin({ name:'خالد', role:'admin', pin:'1234' })).toBe(false);
  });

  it('does NOT match non-admin users (e.g. sales)', () => {
    expect(isBootstrapAdmin({ name:'محمد خالد', role:'sales', pin:'1234' })).toBe(false);
    expect(isBootstrapAdmin({ name:'المدير', role:'cashier', pin:'1234' })).toBe(false);
  });

  it('is safe on empty / nullish input', () => {
    expect(isBootstrapAdmin(null)).toBe(false);
    expect(isBootstrapAdmin(undefined)).toBe(false);
    expect(isBootstrapAdmin({})).toBe(false);
  });
});
