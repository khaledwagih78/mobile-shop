// Each device owns a monotonically versioned component of an item's stock.
// Retries or out-of-order copies of a component cannot apply a quantity twice.
export const STOCK_EPOCH_KEY = 'kerp_stock_epoch_v1';
const DEVICE_KEY = 'kerp_stock_actor_v1';
const qty = value => Number(value || 0);
const sum = (a, b) => Number((a + b).toFixed(9));

export function stockEpoch(tenant) {
  try {
    const state = JSON.parse(localStorage.getItem(STOCK_EPOCH_KEY) || 'null');
    const bound = tenant || localStorage.getItem('kerp_bound_tenant');
    return bound && state?.tenant === bound ? state.epoch : null;
  } catch { return null; }
}

export function stockActor() {
  let actor = localStorage.getItem(DEVICE_KEY);
  if (!actor) {
    actor = globalThis.crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, actor);
  }
  return actor;
}

export const openingStock = (record, epoch) => ({
  epoch, opening: record.stocks || {}, origins: {},
});

export function recordStockChange(old, stocks, epoch, actor) {
  const before = old.stocks || {};
  const oldState = old.stockSyncV1?.epoch === epoch ? old.stockSyncV1 : openingStock(old, epoch);
  const previous = oldState.origins[actor] || { seq: 0, byBranch: {} };
  const byBranch = { ...previous.byBranch };
  let changed = false;
  for (const branch of new Set([...Object.keys(before), ...Object.keys(stocks)])) {
    const diff = sum(qty(stocks[branch]), -qty(before[branch]));
    if (diff) {
      changed = true;
      byBranch[branch] = sum(qty(byBranch[branch]), diff);
    }
  }
  return changed ? {
    ...oldState, origins: { ...oldState.origins, [actor]: { seq: previous.seq + 1, byBranch } },
  } : oldState;
}

// The server's opening quantities always win. New local operations can be
// retained during a pull even if they were not part of the just-finished push.
export function mergeStock(server, local) {
  if (!server) return null;
  const origins = { ...server.origins };
  if (local?.epoch === server.epoch) {
    for (const [actor, v] of Object.entries(local.origins)) {
      if (!origins[actor] || v.seq > origins[actor].seq) origins[actor] = v;
    }
  }
  const stocks = { ...server.opening };
  for (const { byBranch } of Object.values(origins)) {
    for (const [branch, delta] of Object.entries(byBranch)) {
      stocks[branch] = sum(qty(stocks[branch]), delta);
    }
  }
  return { state: { ...server, origins }, stocks };
}
