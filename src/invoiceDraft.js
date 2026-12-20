// Local, device-specific form state. Do not post it to the shop ledger or sync it.
export function invoiceDraftKey(type, branch, user, storage = globalThis.localStorage) {
  if ((type !== 'sale' && type !== 'purchase') || branch == null || user == null) return null;
  try {
    return 'kerp_invoice_draft_v1:' + JSON.stringify([storage.getItem('kerp_bound_tenant'), branch, user, type]);
  } catch {
    return null;
  }
}

export function readInvoiceDraft(key, storage = globalThis.localStorage) {
  if (!key) return null;
  try {
    const draft = JSON.parse(storage.getItem(key));
    return draft?.version === 1 && typeof draft.id === 'string' && Array.isArray(draft.lines) ? draft : null;
  } catch {
    return null;
  }
}

export function writeInvoiceDraft(key, draft, storage = globalThis.localStorage) {
  if (!key) return false;
  try {
    storage.setItem(key, JSON.stringify({ ...draft, version: 1 }));
    return true;
  } catch {
    return false;
  }
}

export function removeInvoiceDraft(key, id, storage = globalThis.localStorage) {
  if (!key) return false;
  try {
    if (readInvoiceDraft(key, storage)?.id === id) storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function newInvoiceDraftId() {
  return globalThis.crypto?.randomUUID?.() || `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
