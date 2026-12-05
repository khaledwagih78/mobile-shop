import { describe, it, expect } from'vitest';
import { isBootstrapAdmin, buildPushRow } from'../src/sync';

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
