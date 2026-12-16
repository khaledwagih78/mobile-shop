import { registerSW } from 'virtual:pwa-register';
import { createWebUpdates } from './updateState';

const web = typeof window !== 'undefined' && !window.electronAPI?.isElectron && 'serviceWorker' in navigator;
let updateSW;
export const programUpdates = createWebUpdates({
  isOnline: () => navigator.onLine,
  getRegistration: () => web ? navigator.serviceWorker.getRegistration() : null,
  activate: () => updateSW(true),
});
if (web && import.meta.env.PROD) {
  updateSW = registerSW({
    immediate: true,
    onNeedRefresh: programUpdates.markReady,
    onRegisterError: programUpdates.markError,
  });
}

export const PROGRAM_VERSION = __PROGRAM_VERSION__;
