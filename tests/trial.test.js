import { describe, it, expect } from 'vitest';
import { computeTrial } from '../src/trial.js';

const start = '2026-01-01T00:00:00.000Z';
const run = (nowIso, lastSeen = nowIso) =>
  computeTrial({ start, lastSeen, now: nowIso, days: 14, plan: 'pro' });

describe('computeTrial', () => {
  it('is active with full days left on day 0', () => {
    const t = run('2026-01-01T00:00:00.000Z');
    expect(t.expired).toBe(false);
    expect(t.plan).toBe('pro');
    expect(t.daysLeft).toBe(14);
  });

  it('counts down mid-trial', () => {
    const t = run('2026-01-05T00:00:00.000Z'); // 4 days in
    expect(t.expired).toBe(false);
    expect(t.daysLeft).toBe(10);
    expect(t.plan).toBe('pro');
  });

  it('expires exactly at the end and falls back to free', () => {
    const t = run('2026-01-15T00:00:00.000Z'); // 14 days in
    expect(t.expired).toBe(true);
    expect(t.plan).toBe('free');
    expect(t.daysLeft).toBe(0);
  });

  it('stays expired after the end', () => {
    const t = run('2026-02-01T00:00:00.000Z');
    expect(t.expired).toBe(true);
    expect(t.plan).toBe('free');
  });

  it('does NOT grant extra days when the clock is wound back', () => {
    // lastSeen is already past the end; a rolled-back "now" must not revive it
    const t = computeTrial({ start, lastSeen: '2026-01-20T00:00:00.000Z', now: '2026-01-02T00:00:00.000Z', days: 14, plan: 'pro' });
    expect(t.expired).toBe(true);
    expect(t.plan).toBe('free');
  });
});
