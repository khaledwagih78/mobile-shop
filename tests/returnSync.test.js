import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ state: 'ok', runs: 0 }));
vi.mock('../src/supabase', () => ({ cloudConfigured: true }));
vi.mock('../src/sync', () => ({ syncAll: async () => { h.runs++; }, getSyncStatus: () => ({ state: h.state }) }));
const { freshSyncForReturn } = await import('../src/returnSync');

describe('fresh sync before a sale return', () => {
  it.each([['ok', true], ['idle', true], ['offline', false], ['error', false]])('%s → %s', async (state, expected) => {
    h.state = state;
    h.runs = 0;
    expect(await freshSyncForReturn()).toBe(expected);
    expect(h.runs).toBe(2);
  });
});
