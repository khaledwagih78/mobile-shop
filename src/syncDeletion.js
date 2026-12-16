// Stage-only whitelist. Accounting documents use their own cancellation path,
// and are never physically removed by this protocol.
export const ARCHIVABLE_SYNC_TABLES = Object.freeze(['coupons','leads','priceLists','recurringExpenses']);
export const canArchiveSync = table => ARCHIVABLE_SYNC_TABLES.includes(table);
export const recordRevision = row => row?.updatedAt || row?.createdAt || '';
export const syncRecordKey = (table, id) => table + ':' + String(id);
