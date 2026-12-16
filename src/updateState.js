// Update state is strictly about program files: no shop storage, account, import,
// restore, or synchronization API is used by this controller.
export function createWebUpdates({ getRegistration, isOnline, activate }) {
  let state = 'idle';
  const listeners = new Set();
  function set(next) {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    markReady: () => set('ready'),
    markError: () => { if (state !== 'ready') set('error'); },
    async check() {
      if (['checking', 'ready', 'applying'].includes(state)) return;
      if (!isOnline()) return set('offline');
      set('checking');
      try {
        const registration = await getRegistration();
        if (state !== 'checking') return;
        if (!registration) return set('unavailable');
        await registration.update();
        // The service worker's update event can arrive independently. Do not
        // overwrite the ready state if it arrived while awaiting update().
        if (state === 'checking') set(registration.installing ? 'downloading' : 'none');
      } catch {
        if (state === 'checking') set('error');
      }
    },
    async apply(confirmed) {
      if (!confirmed || state !== 'ready') return;
      set('applying');
      try {
        await activate();
      } catch {
        set('ready');
      }
    },
  };
}
