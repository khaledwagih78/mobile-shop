import { describe, expect, it, vi } from 'vitest';
import { createWebUpdates } from '../src/updateState';

describe('web software updates', () => {
  it('detects an available build without applying or refreshing until confirmed', async () => {
    const activate = vi.fn();
    const update = vi.fn(async () => { ctl.markReady(); });
    const ctl = createWebUpdates({ activate, isOnline: () => true, getRegistration: async () => ({ update }) });
    await ctl.check();
    expect(update).toHaveBeenCalledOnce();
    expect(ctl.getSnapshot()).toBe('ready');
    await ctl.apply(false);
    expect(activate).not.toHaveBeenCalled();
    await ctl.apply(true);
    expect(activate).toHaveBeenCalledOnce();
  });
  it('does not apply anything when offline or without a service worker', async () => {
    let online = false;
    const activate = vi.fn();
    const ctl = createWebUpdates({ activate, isOnline: () => online, getRegistration: async () => null });
    await ctl.check();
    expect(ctl.getSnapshot()).toBe('offline');
    online = true;
    await ctl.check();
    expect(ctl.getSnapshot()).toBe('unavailable');
    await ctl.apply(true);
    expect(activate).not.toHaveBeenCalled();
  });
  it('leaves the update available when activation fails', async () => {
    const activate = vi.fn(async () => { throw new Error('blocked'); });
    const ctl = createWebUpdates({ activate, isOnline: () => true });
    ctl.markReady();
    await ctl.apply(true);
    expect(ctl.getSnapshot()).toBe('ready');
  });
});
