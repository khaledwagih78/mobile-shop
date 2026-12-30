// A sale return is checked against returns made on other devices, so it needs a
// fresh successful sync first.
import { cloudConfigured } from './supabase';
import { getSyncStatus, syncAll } from './sync';

export async function freshSyncForReturn() {
  if (!cloudConfigured) return true; // local-only build: one device's data
  await syncAll(); // may only be waiting for a sync that started earlier
  await syncAll(); // this one starts after the cashier pressed save
  // 'idle' = no cloud account linked on this device.
  return ['ok', 'idle'].includes(getSyncStatus().state);
}
