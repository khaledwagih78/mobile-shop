import Dexie from 'dexie';
import { expect, it } from 'vitest';
import { db } from '../src/db';
import released from './fixtures/released-v1.1.1-dexie.json';

it('opens a released 1.1.1 shop in the updated app without replacing invoices, items, customers or the unsent queue', async () => {
  const shop = {
    invoices: { id: 11, number: 'TEST-11', type: 'sale', day: '2026-12-15', lines: [{ itemId: 21, qty: 1 }], total: 100 },
    items: { id: 21, name: 'Synthetic item', stocks: { 1: 7, 2: 9 } },
    customers: { id: 31, name: 'Synthetic customer', balance: 100 },
    settings: { key: 'bizName', value: 'Synthetic shop' },
    syncQueue: { id: 41, table: 'invoices', op: 'add', payload: { id: 11 }, synced: 0 },
  };
  const previous = new Dexie('khaled_erp');
  previous.version(released.version).stores(released.tables);
  await previous.open();
  try {
    for (const [key, row] of Object.entries(shop)) await previous.table(key).put(row);
  } finally {
    previous.close();
  }
  await db.open();
  try {
    for (const [key, row] of Object.entries(shop)) {
      expect(await db.table(key).count()).toBe(1);
      expect(await db.table(key).get(row.id ?? row.key)).toEqual(row);
    }
  } finally {
    db.close();
  }
});
