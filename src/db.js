import Dexie from'dexie';
import { checkFieldCredit } from './fieldRules';
import { findSalaryPosting } from './salaryPosting';
import { assertSaleReturn, linkedReturns } from './returnLink';
import { createReviewEvent, combineReviewEvents, reviewReceipts, REVIEW_RECEIPT_KIND } from './operationReview';
import { canArchiveSync, recordRevision } from './syncDeletion';
import { openingStock, recordStockChange, stockActor, stockEpoch } from './stockSync';
import { genToken, canUser } from'./utils';
import { inspectSalePrices, pricingExceptionMessage, isExplicitNumber } from './salePriceGuard';

export const db = new Dexie('khaled_erp');

db.version(1).stores({
  items:'++id, code, barcode, name, brand, category, stock',
  customers:'++id, name, phone',
  suppliers:'++id, name, phone',
  invoices:'++id, number, type, partyId, day, createdAt, status',
  payments:'++id, partyType, partyId, day, createdAt',
  stockMoves:'++id, itemId, refType, refId, createdAt',
  expenses:'++id, day, createdAt',
  users:'++id, name, role',
  settings:'key',
  syncQueue:'++id, synced, createdAt',
});

db.version(2).stores({
  expenses:'++id, day, createdAt, category',
});

db.version(3).stores({
  employees:'++id, name, status, createdAt',
  empRecords:'++id, employeeId, type, day, createdAt',
});

db.version(4).stores({
  expenses:'++id, day, createdAt, category, recurringId',
  recurringExpenses:'++id, name, status, createdAt',
});

db.version(5).stores({
  lines:'++id, number, code, display_name, last_reset_month',
  transactions:'++id, line_id, type, created_at',
  profiles:'id, email',
});

db.version(6).stores({
  auditLog:'++id, action, entityType, entityId, userId, createdAt',
  deliveries:'++id, invoiceId, status, driverId, createdAt',
});

// ---------- multi-branch support ----------
// A single shop becomes many branches. Each item keeps ONE master record
// (code/name/prices) but its quantity is stored per branch in`item.stocks`
// ({ [branchId]: qty }). Sales, purchases, payments, expenses and stock moves
// each carry a`branchId`. Users may be pinned to one branch (admins see all).
db.version(7).stores({
  branches:'++id, name, status, createdAt',
  invoices:'++id, number, type, partyId, branchId, day, createdAt, status',
  payments:'++id, partyType, partyId, branchId, day, createdAt',
  stockMoves:'++id, itemId, branchId, refType, refId, createdAt',
  expenses:'++id, day, createdAt, category, recurringId, branchId',
  users:'++id, name, role, branchId',
  employees:'++id, name, status, createdAt, branchId',
}).upgrade(async (tx) => {
  const B = DEFAULT_BRANCH_ID; // fixed id, identical on every device
  const iso = new Date().toISOString();
  if (!(await tx.table('branches').get(B))) {
    await tx.table('branches').add({ id: B, name:'الفرع الرئيسي', status:'active', createdAt: iso });
  }
  // move each item's single`stock` into a per-branch stocks map
  await tx.table('items').toCollection().modify((it) => {
    if (!it.stocks) it.stocks = { [B]: Number(it.stock || 0) };
  });
  // tag existing transactional records with the default branch
  for (const t of ['invoices','payments','stockMoves','expenses']) {
    await tx.table(t).toCollection().modify((r) => { if (r.branchId == null) r.branchId = B; });
  }
  // admins keep null (= all branches); others default to the main branch
  await tx.table('users').toCollection().modify((u) => {
    if (u.branchId === undefined) u.branchId = u.role ==='admin' ? null : B;
  });
  await tx.table('employees').toCollection().modify((e) => { if (e.branchId == null) e.branchId = B; });
});

// ---------- feature requests / suggestions (any industry) ----------
db.version(8).stores({
  requests:'++id, status, category, createdAt',
});

// ---------- manufacturing / production (factory & restaurant sectors) ----------
// A production run consumes raw-material items and yields a finished product,
// adjusting per-branch stock for both and recording the computed unit cost.
db.version(9).stores({
  productions:'++id, number, productId, branchId, day, createdAt',
});

// ---------- double-entry accounting ----------
//`accounts` is the chart of accounts;`journalEntries` are balanced journal
// vouchers (debits == credits) posted automatically by every business operation
// (sale/purchase/return/payment/expense) and manually by the user. Lines are
// embedded on each entry (like invoices) and totals are computed in JS.
db.version(10).stores({
  accounts:'++id, code, type, role, parentId, createdAt',
  journalEntries:'++id, number, day, refType, refId, branchId, createdAt',
});

// ---------- installment plans (تقسيط) ----------
// A schedule over an existing customer debt. Paying an installment records a
// normal customer payment (so it flows through balances + accounting) and marks
// the installment paid — the plan never double-counts the debt.
db.version(11).stores({
  installmentPlans:'++id, customerId, invoiceId, status, createdAt',
});

// ---------- CRM: leads & sales pipeline ----------
db.version(12).stores({
  leads:'++id, stage, status, nextFollowUp, createdAt',
});

// ---------- price lists & coupons ----------
// A price list holds per-item price overrides; a customer can be assigned one.
// Coupons are codes that compute a discount at checkout.
db.version(13).stores({
  priceLists:'++id, name, createdAt',
  coupons:'++id, code, active, createdAt',
});

// ---------- fixed assets & depreciation ----------
db.version(14).stores({
  assets:'++id, name, category, status, branchId, createdAt',
});

// ---------- payroll (payslips) ----------
db.version(15).stores({
  payslips:'++id, employeeId, month, branchId, createdAt',
});

// ---------- projects ----------
db.version(16).stores({
  projects:'++id, status, customerId, branchId, createdAt',
});

// ---------- maintenance / work orders ----------
db.version(17).stores({
  workOrders:'++id, number, status, customerId, branchId, createdAt',
});

// ---------- sales reps (visits / collections / targets) ----------
db.version(18).stores({
  repVisits:'++id, repName, customerId, day, branchId, createdAt',
});

// ---------- daily cash close / drawer (تقفيل اليومية) ----------
db.version(19).stores({
  cashCloses:'++id, day, branchId, createdAt',
});
db.version(20).stores({
  syncConflicts:'&key, table, rowId, deletedAt',
});


db.version(21).stores({
  fieldRoutes:'&key,branchId,day',
  fieldSettlements:'&key,branchId,day',
});

// Index for restoring/deduplicating locally saved invoice drafts without scanning every invoice.
db.version(22).stores({
  invoices:'++id, number, type, partyId, branchId, day, createdAt, status, localDraftId',
});

// ---------- globally-unique IDs for multi-device offline sync ----------
// Auto-increment ids restart at 1 on every device, so two devices that create
// records while offline would generate the SAME id and clobber each other on
// the next cloud sync. To prevent that, each device claims its own random block
// of the integer id space and stamps every new record with an id from that
// block, guaranteeing global uniqueness without any schema migration.
// Existing small ids (1..N) sit below every device block, so old data stays valid.
const ID_BLOCK = 2 ** 40; // ~1.1e12 ids reserved per device (well within 2^53)

function deviceBlock() {
  let d = 0;
  try { d = Number(localStorage.getItem('kerp_device_block')); } catch { /* no localStorage */ }
  if (!Number.isInteger(d) || d < 1 || d > 4095) {
    d = 1 + Math.floor(Math.random() * 4095); // 12-bit device id, 1..4095
    try { localStorage.setItem('kerp_device_block', String(d)); } catch { /* ignore */ }
  }
  return d;
}

export function nextId() {
  const base = deviceBlock() * ID_BLOCK;
  let seq = 0;
  try { seq = Number(localStorage.getItem('kerp_id_seq')) || 0; } catch { /* ignore */ }
  seq += 1;
  try { localStorage.setItem('kerp_id_seq', String(seq)); } catch { /* ignore */ }
  return base + seq;
}

// Stamp a globally-unique id on every new record in the synced tables.
// Records arriving from the cloud already carry an id, so they pass through
// untouched (the hook only fills a missing id).'settings' (keyed by`key`)
// and'syncQueue' (device-local, never synced) are intentionally excluded.
const ID_TABLES = ['items','customers','suppliers','invoices','payments','stockMoves','expenses','recurringExpenses','employees','empRecords','users','branches','lines','transactions','deliveries','auditLog','requests','productions','accounts','journalEntries','installmentPlans','leads','priceLists','coupons','assets','payslips','projects','workOrders','repVisits','cashCloses',
];
// When true, writes come from a cloud pull — don't re-stamp`updatedAt`, so the
// record keeps the origin device's edit time and timestamp-merge stays correct.
const remoteTransactions = new WeakSet();
export function markRemoteTransaction(tx = Dexie.currentTransaction) {
  if (!tx) throw new Error('remote write requires an IndexedDB transaction');
  remoteTransactions.add(tx);
}
const applyingRemote = tx => remoteTransactions.has(tx);

for (const t of ID_TABLES) {
  db[t].hook('creating', (primKey, obj, tx) => {
    if (obj.id == null) obj.id = nextId();
    if (!applyingRemote(tx) && obj.updatedAt == null) obj.updatedAt = nowISO();
    if (t === 'items' && !applyingRemote(tx) && stockEpoch() && !obj.stockSyncV1) obj.stockSyncV1 = openingStock(obj, stockEpoch());
  });
  // stamp a fresh edit time on every local modification (used by sync merge)
  db[t].hook('updating', (mods, _id, old, tx) => {
    if (applyingRemote(tx)) return;
    const extras = mods.updatedAt === undefined ? { updatedAt: nowISO() } : {};
    const epoch = t === 'items' && stockEpoch();
    if (epoch && !Object.keys(mods).some(k => k === 'stockSyncV1' || k.startsWith('stockSyncV1.'))) {
      const fields = Object.keys(mods).filter(k => k.startsWith('stocks.'));
      const stocks = { ...(mods.stocks || old.stocks || {}) };
      for (const key of fields) {
        const branch = key.slice('stocks.'.length);
        if (mods[key] === undefined) delete stocks[branch];
        else stocks[branch] = mods[key];
      }
      if (Object.hasOwn(mods, 'stocks') || fields.length) {
        extras.stockSyncV1 = recordStockChange(old, stocks, epoch, stockActor());
      }
    }
    return extras;
  });
}

// ---------- helpers ----------
export const nowISO = () => new Date().toISOString();
// YYYY-MM-DD in the DEVICE's local time (slicing the UTC string gave yesterday
// for anything recorded just after midnight). A date-only string passes through.
export const dayOf = (iso) => {
  const value = iso || nowISO();
  if (value.length <= 10) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const today = () => dayOf(nowISO());

// ---------- branches ----------
// The default branch has a FIXED id so every device agrees on it after sync.
export const DEFAULT_BRANCH_ID = 1;
// Quantity of an item at a given branch (stocks is a { branchId: qty } map).
export const stockOf = (item, branchId) =>
  Number((item && item.stocks && item.stocks[branchId]) || 0);
// Total quantity across all branches (for global views).
export const totalStock = (item) =>
  Object.values((item && item.stocks) || {}).reduce((s, q) => s + Number(q || 0), 0);
export async function ensureDefaultBranch() {
  if (await db.branches.get(DEFAULT_BRANCH_ID)) return;
  try {
    await db.branches.add({
      id: DEFAULT_BRANCH_ID, name:'الفرع الرئيسي', status:'active', createdAt: nowISO(),
    });
  } catch (e) {
    // A concurrent caller (e.g. StrictMode double-mount) may have created it
    // between the check and the add — that's fine, ignore the key collision.
    if (e.name !=='ConstraintError') throw e;
  }
}

export async function getSetting(key, fallback = null) {
  const row = await db.settings.get(key);
  return row ? row.value : fallback;
}
export async function setSetting(key, value) {
  await db.settings.put({ key, value });
}

// ---------- custom fields (user-defined, per entity: item/customer/supplier) ----------
// Stored as one settings array so it syncs with everything else. Each def:
// { id, entity, label, type:'text'|'number'|'date' }.
export async function getCustomFields(entity) {
  const all = await getSetting('customFields', []);
  const list = Array.isArray(all) ? all : [];
  return entity ? list.filter((f) => f.entity === entity) : list;
}
export async function saveCustomFields(list) {
  await setSetting('customFields', list);
  import('./sync').then((m) => m.triggerSync()).catch(() => {});
}

// ---------- daily cash close (تقفيل اليومية / درج الكاش) ----------
// Compute the day's cash movement for a branch. Treats invoice`paid` and cash
// payments/expenses as drawer cash (simple single-drawer model).
export async function computeDayCash(day, branchId = DEFAULT_BRANCH_ID) {
  const b = branchId || DEFAULT_BRANCH_ID;
  const inBranch = (r) => (r.branchId || DEFAULT_BRANCH_ID) === b;
  const [invoices, payments, expenses, closes] = await Promise.all([
    db.invoices.where('day').equals(day).toArray(),
    db.payments.where('day').equals(day).toArray(),
    db.expenses.where('day').equals(day).toArray(),
    db.cashCloses.where('day').equals(day).toArray(),
  ]);
  const active = invoices.filter((i) => inBranch(i) && i.status ==='active');
  const salesCash = active.filter((i) => i.type ==='sale').reduce((s, i) => s + (i.paid || 0), 0);
  const saleReturnsCash = active.filter((i) => i.type ==='sale_return').reduce((s, i) => s + (i.paid || 0), 0);
  const purchaseCash = active.filter((i) => i.type ==='purchase').reduce((s, i) => s + (i.paid || 0), 0);
  const custPayIn = payments.filter((p) => inBranch(p) && p.partyType ==='customer').reduce((s, p) => s + (p.amount || 0), 0);
  const supPayOut = payments.filter((p) => inBranch(p) && p.partyType ==='supplier').reduce((s, p) => s + (p.amount || 0), 0);
  const expensesOut = expenses.filter(inBranch).reduce((s, e) => s + (e.amount || 0), 0);
  const cashIn = salesCash + custPayIn;
  const cashOut = purchaseCash + supPayOut + expensesOut + saleReturnsCash;
  // opening = the most recent PRIOR close's counted amount for this branch
  const prior = (await db.cashCloses.where('branchId').equals(b).toArray())
    .filter((c) => (c.day ||'') < day)
    .sort((a, z) => (z.day ||'').localeCompare(a.day ||''))[0];
  const opening = prior ? Number(prior.counted) || 0 : 0;
  const expected = opening + cashIn - cashOut;
  const existing = closes.filter(inBranch).sort((a, z) => (z.createdAt ||'').localeCompare(a.createdAt ||''))[0] || null;
  return { day, branchId: b, opening, salesCash, custPayIn, purchaseCash, supPayOut, expensesOut, saleReturnsCash, cashIn, cashOut, expected, existing };
}

export async function saveCashClose({ day, branchId, opening, counted, expected, note, userName }) {
  return db.transaction('rw', [db.cashCloses, db.auditLog, db.syncQueue], async () => {
    const b = branchId || DEFAULT_BRANCH_ID;
    const createdAt = nowISO();
    const doc = {
      day, branchId: b, opening: Number(opening) || 0, counted: Number(counted) || 0,
      expected: Number(expected) || 0, difference: (Number(counted) || 0) - (Number(expected) || 0),
      note: note ||'', userName: userName ||'', createdAt,
    };
    const id = await db.cashCloses.add(doc);
    await logAudit('cashClose','cashCloses', id, { userName, extra:`تقفيل ${day}: عدّ ${doc.counted} / متوقع ${doc.expected}` });
    await queueSync('cashCloses','add', { ...doc, id });
    return id;
  });
}

// Apply a sector's default field requirements: swap out the previous sector's
// auto-seeded fields (origin:'sector') for the new sector's, keeping any fields
// the user added manually. Called when the sector is chosen (wizard / Sector page).
export async function applySectorFields(sectorId) {
  const { sectorFieldDefs } = await import('./sectors');
  const all = await getCustomFields();
  const userFields = all.filter((f) => f.origin !=='sector');
  const seeded = sectorFieldDefs(sectorId);
  // don't duplicate a user field that already uses the same id
  const userIds = new Set(userFields.map((f) => f.id));
  const merged = [...userFields, ...seeded.filter((f) => !userIds.has(f.id))];
  await saveCustomFields(merged);
}

// queue every write for cloud sync, then kick off a debounced push/pull
// so changes reach the cloud immediately whenever the internet is available.
export async function queueSync(table, op, payload) {
  const createdAt = nowISO();
  let localUser, branch;
  try {
    localUser = Number(localStorage.getItem('kerp_user')) || null;
    branch = Number(localStorage.getItem('kerp_active_branch')) || null;
  } catch { /* no local preferences */ }
  const reviewEvent = createReviewEvent({ id:nextId(), table, op, payload, createdAt,
    device:deviceBlock(), actorId:localUser, branchId:branch });
  await db.syncQueue.add({ table, op, payload, synced: 0, createdAt, reviewEvent });
  // Lazy import avoids a static circular dependency (sync.js imports db.js).
  // triggerSync is debounced and is a no-op while offline.
  import('./sync').then((m) => m.triggerSync()).catch(() => {});
}

// Keep both the local hide and what the user actually tried to remove in
// one transaction. A failed upload therefore never loses the original row.
export async function queueArchive(table, id) {
  if (!canArchiveSync(table)) throw new Error('هذا النوع يحتاج مراجعة قبل الحذف.');
  return db.transaction('rw', [db[table], db.syncQueue], async () => {
    const before = await db[table].get(id);
    if (!before) return false;
    await db[table].delete(id);
    await queueSync(table, 'delete', { id, expected:recordRevision(before), archivedCopy:before });
    return true;
  });
}

// ---------- audit log ----------
export async function logAudit(action, entityType, entityId, details = {}) {
  await db.auditLog.add({
    action,
    entityType,
    entityId,
    userId: details.userId || null,
    userName: details.userName || null,
    branchId: details.branchId || null, device: deviceBlock(),
    details: details.extra || null,
    createdAt: nowISO(),
  });
}

// ---------- low-stock browser notifications: removed ----------
// Browser pop-up notifications were removed (they weren't useful and the
// permission prompt was intrusive). These stubs stay as safe no-ops so any
// remaining import doesn't break; low-stock still shows via the in-app badge.
export async function requestNotificationPermission() { return false; }
export function checkLowStock() { /* no-op: pop-up notifications removed */ }

// sequential invoice numbers, tagged per device: S<dev>-00001 / P<dev>-00001.
// A per-device sequence (localStorage) plus the device tag keeps numbers unique
// and stable even when several devices issue invoices offline at the same time.
export async function nextInvoiceNumber(type) {
  const dev = deviceBlock();
  const key = `kerp_inv_seq_${type}`;
  let cur = 0;
  try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
  if (cur === 0) {
    try {
      const prefix = type === 'sale' ? 'S' : 'P';
      const matchPrefix = `${prefix}${dev}-`;
      const allInvs = await db.invoices.where('type').equals(type).toArray();
      for (const inv of allInvs) {
        if (inv.number && inv.number.startsWith(matchPrefix)) {
          const num = Number(inv.number.slice(matchPrefix.length)) || 0;
          if (num > cur) cur = num;
        }
      }
    } catch { /* fallback to 0 */ }
  }
  cur += 1;
  try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
  const prefix = type === 'sale' ? 'S' : 'P';
  return `${prefix}${dev}-${String(cur).padStart(5, '0')}`;
}

// The bootstrap admin ("المدير" / PIN 1234) auto-seeded on every fresh device.
// It stays LOCAL to each device and is never pushed to the cloud (see sync.js),
// so duplicate admin logins never pile up in the shared cloud. Once the owner
// renames it or changes the PIN it stops matching and syncs like any other user.
export const isBootstrapAdmin = (r) =>
  Boolean(r && r.role === 'admin' && r.name === 'المدير' && String(r.pin) === '1234');

// Make sure the device has at least one admin login, WITHOUT seeding any other
// defaults (chart of accounts, branch, ...). Used after a multi-tenant adopt that
// did not complete: seeding fixed-id defaults there would stamp them "newer" than
// the account's real rows and overwrite them on the next push.
export async function ensureLocalAdmin() {
  const allUsers = await db.users.toArray();
  if (!allUsers.some((u) => u.role === 'admin')) {
    await db.users.add({ name:'المدير', pin:'1234', role:'admin', branchId: null, createdAt: nowISO() });
  }
}

// ---------- first run: seed admin user + default branch ----------
export async function ensureSeed() {
  await ensureDefaultBranch();
  await ensureChartOfAccounts();
  await ensureAssetAccounts();
  await ensureCashboxes();
  // Guarantee the device always has at least one admin login, and clean up only
  // duplicate *bootstrap* admins (e.g. StrictMode double-mounts, or a bootstrap
  // admin pulled from the cloud alongside the local one). A customised admin
  // (renamed, or PIN changed) is never pruned.
  const allUsers = await db.users.toArray();
  const hasAdmin = allUsers.some((u) => u.role === 'admin');
  if (!hasAdmin) {
    await db.users.add({
      name:'المدير',
      pin:'1234',
      role:'admin',
      branchId: null, // admin sees all branches
      createdAt: nowISO(),
    });
  } else {
    const bootstraps = allUsers.filter(isBootstrapAdmin);
    if (bootstraps.length > 1) {
      // keep one bootstrap admin, drop the rest (local-only; no cloud delete)
      const duplicateIds = bootstraps.slice(1).map((u) => u.id);
      await db.users.bulkDelete(duplicateIds);
    }
  }
  // First-run setup wizard flag: only a brand-new install should see it. Decide
  // by whether the DB already holds real business data (robust against the
  // ensureSeed double-call under React StrictMode — seeding an admin is not data).
  // An existing, already-used install is marked done so the wizard never
  // interrupts it; a truly empty DB is left unset so the wizard runs once.
  const setupDone = await getSetting('setupDone', null);
  const plan = await getSetting('plan', null);
  if (setupDone === null || plan === null) {
    const hasData = (await db.items.count()) > 0 || (await db.customers.count()) > 0 || (await db.invoices.count()) > 0;
    // existing, already-used installs are never interrupted or downgraded
    if (setupDone === null && hasData) await setSetting('setupDone', true);
    // default edition: a brand-new (promo) copy starts on the free plan and is
    // unlocked by an activation code; an existing install stays full.
    if (plan === null) await setSetting('plan', hasData ?'full' :'free');
  }
}

// ---------- core business operations (transactional) ----------

// Re-read local user permissions at the transaction boundary. This guards
// our offline posting code paths; not a server-side security boundary.
async function authorizeSalePricing(lines, discount, actorId, exceptionReason, { useCurrentCost = false } = {}) {
  const reviewedLines = [];
  if (!Array.isArray(lines) || !lines.length) throw new Error('أضف بند بيع واحدًا على الأقل.');
  const itemIds = useCurrentCost ? [...new Set(lines.map(l => l.itemId).filter(id => id != null))] : [];
  const itemsById = new Map((await db.items.bulkGet(itemIds)).filter(Boolean).map(it => [it.id, it]));
  for (const line of lines) {
    const item = itemsById.get(line.itemId);
    if (useCurrentCost && line.itemId != null && !item) throw new Error('أحد أصناف البيع مش موجود في المخزون.');
    const current = item && isExplicitNumber(item.costPrice) ? Number(item.costPrice) * (Number(line.factor) || 1) : 0;
    const recorded = isExplicitNumber(line.cost) ? Number(line.cost) : 0;
    // Do not let a stale/lower supplied line cost evade the guard. Keep
    // the actual line's recorded cost intact for accounting.
    reviewedLines.push({ ...line, cost: Math.max(current, recorded) });
  }
  const assessment = inspectSalePrices(reviewedLines, discount);
  if (assessment.errors.length) throw new Error(pricingExceptionMessage(assessment));
  if (!assessment.exceptions.length) return null;
  const actor = actorId == null ? null : await db.users.get(actorId);
  const message = pricingExceptionMessage(assessment);
  if (!canUser(actor, 'sellBelowCost')) throw new Error(message + ' — يتطلب مديرًا أو مستخدمًا مخوّلًا.');
  const reason = String(exceptionReason || '').trim();
  if (!reason || reason.length > 250) throw new Error(message + ' — اكتب سبب استثناء هدية أو عرض أو بيع معتمد (حتى 250 حرفًا).');
  return { reason, approvedById: actor.id, approvedByName: actor.name, approvedAt: nowISO(), lines: assessment.exceptions };
}

// Save a sale or purchase invoice and update stock / balances atomically
export async function saveInvoice(inv) {
  return db.transaction('rw',
    [db.invoices, db.items, db.customers, db.suppliers, db.stockMoves, db.settings, db.auditLog, db.accounts, db.journalEntries, db.syncQueue, db.branches, db.coupons, db.users],
    async () => {
      const b = inv.branchId || DEFAULT_BRANCH_ID;
      // A crash after posting must not turn a locally restored draft into a second sale/purchase.
      if (inv.localDraftId) {
        const existing = await db.invoices.where('localDraftId').equals(inv.localDraftId)
          .filter(row => row.type === inv.type && row.branchId === b && row.userId === inv.userId).first();
        if (existing) return { id: existing.id, number: existing.number, alreadySaved: true };
        for (const { itemId } of inv.lines) {
          if (itemId != null && !await db.items.get(itemId)) {
            throw new Error('صنف من المسودة لم يعد موجودًا. راجع الأصناف قبل الحفظ.');
          }
        }
      }
      const fieldBranch = inv.type === 'sale' && (await db.branches.get(b))?.fieldEmployeeId;
      if (fieldBranch) {
        checkFieldCredit(inv.partyId ? await db.customers.get(inv.partyId) : null, inv.remaining);
      }
      // A receipt belongs to one supplier; its stock still belongs to the
      // branch and the shared product, not to that supplier.
      let supplier = null;
      if (inv.type === 'purchase') {
        supplier = inv.partyId ? await db.suppliers.get(inv.partyId) : null;
        if (!supplier) throw new Error('اختار موردًا لفاتورة الشراء، حتى لو الدفع نقدي.');
      }
      if (inv.type === 'sale' && (fieldBranch || await getSetting('preventOversell', true))) {
        const requested = new Map();
        for (const line of inv.lines) {
          if (line.itemId == null) continue;
          const qty = Number(line.qty) * (Number(line.factor) || 1);
          requested.set(line.itemId, (requested.get(line.itemId) || 0) + qty);
        }
        for (const [itemId, qty] of requested) {
          const item = await db.items.get(itemId);
          if (!item) throw new Error('أحد أصناف البيع مش موجود في المخزون.');
          if (!Number.isFinite(qty) || qty > stockOf(item, b) + 1e-8) {
            throw new Error('الرصيد المجمّع لا يكفي: ' + item.name);
          }
        }
      }
      const pricingException = inv.type === 'sale'
        ? await authorizeSalePricing(inv.lines, inv.discount, inv.userId, inv.pricingExceptionReason, { useCurrentCost: true }) : null;
      const { pricingExceptionReason, pricingException: omittedException, ...invoiceData } = inv;
      const number = await nextInvoiceNumber(inv.type);
      const createdAt = nowISO();
      const doc = { ...invoiceData, ...(pricingException ? { pricingException } : {}), ...(supplier ? { partyId: supplier.id, partyName: supplier.name } : {}), number, createdAt, day: dayOf(createdAt), status:'active', branchId: b };
      const purchaseBasis = {};
      const newPurchaseCosts = new Map();
      const id = await db.invoices.add(doc);

      // Consume a coupon in the same transaction as posting its invoice. A
      // crash cannot leave a saved invoice with an uncounted coupon use.
      if (inv.couponId != null) {
        const coupon = await db.coupons.get(inv.couponId);
        if (!coupon) throw new Error('الكوبون لم يعد موجودًا. راجع الفاتورة قبل الحفظ.');
        if (coupon.maxUses && (coupon.uses || 0) >= coupon.maxUses) {
          throw new Error('تم استهلاك الكوبون بالكامل');
        }
        const uses = (coupon.uses || 0) + 1;
        const couponRedeemedAt = nowISO();
        await db.coupons.update(coupon.id, { uses });
        await db.invoices.update(id, { couponRedeemed: true, couponRedeemedAt });
        doc.couponRedeemed = true;
        doc.couponRedeemedAt = couponRedeemedAt;
        await queueSync('coupons', 'update', { id: coupon.id, uses });
      }

      for (const line of inv.lines) {
        if (line.itemId == null) continue; // non-stock line (e.g. labor/service)
        const item = await db.items.get(line.itemId);
        if (!item) continue;
        const qBase = line.qty * (line.factor || 1); // qty converted to base units
        const stocks = { ...(item.stocks || {}) };
        const cur = Number(stocks[b] || 0);
        const branchUpdatedAt = { ...(item.branchUpdatedAt || {}), [b]: createdAt };
        if (inv.type ==='sale') {
          stocks[b] = cur - qBase;
          await db.items.update(line.itemId, { stocks, branchUpdatedAt });
        } else {
          stocks[b] = cur + qBase;
          const price = Number(line.price) || 0;
          const incoming = newPurchaseCosts.get(line.itemId) || { units: 0, value: 0 };
          incoming.units += qBase;
          incoming.value += (Number(line.qty) || 0) * price;
          newPurchaseCosts.set(line.itemId, incoming);
          const basis = purchaseBasis[line.itemId] ??= { qty: cur, cost: Number(item.costPrice) || 0 };
          // stock that never had a cost must not drag the average down to near zero
          const openingUnits = basis.cost > 0 ? Math.max(0, basis.qty) : 0;
          const denom = openingUnits + incoming.units;
          const avgCost = denom > 0 ? (openingUnits * basis.cost + incoming.value) / denom : price / (line.factor || 1);
          await db.items.update(line.itemId, { stocks, branchUpdatedAt, costPrice: Math.round(avgCost * 100) / 100 });
        }
        await db.stockMoves.add({
          itemId: line.itemId,
          itemName: line.name,
          qty: qBase,
          branchId: b,
          direction: inv.type ==='sale' ?'out' :'in',
          refType: inv.type,
          refId: id,
          refNumber: number,
          createdAt,
        });
      }

      // credit balance (آجل)
      if (inv.remaining > 0 && inv.partyId) {
        if (inv.type ==='sale') {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, { balance: (c.balance || 0) + inv.remaining });
        } else {
          const s = await db.suppliers.get(inv.partyId);
          if (s) await db.suppliers.update(inv.partyId, { balance: (s.balance || 0) + inv.remaining });
        }
      }

      // loyalty points: earn 1 point per 100 EGP spent, minus any points redeemed
      if (inv.type ==='sale' && inv.partyId) {
        const pts = inv.total >= 100 ? Math.floor(inv.total / 100) : 0;
        const redeemed = Math.max(0, Math.floor(inv.pointsRedeemed || 0));
        if (pts > 0 || redeemed > 0 || inv.total > 0) {
          const c = await db.customers.get(inv.partyId);
          if (c) {
            await db.customers.update(inv.partyId, {
              points: Math.max(0, (c.points || 0) + pts - redeemed),
              totalSpent: (c.totalSpent || 0) + inv.total,
            });
          }
        }
      }

      // audit log
      await logAudit('create','invoice', id, {
        userId: inv.userId, userName: inv.userName,
        extra: { number, type: inv.type, total: inv.total, partyName: inv.partyName, ...(pricingException ? { pricingException } : {}) },
      });

      // double-entry posting (skips silently if accounts unseeded / unbalanced)
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: doc.day, description:`فاتورة ${inv.type ==='sale' ?'بيع' :'شراء'} ${number}`,
        refType:'invoice', refId: id, refNumber: number, branchId: b,
        lines: invoiceJournalLines({ ...inv }), accounts, userId: inv.userId, userName: inv.userName,
      });

      if (inv.type === 'purchase') {
        doc.purchaseBasis = purchaseBasis;
        await db.invoices.update(id, { purchaseBasis });
      }
      await queueSync('invoices','add', { ...doc, id });
      return { id, number };
    }
  );
}

// Post a correction as one local transaction. Keep the document number, original
// date, branch, party and author; only the net stock/debt movement is applied.
// Local-manager approval: validate the currently stored user record, not an
// asserted role from a component. Keep the PIN ephemeral; only the approver
// identity and exact prior invoice revision become part of the transaction.
// Tenant auth currently identifies the shop owner, not individual employees,
// so this is app-level reauthentication, not a server-authenticated signature.
// Wrong manager-PIN attempts are throttled (5 misses -> 60s pause) so a short PIN cannot be
// guessed by repeated approval dialogs. In-memory on purpose: a reload does not help much
// since each attempt is also rate-limited per call, and this is a local re-authentication.
const approvalMeter = { failures: 0, until: 0 };
async function invoiceManagerApproval({ inv, action, actor, expectedRevision, reason, approval }) {
  const currentActor = actor?.id != null ? await db.users.get(actor.id) : null;
  let currentId;
  try { currentId = Number(localStorage.getItem('kerp_user')) || null; } catch { /* no localStorage */ }
  if (!currentActor || (currentId != null && currentActor.id !== currentId)) throw new Error('سجّل الدخول بحسابك قبل تعديل الفاتورة.');
  if (action === 'edit' && currentActor.role !== 'admin') throw new Error('تعديل الفواتير للمدير فقط.');
  if (action !== 'edit' && (!canUser(currentActor, 'cancelInvoice') ||
      (currentActor.role !== 'admin' && currentActor.branchId !== (inv.branchId || DEFAULT_BRANCH_ID)))) {
    throw new Error('ليس لديك صلاحية إلغاء أو استرجاع هذه الفاتورة.');
  }
  if (!expectedRevision || expectedRevision !== invoiceRevision(inv)) throw new Error('الفاتورة اتغيرت. ارجع وافتحها من جديد قبل الحفظ.');
  const cleanReason = String(reason || '').trim();
  if (!cleanReason || cleanReason.length > 250) throw new Error('اكتب سبب العملية (حتى 250 حرفًا).');
  if (approvalMeter.until > Date.now()) throw new Error('محاولات كتير غلط. استنى دقيقة وجرّب تاني.');
  const manager = approval?.managerId != null ? await db.users.get(Number(approval.managerId)) : null;
  if (!manager || manager.role !== 'admin' || !String(manager.pin || '') ||
      String(manager.pin) !== String(approval?.pin ?? '')) {
    if (++approvalMeter.failures >= 5) { approvalMeter.until = Date.now() + 60_000; approvalMeter.failures = 0; }
    throw new Error('موافقة المدير مطلوبة — حساب المدير أو رمزه غير صحيح.');
  }
  approvalMeter.failures = 0;
  if (String(manager.pin) === '1234') throw new Error('غيّر رمز المدير الافتراضي من شاشة المستخدمين قبل اعتماد الفواتير المُرحّلة.');
  if (action !== 'edit') {
    const opPassword = await getSetting('opPassword', '');
    if (opPassword && String(approval?.opPassword ?? '') !== String(opPassword)) throw new Error('كلمة سر الإلغاء/الاسترجاع غير صحيحة.');
  }
  return { actor: currentActor, reason: cleanReason, approval: {
    managerId: manager.id, managerName: manager.name, approvedAt: nowISO(),
    revision: expectedRevision, action, device: deviceBlock(), mode: 'local-manager-v1',
  } };
}

// Durable review receipts are separate from business actions: they cannot
// change invoice, stock or journal balances. Distinct reviewers can record
// the same observation without duplicating the business operation.
export async function recordOperationReviewed(id, actor, conflict = null) {
  return db.transaction('rw', [db.auditLog, db.syncQueue, db.users], async () => {
    const reviewer = actor?.id != null ? await db.users.get(actor.id) : null;
    let currentId;
    try { currentId = Number(localStorage.getItem('kerp_user')) || null; } catch { /* no localStorage */ }
    if (!reviewer || reviewer.role !== 'admin' || (currentId != null && reviewer.id !== currentId)) throw new Error('المراجعة من حساب المدير فقط.');
    const rows = await db.syncQueue.toArray();
    const audit = await db.auditLog.toArray();
    const event = combineReviewEvents(rows, audit).find(e => e.id === id);
    if (!event || (event.conflict || null) !== (conflict || null)) throw new Error('العملية اتغيّرت — افتحها مرة تانية.');
    const existing = reviewReceipts(audit).find(r => r.operationId === id &&
      (r.observedConflict || null) === (conflict || null));
    if (existing) return existing;
    const at = nowISO();
    const receipt = {
      id: nextId(), reviewKind: REVIEW_RECEIPT_KIND, operationId: id,
      observedConflict: conflict || null, action: 'reviewed', entityType: event.entityType, entityId: event.entityId,
      userId: reviewer.id, userName: reviewer.name, branchId: event.branchId, device: deviceBlock(),
      createdAt: at, updatedAt: at,
    };
    await db.auditLog.add(receipt);
    await queueSync('auditLog', 'add', receipt);
    return receipt;
  });
}

export async function editSavedInvoice(id, changes, actor, expectedRevision, approval) {
  if (actor?.role !== 'admin') throw new Error('تعديل الفواتير للمدير فقط.');
  return db.transaction('rw', [
    db.invoices, db.items, db.customers, db.suppliers, db.stockMoves, db.payments,
    db.cashCloses, db.deliveries, db.installmentPlans, db.workOrders, db.auditLog,
    db.accounts, db.journalEntries, db.syncQueue, db.branches, db.users,
  ], async () => {
    const inv = await db.invoices.get(id);
    if (!inv || inv.status !== 'active' || !['sale', 'purchase'].includes(inv.type)) {
      throw new Error('يمكن تعديل فواتير البيع والشراء النشطة فقط.');
    }
    const verified = await invoiceManagerApproval({ inv, action: 'edit', actor, expectedRevision, reason: changes.reason, approval });
    actor = verified.actor;
    const reason = verified.reason;
    const b = inv.branchId || DEFAULT_BRANCH_ID;
    const sale = inv.type === 'sale';
    if (!inv.day || (await db.cashCloses.where('branchId').equals(b).filter(c => c.day >= inv.day).count())) {
      throw new Error('يومية الفاتورة مقفلة. استخدم مستند تصحيح بدل تعديل الفاتورة.');
    }
    const linked = await Promise.all([
      db.deliveries.where('invoiceId').equals(id).count(),
      db.installmentPlans.where('invoiceId').equals(id).count(),
      db.workOrders.filter(w => w.invoiceId === id).count(),
      db.invoices.filter(d => d.convertedTo === id && d.extraCosts > 0).count(),
    ]);
    if (linked.some(Boolean) || inv.restoredAt || inv.couponCode || inv.pointsRedeemed || inv.pointsValue) {
      throw new Error('الفاتورة مرتبطة بعملية أخرى أو سبق استرجاعها. استخدم مستند تصحيح.');
    }

    if (sale && (await linkedReturns(id)).length) {
      throw new Error('الفاتورة عليها مرتجع مربوط بيها، مينفعش تتعدل.');
    }
    const returnedItems = new Set(inv.lines.filter(l => l.itemId != null).map(l => l.itemId));
    const returnType = sale ? 'sale_return' : 'purchase_return';
    if (await db.invoices.where('type').equals(returnType).filter(r => r.status === 'active' &&
        (r.branchId || DEFAULT_BRANCH_ID) === b && (r.partyId || null) === (inv.partyId || null) &&
        r.createdAt >= inv.createdAt && (r.lines || []).some(l => returnedItems.has(l.itemId))).count()) {
      throw new Error('فيه مرتجع لاحق ممكن يكون مرتبط بالفاتورة. استخدم مستند تصحيح.');
    }
    const lines = [];
    if (!Array.isArray(changes.lines) || changes.lines.length === 0) throw new Error('ضيف صنفًا واحدًا على الأقل.');
    const numeric = (value, label, positive = false) => {
      const n = Number(value);
      if (value == null || value === '' || !Number.isFinite(n) || n < 0 || (positive && n <= 0)) {
        throw new Error('قيمة غير صالحة: ' + label);
      }
      return n;
    };
    const previous = new Map(inv.lines.map(l => [l.itemId, l]));
    const records = new Map();
    for (const id of new Set([...inv.lines, ...changes.lines].map(l => l.itemId).filter(id => id != null))) {
      const item = await db.items.get(id);
      if (!item) throw new Error('في صنف من الفاتورة مش موجود في المخزون.');
      records.set(id, item);
    }
    for (const l of changes.lines) {
      const qty = numeric(l.qty, 'الكمية', true);
      const price = numeric(l.price, 'السعر');
      const item = records.get(l.itemId);
      if (!item) {
        const service = inv.lines.find(x => x.itemId == null && x.name === l.name && (x.code || '') === (l.code || ''));
        if (!service) throw new Error('بند الخدمة ده مش موجود في الفاتورة الأصلية.');
        lines.push({ ...service, qty, price });
      } else {
        const original = inv.lines.find(x => x.itemId === l.itemId && x.unit === l.unit && (x.factor || 1) === (l.factor || 1));
        const base = !l.unit || l.unit === (item.baseUnit || 'قطعة');
        const unit = base ? { name: item.baseUnit || 'قطعة', factor: 1 } : (item.units || []).find(u => u.name === l.unit);
        if (!original && !unit) throw new Error('وحدة الصنف غير متاحة: ' + item.name);
        const factor = numeric(original ? original.factor || 1 : unit.factor || 1, 'معامل الوحدة', true);
        const historical = previous.get(l.itemId);
        const cost = original?.cost ?? (historical
          ? (Number(historical.cost) || 0) / (historical.factor || 1) * factor
          : (Number(item.costPrice) || 0) * factor);
        lines.push({
          itemId: item.id, name: original?.name || item.name, code: original?.code || item.code,
          unit: original?.unit || unit?.name || 'قطعة', factor, qty, price, cost,
          taxable: original?.taxable ?? item.taxable !== false,
        });
      }
    }
    const moneyRound = n => Math.round((n + Number.EPSILON) * 100) / 100;
    const subtotal = moneyRound(lines.reduce((n, l) => n + l.qty * l.price, 0));
    if (!Number.isSafeInteger(Math.round(subtotal * 100))) throw new Error('إجمالي الفاتورة غير صالح.');
    const discount = moneyRound(numeric(changes.discount, 'الخصم'));
    if (discount > subtotal) throw new Error('الخصم أكبر من إجمالي الفاتورة.');
    const pricingException = sale
      ? await authorizeSalePricing(lines, discount, actor.id, changes.pricingExceptionReason) : null;
    if (inv.tax > 0 && !(inv.taxRate > 0)) throw new Error('نسبة الضريبة الأصلية غير محفوظة. استخدم مستند تصحيح.');
    const taxed = lines.reduce((sum, l) => sum + (l.taxable !== false ? l.qty * l.price : 0), 0);
    const tax = subtotal > 0 ? moneyRound(taxed * ((subtotal - discount) / subtotal) * (Number(inv.taxRate) || 0) / 100) : 0;
    const total = moneyRound(subtotal - discount + tax);
    if (!Number.isSafeInteger(Math.round(total * 100))) throw new Error('صافي الفاتورة غير صالح.');
    const paid = moneyRound(numeric(changes.paid, 'المدفوع'));
    if (paid > total) throw new Error('المدفوع لا يمكن أن يكون أكبر من الإجمالي.');
    const remaining = moneyRound(total - paid);
    if (remaining > 0 && !inv.partyId) throw new Error('الفاتورة النقدية بدون عميل أو مورد لا تتحول إلى آجل من هنا.');
    const dueDate = sale && remaining ? (changes.dueDate || inv.dueDate || null) : null;
    const profit = sale ? moneyRound(lines.reduce((n, l) => n + l.qty * (l.price - l.cost), 0) - discount) : 0;
    const partyTable = sale ? db.customers : db.suppliers;
    const party = inv.partyId ? await partyTable.get(inv.partyId) : null;
    if (inv.partyId && !party) throw new Error('العميل أو المورد الأصلي غير موجود.');
    if (sale && remaining > Number(inv.remaining || 0) && (await db.branches.get(b))?.fieldEmployeeId) {
      checkFieldCredit(party && { ...party, balance:(Number(party.balance) || 0) - Number(inv.remaining || 0) }, remaining);
    }
    if (party && remaining !== Number(inv.remaining || 0) &&
        await db.payments.where('partyId').equals(party.id)
          .filter(p => p.partyType === (sale ? 'customer' : 'supplier') && p.createdAt >= inv.createdAt).count()) {
      throw new Error('فيه سداد مسجل بعد صدور الفاتورة. صحّح المبلغ بمستند مستقل حتى لا يتغير رصيد سبق تسويته.');
    }

    const at = nowISO();
    const oldLines = itemId => inv.lines.filter(l => l.itemId === itemId);
    const newLines = itemId => lines.filter(l => l.itemId === itemId);
    const totalUnits = ls => ls.reduce((n, l) => n + Number(l.qty) * (l.factor || 1), 0);
    const receiptKey = ls => JSON.stringify(ls.map(l => [Number(l.qty), Number(l.price), l.factor || 1]));
    const purchaseBasis = { ...inv.purchaseBasis };
    const weighted = (qty, cost, ls) => {
      const openingUnits = cost > 0 ? Math.max(0, qty) : 0; // same rule as saveInvoice
      const incomingUnits = ls.reduce((sum, l) => sum + Number(l.qty) * (l.factor || 1), 0);
      const incomingValue = ls.reduce((sum, l) => sum + Number(l.qty) * Number(l.price), 0);
      const denominator = openingUnits + incomingUnits;
      return denominator > 0
        ? Math.round(((openingUnits * cost + incomingValue) / denominator) * 100) / 100
        : cost;
    };
    for (const [itemId, item] of records) {
      const before = oldLines(itemId);
      const after = newLines(itemId);
      const oldQty = totalUnits(before);
      const newQty = totalUnits(after);
      const delta = (sale ? -1 : 1) * (newQty - oldQty);
      const current = stockOf(item, b);
      const qty = current + delta;
      if (!Number.isFinite(qty)) throw new Error('كمية غير صالحة: ' + item.name);
      if (delta < 0 && qty < -1e-8) throw new Error('المخزون لا يكفي للتعديل: ' + item.name);
      const patch = {};
      if (!sale && receiptKey(before) !== receiptKey(after)) {
        const last = inv.editedAt || inv.createdAt;
        const laterMove = await db.stockMoves.where('itemId').equals(itemId).filter(m =>
          m.createdAt >= last && !(m.refId === id && ['purchase', 'invoice_edit'].includes(m.refType))
        ).count();
        const saved = purchaseBasis[itemId];
        const preQty = current - oldQty;
        const preCost = saved ? saved.cost : before.length
          ? (before[0].cost == null ? NaN : Number(before[0].cost) / (before[0].factor || 1))
          : Number(item.costPrice || 0);
        const forecast = preQty >= 0 && Number.isFinite(preCost) ? weighted(preQty, preCost, before) : NaN;
        if (laterMove || !Number.isFinite(forecast) || (saved && Math.abs(saved.qty - preQty) > 1e-8)
            || Math.abs(forecast - Number(item.costPrice || 0)) > 0.00001
            || (!before.length && !saved && item.updatedAt > last)) {
          throw new Error('لا يمكن عكس متوسط تكلفة الصنف بأمان: ' + item.name + '. استخدم مرتجع شراء أو مستند تصحيح.');
        }
        patch.costPrice = weighted(preQty, preCost, after);
        purchaseBasis[itemId] = { qty: preQty, cost: preCost };
      }
      if (delta) {
        patch.stocks = { ...item.stocks, [b]: Math.abs(qty) < 1e-8 ? 0 : qty };
        patch.branchUpdatedAt = { ...item.branchUpdatedAt, [b]: at };
        await db.stockMoves.add({
          itemId, itemName: item.name, qty: Math.abs(delta), branchId: b,
          direction: delta > 0 ? 'in' : 'out', refType: 'invoice_edit', refId: id, refNumber: inv.number, createdAt: at,
        });
      }
      if (Object.keys(patch).length) await db.items.update(itemId, patch);
    }

    if (party) {
      const patch = { balance: moneyRound(Number(party.balance || 0) + remaining - Number(inv.remaining || 0)) };
      if (sale) {
        const points = Number(party.points || 0) + Math.floor(total / 100) - Math.floor(Number(inv.total || 0) / 100);
        const totalSpent = moneyRound(Number(party.totalSpent || 0) + total - Number(inv.total || 0));
        if (points < 0 || totalSpent < 0) throw new Error('تعديل الفاتورة يتعارض مع نقاط أو رصيد سبق استخدامه.');
        Object.assign(patch, { points, totalSpent });
      }
      await partyTable.update(party.id, patch);
    }
    const next = {
      ...inv, lines, subtotal, discount, tax, total, paid, remaining, profit, dueDate,
      ...(sale ? { pricingException } : {}),
      ...(sale ? {} : { purchaseBasis }),
      editedAt: at, editedBy: actor.name, updatedAt: at, editRevision: (inv.editRevision || 0) + 1,
    };
    const entries = await db.journalEntries.where('refId').equals(id)
      .filter(e => e.status === 'posted' && (e.branchId || DEFAULT_BRANCH_ID) === b &&
        e.refNumber === inv.number && ['invoice', 'restore', 'invoice_edit'].includes(e.refType)).toArray();
    // Resolve the exact last effective entry, so historic charts of accounts
    // do not cause a reverse entry to use different accounts.
    const prior = inv.editRevision ? entries.find(e => e.id === inv.editJournalId) :
      entries.sort((a, z) => (z.createdAt || '').localeCompare(a.createdAt || '') || z.id - a.id)[0];
    if (!prior && invoiceJournalLines(inv).some(l => l.debit || l.credit)) {
      throw new Error('القيد الأصلي غير متاح. ما تمش حفظ أي تعديل.');
    }
    const accounts = await db.accounts.toArray();
    const opts = { date: inv.day, refId: id, refNumber: inv.number, branchId: b, accounts, userId: actor.id, userName: actor.name };
    const post = async (ls, refType, description) => {
      const used = ls.filter(l => l.debit || l.credit);
      if (!used.length) return null;
      if (used.some(l => !accounts.some(a => l.accountId ? a.id === l.accountId : a.role === l.role))) {
        throw new Error('حساب محاسبي غير متاح للتصحيح.');
      }
      const result = await writeJournalEntry({ ...opts, lines: used, refType, description: description + ' ' + inv.number });
      if (!result) throw new Error('القيد المحاسبي غير متوازن. ما تمش حفظ أي تعديل.');
      return result.id;
    };
    if (prior) await post(reverseJournalLines(prior.lines), 'invoice_edit_reverse', 'عكس قيد قبل تعديل فاتورة');
    next.editJournalId = await post(invoiceJournalLines(next), 'invoice_edit', 'قيد بعد تعديل فاتورة');
    next.lifecycleV1 = invoiceLifecycle(inv, 'edit');
    await db.invoices.put(next);
    await logAudit('update', 'invoice', id, {
      userId: actor.id, userName: actor.name,
      branchId: b, extra: { reason, approval: verified.approval, number: inv.number, before: invoiceAuditSnapshot(inv), after: invoiceAuditSnapshot(next), ...(pricingException ? { pricingException } : {}) },
    });
    await queueSync('invoices', 'update', { ...next, reviewBefore:invoiceAuditSnapshot(inv), reviewReason:reason, reviewApproval:verified.approval, reviewActor:{ id:actor.id, name:actor.name } });
    return { id, number: inv.number };
  });
}

// A sale saved while an item had no purchase price carries cost 0, so its profit
// is overstated. This fills ONLY those zero costs from the item's current price.
export function missingCostFix(inv, items) {
  if (!inv || inv.type !== 'sale' || inv.status !== 'active') return null;
  const byId = new Map(items.map((it) => [it.id, it]));
  let added = 0, fixed = 0, stillMissing = 0;
  const lines = (inv.lines || []).map((line) => {
    if (line.itemId == null || Number(line.cost) > 0) return line;
    const cost = Math.round((Number(byId.get(line.itemId)?.costPrice) || 0) * (Number(line.factor) || 1) * 100) / 100;
    if (!(cost > 0)) { stillMissing++; return line; }
    fixed++;
    added += cost * Number(line.qty || 0);
    return { ...line, cost };
  });
  const profit = Math.round((Number(inv.profit || 0) - added) * 100) / 100;
  return { lines, fixed, stillMissing, profit };
}

// Apply that fix. Number, date, stock, cash and balances stay as they were; the
// journal entry is reversed and re-posted the same way an invoice edit does it.
export async function recalcInvoiceCost(id, actor, expectedRevision) {
  if (actor?.role !== 'admin') throw new Error('المدير بس يقدر يعيد حساب الربح.');
  return db.transaction('rw', [db.invoices, db.items, db.accounts, db.journalEntries, db.auditLog, db.syncQueue], async () => {
    const inv = await db.invoices.get(id);
    if (!inv || invoiceRevision(inv) !== expectedRevision) throw new Error('الفاتورة اتغيّرت. افتحها تاني.');
    const fix = missingCostFix(inv, await db.items.toArray());
    if (!fix?.fixed) throw new Error('مفيش أصناف ينفع تتحسب تكلفتها. حط سعر الشراء الأول.');
    const b = inv.branchId || DEFAULT_BRANCH_ID;
    const at = nowISO();
    const entries = await db.journalEntries.where('refId').equals(id)
      .filter((e) => e.status === 'posted' && (e.branchId || DEFAULT_BRANCH_ID) === b &&
        e.refNumber === inv.number && ['invoice', 'restore', 'invoice_edit'].includes(e.refType)).toArray();
    const prior = inv.editRevision ? entries.find((e) => e.id === inv.editJournalId) :
      entries.sort((x, z) => (z.createdAt || '').localeCompare(x.createdAt || '') || z.id - x.id)[0];
    const next = {
      ...inv, lines: fix.lines, profit: fix.profit, editedAt: at, editedBy: actor.name, updatedAt: at,
      editRevision: (inv.editRevision || 0) + 1, lifecycleV1: invoiceLifecycle(inv, 'edit'),
    };
    // A sale that was never posted to the books stays unposted.
    next.editJournalId = null;
    if (prior) {
      const accounts = await db.accounts.toArray();
      const opts = { date: inv.day, refId: id, refNumber: inv.number, branchId: b, accounts, userId: actor.id, userName: actor.name };
      const reversed = await writeJournalEntry({ ...opts, lines: reverseJournalLines(prior.lines), refType: 'invoice_edit_reverse', description: 'عكس قيد قبل تصحيح تكلفة ' + inv.number });
      const posted = await writeJournalEntry({ ...opts, lines: invoiceJournalLines(next), refType: 'invoice_edit', description: 'قيد بعد تصحيح تكلفة ' + inv.number });
      if (!reversed || !posted) throw new Error('القيد المحاسبي ما اتسجلش. ما تمش أي تعديل.');
      next.editJournalId = posted.id;
    }
    await db.invoices.put(next);
    await logAudit('update', 'invoice', id, { userId: actor.id, userName: actor.name, branchId: b,
      extra: { number: inv.number, reason: 'تصحيح تكلفة ناقصة', oldProfit: inv.profit, newProfit: fix.profit } });
    await queueSync('invoices', 'update', next);
    return fix;
  });
}

export function invoiceRevision(inv) {
  return JSON.stringify([inv.updatedAt || inv.createdAt, inv.editRevision || 0, inv.status, inv.lifecycleV1?.id || null]);
}

// Carries the exact predecessor of an explicit local lifecycle change. Used
// only by the staged server; receipt numbers and invoice IDs stay unchanged.
function invoiceLifecycle(inv, kind) {
  return { id:String(nextId()), predecessor:inv.lifecycleV1?.id || null, fromStatus:inv.status, kind };
}

function invoiceAuditSnapshot(inv) {
  const { lines, status, subtotal, discount, tax, total, paid, remaining, dueDate } = inv;
  return { lines, status, subtotal, discount, tax, total, paid, remaining, dueDate };
}

// Cancel an invoice: reverse stock and balances only after manager approval.
export async function cancelInvoice(invoiceId, actor, expectedRevision, reason, approval) {
  let userName;
  const snapshot = await db.invoices.get(invoiceId);
  const result = await db.transaction('rw',
    [db.invoices, db.items, db.customers, db.suppliers, db.stockMoves, db.auditLog, db.accounts, db.journalEntries, db.syncQueue, db.users, db.settings],
    async () => {
      const inv = await db.invoices.get(invoiceId);
      if (!inv || inv.status !== 'active' || !['sale', 'purchase'].includes(inv.type)) throw new Error('الفاتورة غير متاحة للإلغاء أو تغيّرت بالفعل.');
      const verified = await invoiceManagerApproval({ inv, action: 'cancel', actor, expectedRevision, reason, approval });
      actor = verified.actor; userName = actor.name;
      if (inv.type === 'sale' && (await linkedReturns(inv.id)).length) {
        throw new Error('الفاتورة عليها مرتجع مربوط بيها، مينفعش تتلغي.');
      }
      const b = inv.branchId || DEFAULT_BRANCH_ID;
      for (const line of inv.lines) {
        if (line.itemId == null) continue; // non-stock line (e.g. labor/service)
        const item = await db.items.get(line.itemId);
        if (!item) continue;
        const qBase = line.qty * (line.factor || 1);
        const stocks = { ...(item.stocks || {}) };
        const delta = inv.type ==='sale' ? qBase : -qBase;
        stocks[b] = Number(stocks[b] || 0) + delta;
        const branchUpdatedAt = { ...(item.branchUpdatedAt || {}), [b]: nowISO() };
        await db.items.update(line.itemId, { stocks, branchUpdatedAt });
        await db.stockMoves.add({
          itemId: line.itemId,
          itemName: line.name,
          qty: qBase,
          branchId: b,
          direction: inv.type ==='sale' ?'in' :'out',
          refType:'cancel',
          refId: invoiceId,
          refNumber: inv.number,
          createdAt: nowISO(),
        });
      }
      if (inv.remaining > 0 && inv.partyId) {
        if (inv.type ==='sale') {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, { balance: (c.balance || 0) - inv.remaining });
        } else {
          const s = await db.suppliers.get(inv.partyId);
          if (s) await db.suppliers.update(inv.partyId, { balance: (s.balance || 0) - inv.remaining });
        }
      }
      // reverse loyalty: remove earned points, restore redeemed points
      if (inv.type ==='sale' && inv.partyId) {
        const pts = inv.total >= 100 ? Math.floor(inv.total / 100) : 0;
        const redeemed = Math.max(0, Math.floor(inv.pointsRedeemed || 0));
        if (pts > 0 || redeemed > 0) {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, {
            points: Math.max(0, (c.points || 0) - pts + redeemed),
            totalSpent: Math.max(0, (c.totalSpent || 0) - inv.total),
          });
        }
      }
      await db.invoices.update(invoiceId, {
        status:'cancelled',
        lifecycleV1:invoiceLifecycle(inv, 'cancel'),
        cancelledAt: nowISO(),
        cancelledBy: userName,
      });
      const cancelled = await db.invoices.get(invoiceId);
      await logAudit('cancel','invoice', invoiceId, {
        userId: actor.id, userName, branchId: b,
        extra: { number: inv.number, type: inv.type, reason: verified.reason, approval: verified.approval, before: invoiceAuditSnapshot(inv), after: invoiceAuditSnapshot(cancelled) },
      });
      // reverse the original posting
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: today(), description:`إلغاء فاتورة ${inv.number}`,
        refType:'cancel', refId: invoiceId, refNumber: inv.number, branchId: b,
        lines: reverseJournalLines(invoiceJournalLines(inv)), accounts, userName,
      });
      await queueSync('invoices','cancel', { ...cancelled, reviewBefore:invoiceAuditSnapshot(inv), reviewReason: verified.reason, reviewApproval:verified.approval, reviewActor:{ id:actor.id, name:actor.name } });
    }
  );
  if (snapshot && snapshot.status !=='cancelled') {
    import('./notify').then((m) => m.notifyEvent({
      action:'cancel',
      title:`إلغاء فاتورة ${snapshot.number}`,
      body:`تم إلغاء فاتورة ${snapshot.type ==='sale' ?'بيع' :'شراء'} رقم ${snapshot.number} بإجمالي ${snapshot.total} ج.م — بواسطة ${userName ||'—'}.`,
    })).catch(() => {});
  }
  return result;
}

// Restore a cancelled invoice: re-apply its original stock & balance effect.
export async function restoreInvoice(invoiceId, actor, expectedRevision, reason, approval) {
  let userName;
  const snapshot = await db.invoices.get(invoiceId);
  const result = await db.transaction('rw',
    [db.invoices, db.items, db.customers, db.suppliers, db.stockMoves, db.auditLog, db.accounts, db.journalEntries, db.syncQueue, db.users, db.settings],
    async () => {
      const inv = await db.invoices.get(invoiceId);
      if (!inv || inv.status !== 'cancelled' || !['sale', 'purchase'].includes(inv.type)) throw new Error('الفاتورة غير متاحة للاسترجاع أو تغيّرت بالفعل.');
      const verified = await invoiceManagerApproval({ inv, action: 'restore', actor, expectedRevision, reason, approval });
      actor = verified.actor; userName = actor.name;
      const b = inv.branchId || DEFAULT_BRANCH_ID;
      for (const line of inv.lines) {
        if (line.itemId == null) continue; // non-stock line (e.g. labor/service)
        const item = await db.items.get(line.itemId);
        if (!item) continue;
        const qBase = line.qty * (line.factor || 1);
        const stocks = { ...(item.stocks || {}) };
        // original effect: sale removes stock, purchase adds it
        stocks[b] = Number(stocks[b] || 0) + (inv.type ==='sale' ? -qBase : qBase);
        await db.items.update(line.itemId, { stocks });
        await db.stockMoves.add({
          itemId: line.itemId, itemName: line.name, qty: qBase, branchId: b,
          direction: inv.type ==='sale' ?'out' :'in',
          refType: inv.type, refId: invoiceId, refNumber: inv.number, createdAt: nowISO(),
        });
      }
      if (inv.remaining > 0 && inv.partyId) {
        if (inv.type ==='sale') {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, { balance: (c.balance || 0) + inv.remaining });
        } else {
          const s = await db.suppliers.get(inv.partyId);
          if (s) await db.suppliers.update(inv.partyId, { balance: (s.balance || 0) + inv.remaining });
        }
      }
      // re-apply loyalty: re-earn points, re-deduct redeemed points
      if (inv.type ==='sale' && inv.partyId) {
        const pts = inv.total >= 100 ? Math.floor(inv.total / 100) : 0;
        const redeemed = Math.max(0, Math.floor(inv.pointsRedeemed || 0));
        if (pts > 0 || redeemed > 0) {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, {
            points: Math.max(0, (c.points || 0) + pts - redeemed),
            totalSpent: (c.totalSpent || 0) + inv.total,
          });
        }
      }
      await db.invoices.update(invoiceId, { status:'active', lifecycleV1:invoiceLifecycle(inv, 'restore'), cancelledAt: null, cancelledBy: null, restoredAt: nowISO(), restoredBy: userName });
      const restored = await db.invoices.get(invoiceId);
      await logAudit('restore','invoice', invoiceId, { userId: actor.id, userName, branchId: b, extra: { number: inv.number, type: inv.type, reason: verified.reason, approval: verified.approval, before: invoiceAuditSnapshot(inv), after: invoiceAuditSnapshot(restored) } });
      // re-apply the original posting
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: today(), description:`استرجاع فاتورة ${inv.number}`,
        refType:'restore', refId: invoiceId, refNumber: inv.number, branchId: b,
        lines: invoiceJournalLines(inv), accounts, userName,
      });
      await queueSync('invoices','restore', { ...restored, reviewBefore: invoiceAuditSnapshot(inv), reviewReason: verified.reason, reviewApproval: verified.approval, reviewActor:{ id:actor.id, name:actor.name } });
    }
  );
  if (snapshot && snapshot.status ==='cancelled') {
    import('./notify').then((m) => m.notifyEvent({
      action:'restore',
      title:`استرجاع فاتورة ${snapshot.number}`,
      body:`تم استرجاع فاتورة ${snapshot.type ==='sale' ?'بيع' :'شراء'} رقم ${snapshot.number} بإجمالي ${snapshot.total} ج.م — بواسطة ${userName ||'—'}.`,
    })).catch(() => {});
  }
  return result;
}

// ---------- quotations (عرض سعر) — no stock/balance effect until converted ----------
export async function saveQuote(inv) {
  return db.transaction('rw', [db.invoices, db.syncQueue], async () => {
    const dev = deviceBlock();
    const key ='kerp_inv_seq_quote';
    let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
    cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
    const number =`Q${dev}-${String(cur).padStart(5,'0')}`;
    const createdAt = nowISO();
    const doc = { ...inv, type:'quote', number, createdAt, day: dayOf(createdAt), status:'quote', branchId: inv.branchId || DEFAULT_BRANCH_ID };
    const id = await db.invoices.add(doc);
    await queueSync('invoices','add', { ...doc, id });
    return { id, number };
  });
}

// Turn a quote into a real sale invoice (applies stock & balances via saveInvoice).
export async function convertQuote(quoteId, userName, { userId = null, pricingExceptionReason = '' } = {}) {
  const q = await db.invoices.get(quoteId);
  if (!q || q.type !=='quote' || q.status ==='converted') return null;
  const res = await saveInvoice({
    type:'sale', branchId: q.branchId, partyId: q.partyId, partyName: q.partyName,
    lines: q.lines, subtotal: q.subtotal, discount: q.discount, total: q.total,
    paid: q.paid, remaining: q.remaining, profit: q.profit, userId, userName, pricingExceptionReason,
  });
  await db.invoices.update(quoteId, { status:'converted', convertedTo: res.id, convertedAt: nowISO() });
  await queueSync('invoices','update', { id: quoteId, status:'converted' });
  return res;
}

// ---------- purchase orders (طلب شراء) + landed cost ----------
// A PO is a purchase-side draft: no stock/accounting effect until converted.
export async function savePurchaseOrder(inv) {
  return db.transaction('rw', [db.invoices, db.suppliers, db.syncQueue], async () => {
    const supplier = inv.partyId ? await db.suppliers.get(inv.partyId) : null;
    if (!supplier) throw new Error('اختار موردًا لطلب الشراء.');
    const dev = deviceBlock();
    const key ='kerp_inv_seq_po';
    let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
    cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
    const number =`PO${dev}-${String(cur).padStart(5,'0')}`;
    const createdAt = nowISO();
    const doc = { ...inv, partyId: supplier.id, partyName: supplier.name, type:'po', number, createdAt, day: dayOf(createdAt), status:'po', branchId: inv.branchId || DEFAULT_BRANCH_ID };
    const id = await db.invoices.add(doc);
    await queueSync('invoices','add', { ...doc, id });
    return { id, number };
  });
}

// Convert a PO to a purchase invoice, optionally distributing extra costs
// (shipping/customs) across the lines to compute the real landed unit cost.
// allocation:'value' (by line value) |'qty' (by quantity).
export async function convertPurchaseOrder(poId, { extraCosts = 0, allocation ='value', paid, userName, supplierId }) {
  const po = await db.invoices.get(poId);
  if (!po || po.type !=='po' || po.status ==='converted') return null;
  const supplier = (po.partyId ? await db.suppliers.get(po.partyId) : null)
    || (supplierId ? await db.suppliers.get(supplierId) : null);
  if (!supplier) throw new Error('اختار موردًا قبل تحويل طلب الشراء.');
  const extra = Number(extraCosts) || 0;
  const subtotal = Number(po.subtotal) || po.lines.reduce((s, l) => s + l.qty * l.price, 0);
  const discount = Number(po.discount) || 0;
  const total = Math.max(0, subtotal - discount);
  const paidNum = paid != null ? Number(paid) : total;
  const res = await saveInvoice({
    type:'purchase', branchId: po.branchId, partyId: supplier.id, partyName: supplier.name,
    lines: po.lines, subtotal, discount, tax: 0, total,
    paid: paidNum, remaining: Math.max(0, total - paidNum), profit: 0, userId: po.userId, userName,
  });
  if (extra > 0) {
    await db.transaction('rw', [db.items, db.accounts, db.journalEntries, db.syncQueue], async () => {
      const totalQty = po.lines.reduce((s, l) => s + l.qty, 0);
      for (const l of po.lines) {
        const weight = allocation ==='qty'
          ? (totalQty > 0 ? l.qty / totalQty : 0)
          : (subtotal > 0 ? (l.qty * l.price) / subtotal : 0);
        const perUnit = l.qty > 0 ? (extra * weight) / l.qty : 0;
        const item = await db.items.get(l.itemId);
        if (item) await db.items.update(l.itemId, { costPrice: Math.round((l.price + perUnit) * 100) / 100 });
      }
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: today(), description:`تكاليف إضافية (شحن/جمارك) — ${po.number}`, refType:'landed',
        refId: res.id, refNumber: po.number, branchId: po.branchId,
        lines: [{ role:'inventory', debit: extra }, { role:'cash', credit: extra }], accounts, userName,
      });
    });
  }
  await db.invoices.update(poId, { status:'converted', partyId: supplier.id, partyName: supplier.name, convertedTo: res.id, convertedAt: nowISO(), extraCosts: extra });
  await queueSync('invoices','update', { id: poId, status:'converted' });
  return res;
}

// ---------- returns (مرتجعات) — reverse of a sale/purchase ----------
export async function saveReturn(inv) {
  return db.transaction('rw',
    [db.invoices, db.items, db.customers, db.suppliers, db.stockMoves, db.auditLog, db.accounts, db.journalEntries, db.syncQueue, db.users],
    async () => {
      const isSaleRet = inv.type ==='sale_return';
      if (isSaleRet) await assertSaleReturn(inv);
      const dev = deviceBlock();
      const key = isSaleRet ?'kerp_inv_seq_sret' :'kerp_inv_seq_pret';
      let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
      if (cur === 0) {
        try {
          const prefix = isSaleRet ? 'RS' : 'RP';
          const matchPrefix = `${prefix}${dev}-`;
          const allInvs = await db.invoices.where('type').equals(inv.type).toArray();
          for (const item of allInvs) {
            if (item.number && item.number.startsWith(matchPrefix)) {
              const num = Number(item.number.slice(matchPrefix.length)) || 0;
              if (num > cur) cur = num;
            }
          }
        } catch { /* ignore */ }
      }
      cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
      const number =`${isSaleRet ?'RS' :'RP'}${dev}-${String(cur).padStart(5,'0')}`;
      const createdAt = nowISO();
      const b = inv.branchId || DEFAULT_BRANCH_ID;
      const doc = { ...inv, number, createdAt, day: dayOf(createdAt), status:'active', branchId: b };
      const id = await db.invoices.add(doc);
      for (const line of inv.lines) {
        if (line.itemId == null) continue; // non-stock line (e.g. labor/service)
        const item = await db.items.get(line.itemId);
        if (!item) continue;
        const qBase = line.qty * (line.factor || 1);
        const stocks = { ...(item.stocks || {}) };
        // sale return: goods come back (+); purchase return: goods go out (-)
        stocks[b] = Number(stocks[b] || 0) + (isSaleRet ? qBase : -qBase);
        const branchUpdatedAt = { ...(item.branchUpdatedAt || {}), [b]: createdAt };
        await db.items.update(line.itemId, { stocks, branchUpdatedAt });
        await db.stockMoves.add({
          itemId: line.itemId, itemName: line.name, qty: qBase, branchId: b,
          direction: isSaleRet ?'in' :'out', refType: inv.type, refId: id, refNumber: number, createdAt,
        });
      }
      // credit the party's balance by the returned value
      if (inv.partyId && inv.total > 0) {
        if (isSaleRet) {
          const c = await db.customers.get(inv.partyId);
          if (c) await db.customers.update(inv.partyId, { balance: (c.balance || 0) - inv.total });
        } else {
          const s = await db.suppliers.get(inv.partyId);
          if (s) await db.suppliers.update(inv.partyId, { balance: (s.balance || 0) - inv.total });
        }
      }
      await logAudit('return', inv.type, id, { userName: inv.userName, extra: { number, total: inv.total } });
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: doc.day, description:`${isSaleRet ?'مرتجع بيع' :'مرتجع شراء'} ${number}`,
        refType:'return', refId: id, refNumber: number, branchId: b,
        lines: invoiceJournalLines({ ...inv }), accounts, userId: inv.userId, userName: inv.userName,
      });
      await queueSync('invoices','add', { ...doc, id });
      return { id, number };
    }
  );
}

// Record a payment from customer (in) or to supplier (out)
export async function recordPayment({ partyType, partyId, partyName, amount, note, userName, branchId }) {
  return db.transaction('rw', [db.payments, db.customers, db.suppliers, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const createdAt = nowISO();
    const b = branchId || DEFAULT_BRANCH_ID;
    const doc = { partyType, partyId, partyName, amount, note, userName, branchId: b, createdAt, day: dayOf(createdAt) };
    const id = await db.payments.add(doc);
    if (partyType ==='customer') {
      const c = await db.customers.get(partyId);
      if (c) await db.customers.update(partyId, { balance: (c.balance || 0) - amount });
    } else {
      const s = await db.suppliers.get(partyId);
      if (s) await db.suppliers.update(partyId, { balance: (s.balance || 0) - amount });
    }
    // double-entry: customer pays us → Dr cash / Cr AR ; we pay supplier → Dr AP / Cr cash
    const accounts = await db.accounts.toArray();
    const amt = Number(amount || 0);
    await writeJournalEntry({
      date: doc.day, description:`${partyType ==='customer' ?'تحصيل من' :'دفعة إلى'} ${partyName ||''}`.trim(),
      refType:'payment', refId: id, refNumber: null, branchId: b,
      lines: partyType ==='customer'
        ? [{ role:'cash', debit: amt }, { role:'ar', credit: amt }]
        : [{ role:'ap', debit: amt }, { role:'cash', credit: amt }],
      accounts, userName,
    });
    await queueSync('payments','add', { ...doc, id });
    return id;
  });
}

// Record an expense and post it to accounting (Dr expense / Cr cash) atomically.
export async function recordExpense(doc) {
  return db.transaction('rw', [db.expenses, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const createdAt = doc.createdAt || nowISO();
    const full = { ...doc, createdAt, day: doc.day || today(), branchId: doc.branchId || DEFAULT_BRANCH_ID };
    const id = await db.expenses.add(full);
    const accounts = await db.accounts.toArray();
    const amt = Number(full.amount || 0);
    await writeJournalEntry({
      date: full.day, description:`مصروف: ${full.description || full.category ||''}`.trim(),
      refType:'expense', refId: id, refNumber: null, branchId: full.branchId,
      lines: [{ role:'expense', debit: amt }, { role:'cash', credit: amt }],
      accounts, userName: full.userName,
    });
    await queueSync('expenses','add', { ...full, id });
    return id;
  });
}

// ---------- expenses: edit / delete keep the books in step ----------
const expenseTables = () => [db.expenses, db.recurringExpenses, db.accounts, db.journalEntries, db.syncQueue];
const cents = (n) => Math.round(n * 100) / 100;

// Cancel whatever an expense currently has in the ledger by posting the opposite
// of its net effect (history is kept, nothing is erased). Returns false when the
// expense was never posted. MUST run inside an expenseTables() transaction.
async function reverseExpenseJournal(expense, userName) {
  const entries = (await db.journalEntries.where('refId').equals(expense.id).toArray())
    .filter((e) => e.refType === 'expense' || e.refType === 'expense_reverse');
  const net = new Map();
  for (const entry of entries) {
    for (const line of entry.lines || []) {
      net.set(line.accountId, cents((net.get(line.accountId) || 0) + (line.debit || 0) - (line.credit || 0)));
    }
  }
  const lines = [...net].filter(([, v]) => v !== 0)
    .map(([accountId, v]) => (v > 0 ? { accountId, credit: v } : { accountId, debit: -v }));
  if (!lines.length) return false;
  await writeJournalEntry({
    date: expense.day, description: `عكس قيد مصروف: ${expense.description || expense.category || ''}`.trim(),
    refType: 'expense_reverse', refId: expense.id, branchId: expense.branchId,
    lines, accounts: await db.accounts.toArray(), userName,
  });
  return true;
}

export async function updateExpense(id, changes, userName) {
  return db.transaction('rw', expenseTables(), async () => {
    const before = await db.expenses.get(id);
    if (!before) return false;
    const after = { ...before, ...changes, id };
    const moneyChanged = ['amount', 'day', 'branchId'].some((k) => before[k] !== after[k]);
    // Expenses that were never posted stay unposted.
    if (moneyChanged && await reverseExpenseJournal(before, userName)) {
      const amt = Number(after.amount || 0);
      await writeJournalEntry({
        date: after.day, description: `مصروف: ${after.description || after.category || ''}`.trim(),
        refType: 'expense', refId: id, branchId: after.branchId,
        lines: [{ role: 'expense', debit: amt }, { role: 'cash', credit: amt }],
        accounts: await db.accounts.toArray(), userName,
      });
    }
    await db.expenses.put({ ...after, updatedAt: nowISO() });
    await queueSync('expenses', 'update', await db.expenses.get(id));
    return true;
  });
}

export async function deleteExpense(id, userName) {
  return db.transaction('rw', expenseTables(), async () => {
    const before = await db.expenses.get(id);
    if (!before) return false;
    await reverseExpenseJournal(before, userName);
    await db.expenses.delete(id);
    await queueSync('expenses', 'delete', { id });
    // Remember the month so the recurring template does not post it again.
    const rec = before.recurringId ? await db.recurringExpenses.get(before.recurringId) : null;
    if (rec) {
      const skippedMonths = [...new Set([...(rec.skippedMonths || []), before.day.slice(0, 7)])];
      await saveRecurring(rec.id, { skippedMonths });
    }
    return true;
  });
}

// ---------- recurring expenses ----------
// Always sync the WHOLE template: the cloud row is replaced, not merged.
async function saveRecurring(id, changes) {
  await db.recurringExpenses.update(id, changes);
  await queueSync('recurringExpenses', 'update', await db.recurringExpenses.get(id));
}

const dueDate = (ym, dayOfMonth) => `${ym}-${String(dayOfMonth).padStart(2, '0')}`;

function monthsFrom(startDay, endYM) {
  let [y, m] = startDay.split('-').map(Number);
  const out = [];
  for (;;) {
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    if (ym > endYM) return out;
    out.push(ym);
    m++;
    if (m > 12) { m = 1; y++; }
  }
}

// Post every due month of one active template. The check and the insert share one
// transaction, so two overlapping runs cannot post the same month twice.
async function postOneRecurring(id, todayStr) {
  return db.transaction('rw', expenseTables(), async () => {
    const rec = await db.recurringExpenses.get(id);
    if (!rec || rec.status !== 'active') return;
    const posted = await db.expenses.where('recurringId').equals(id).toArray();
    const done = new Set([...posted.map((e) => e.day.slice(0, 7)), ...(rec.skippedMonths || [])]);
    let count = posted.length;

    for (const ym of monthsFrom(rec.startDate, todayStr.slice(0, 7))) {
      const due = dueDate(ym, rec.dayOfMonth);
      if (due > todayStr) break;
      if (rec.endDate && ym > rec.endDate.slice(0, 7)) break;
      if (rec.maxOccurrences && count >= rec.maxOccurrences) break;
      if (due < rec.startDate || done.has(ym)) continue;
      await recordExpense({
        day: due, category: rec.category, description: rec.name, amount: rec.amount,
        userName: 'تلقائي', recurringId: id, branchId: rec.branchId,
      });
      count++;
    }

    const finished =
      (rec.maxOccurrences && count >= rec.maxOccurrences) ||
      (rec.endDate && todayStr.slice(0, 7) > rec.endDate.slice(0, 7));
    if (finished) await saveRecurring(id, { status: 'completed' });
  });
}

export async function postRecurringExpenses(todayStr = today()) {
  const active = await db.recurringExpenses.where('status').equals('active').toArray();
  for (const rec of active) await postOneRecurring(rec.id, todayStr);
}

// Months that fell due while the template was not running: mark them skipped so
// resuming does not charge them retroactively. A month due today is still charged.
function missedMonths(rec, todayStr) {
  const since = dayOf(rec.pausedAt || rec.updatedAt || todayStr);
  const missed = monthsFrom(since, todayStr.slice(0, 7)).filter((ym) => {
    const due = dueDate(ym, rec.dayOfMonth);
    return due >= since && due < todayStr;
  });
  return [...new Set([...(rec.skippedMonths || []), ...missed])];
}

export async function toggleRecurring(id, todayStr = today()) {
  const rec = await db.recurringExpenses.get(id);
  if (!rec || rec.status === 'completed') return;
  if (rec.status === 'active') {
    await postOneRecurring(id, todayStr); // charge what is already owed first
    return db.transaction('rw', expenseTables(), async () => {
      const fresh = await db.recurringExpenses.get(id);
      if (fresh.status === 'active') await saveRecurring(id, { status: 'paused', pausedAt: nowISO() });
    });
  }
  await db.transaction('rw', expenseTables(), async () => {
    await saveRecurring(id, { status: 'active', pausedAt: null, skippedMonths: missedMonths(rec, todayStr) });
  });
  await postOneRecurring(id, todayStr);
}

// Create or edit a template. Editing never un-pauses it; a completed one only
// comes back if its new limits leave something to pay, without back-charging.
export async function saveRecurringExpense(fields, todayStr = today()) {
  const { id, ...values } = fields;
  const savedId = await db.transaction('rw', expenseTables(), async () => {
    if (!id) {
      const doc = { ...values, status: 'active', createdAt: nowISO() };
      const newId = await db.recurringExpenses.add(doc);
      await queueSync('recurringExpenses', 'add', await db.recurringExpenses.get(newId));
      return newId;
    }
    const before = await db.recurringExpenses.get(id);
    if (!before) return null;
    const changes = { ...values };
    delete changes.branchId; // a template stays in the branch it was created in
    if (before.status === 'completed') {
      const count = await db.expenses.where('recurringId').equals(id).count();
      const hasLeft =
        (!values.maxOccurrences || count < values.maxOccurrences) &&
        (!values.endDate || values.endDate.slice(0, 7) >= todayStr.slice(0, 7));
      if (hasLeft) Object.assign(changes, { status: 'active', skippedMonths: missedMonths(before, todayStr) });
    }
    await saveRecurring(id, changes);
    return id;
  });
  if (savedId) await postOneRecurring(savedId, todayStr);
  return savedId;
}

export async function postSalaryExpense({ employeeId, employeeName, month, amount, day, description, userName, branchId }) {
  const amt = Math.round((Number(amount) || 0) * 100) / 100;
  if (amt <= 0) return { ok: false, reason: 'amount' };
  return db.transaction('rw', [db.expenses, db.payslips, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const paid = await db.payslips.where('employeeId').equals(employeeId)
      .filter((p) => p.month === month && (!p.status || p.status === 'posted')).first();
    if (paid) return { ok: false, reason: 'payslip' };
    const all = await db.expenses.toArray();
    const existing = findSalaryPosting(all, employeeId, month, employeeName);
    const accounts = await db.accounts.toArray();
    const b = branchId || DEFAULT_BRANCH_ID;
    // Same ledger account as Payroll; fall back if it was never seeded.
    const role = accounts.some((x) => x.role === 'salaries') ? 'salaries' : 'expense';
    if (!existing) {
      const full = {
        day: day || today(), category: 'رواتب', description, amount: amt,
        salaryEmployeeId: employeeId, salaryMonth: month,
        userName, branchId: b, createdAt: nowISO(),
      };
      const id = await db.expenses.add(full);
      await writeJournalEntry({
        date: full.day, description: `مصروف: ${description}`.trim(),
        refType: 'expense', refId: id, refNumber: null, branchId: b,
        lines: [{ role, debit: amt }, { role: 'cash', credit: amt }],
        accounts, userName,
      });
      await queueSync('expenses', 'add', { ...full, id });
      return { ok: true, created: true, id, amount: amt };
    }
    const patch = {
      day: day || existing.day, category: 'رواتب', description, amount: amt,
      salaryEmployeeId: employeeId, salaryMonth: month, userName,
    };
    await db.expenses.update(existing.id, patch);
    const diff = Math.round((amt - (Number(existing.amount) || 0)) * 100) / 100;
    if (diff !== 0) {
      await writeJournalEntry({
        date: patch.day, description: `تعديل ترحيل مرتب: ${description}`.trim(),
        refType: 'expense', refId: existing.id, refNumber: null, branchId: existing.branchId || b,
        lines: diff > 0
          ? [{ role, debit: diff }, { role: 'cash', credit: diff }]
          : [{ role: 'cash', debit: -diff }, { role, credit: -diff }],
        accounts, userName,
      });
    }
    await queueSync('expenses', 'update', { ...existing, ...patch });
    return { ok: true, created: false, id: existing.id, amount: amt };
  });
}

// ---------- installments (تقسيط) ----------
// Build a monthly schedule over`total − downPayment` across`count` installments.
export async function createInstallmentPlan({ customerId, customerName, invoiceId, invoiceNumber, total, downPayment = 0, count, startDate, branchId, userName }) {
  const t = Number(total) || 0, dp = Number(downPayment) || 0, n = Math.max(1, Number(count) || 1);
  const financed = Math.max(0, Math.round((t - dp) * 100) / 100);
  const per = Math.floor((financed / n) * 100) / 100;
  const start = startDate || today();
  const [sy, sm, sd] = start.split('-').map(Number);
  const installments = [];
  let allocated = 0;
  for (let i = 0; i < n; i++) {
    const d = new Date(sy, (sm - 1) + i, sd || 1);
    const amount = i === n - 1 ? Math.round((financed - allocated) * 100) / 100 : per;
    allocated = Math.round((allocated + amount) * 100) / 100;
    installments.push({ no: i + 1, dueDate: d.toISOString().slice(0, 10), amount, paidAmount: 0, status:'due' });
  }
  return db.transaction('rw', [db.installmentPlans, db.syncQueue], async () => {
    const doc = {
      customerId, customerName, invoiceId: invoiceId || null, invoiceNumber: invoiceNumber || null,
      total: t, downPayment: dp, financed, count: n, startDate: start,
      branchId: branchId || DEFAULT_BRANCH_ID, installments, status:'active', createdAt: nowISO(), userName,
    };
    const id = await db.installmentPlans.add(doc);
    await queueSync('installmentPlans','add', { ...doc, id });
    return { id };
  });
}

// Pay one installment: records a customer payment (balance + ledger) and marks
// the installment paid/partial — all in one transaction.
export async function payInstallment({ planId, no, amount, note, userName, branchId }) {
  return db.transaction('rw',
    [db.installmentPlans, db.payments, db.customers, db.suppliers, db.accounts, db.journalEntries, db.syncQueue],
    async () => {
      const plan = await db.installmentPlans.get(planId);
      if (!plan) return null;
      const insts = plan.installments.map((x) => ({ ...x }));
      const inst = insts.find((x) => x.no === no);
      if (!inst) return null;
      const due = Math.round((inst.amount - (inst.paidAmount || 0)) * 100) / 100;
      const pay = Math.min(Number(amount) || 0, due);
      if (pay <= 0) return null;
      // nested recordPayment — its table scope is a subset, so it joins this tx
      await recordPayment({ partyType:'customer', partyId: plan.customerId, partyName: plan.customerName, amount: pay, note: note ||`قسط #${no}`, userName, branchId: branchId || plan.branchId });
      inst.paidAmount = Math.round(((inst.paidAmount || 0) + pay) * 100) / 100;
      inst.status = inst.paidAmount >= inst.amount - 0.01 ?'paid' :'partial';
      const allPaid = insts.every((x) => x.status ==='paid');
      const status = allPaid ?'completed' :'active';
      await db.installmentPlans.update(planId, { installments: insts, status });
      await queueSync('installmentPlans','update', { id: planId, installments: insts, status });
      return { pay };
    }
  );
}

// ---------- CRM ----------
// Convert a lead into a real customer (once), marking the lead won.
export async function convertLead(leadId) {
  return db.transaction('rw', [db.leads, db.customers, db.syncQueue], async () => {
    const lead = await db.leads.get(leadId);
    if (!lead) return null;
    if (lead.customerId) return lead.customerId;
    const cdoc = { name: lead.name, phone: lead.phone ||'', address: lead.company ||'', balance: 0, points: 0, totalSpent: 0, creditLimit: 0, createdAt: nowISO() };
    const cid = await db.customers.add(cdoc);
    await queueSync('customers','add', { ...cdoc, id: cid });
    await db.leads.update(leadId, { status:'won', stage:'won', customerId: cid });
    await queueSync('leads','update', { id: leadId, status:'won', stage:'won', customerId: cid });
    return cid;
  });
}

// ---------- coupons ----------
// Validate a coupon code against an order total; returns the computed discount.
export async function validateCoupon(code, total) {
  const key = String(code ||'').trim().toLowerCase();
  if (!key) return { ok: false, reason:'أدخل كود الكوبون' };
  const c = (await db.coupons.toArray()).find((x) => (x.code ||'').toLowerCase() === key);
  if (!c) return { ok: false, reason:'كوبون غير موجود' };
  if (c.active === false) return { ok: false, reason:'الكوبون غير مفعّل' };
  if (c.expiry && c.expiry < today()) return { ok: false, reason:'انتهت صلاحية الكوبون' };
  if (c.maxUses && (c.uses || 0) >= c.maxUses) return { ok: false, reason:'تم استهلاك الكوبون بالكامل' };
  if (c.minTotal && Number(total) < c.minTotal) return { ok: false, reason:`الحد الأدنى للفاتورة ${c.minTotal}` };
  const t = Number(total) || 0;
  const discount = c.type ==='percent'
    ? Math.round(t * (Number(c.value) || 0)) / 100
    : Math.min(Number(c.value) || 0, t);
  return { ok: true, discount, coupon: c };
}

export async function redeemCoupon(couponId, invoiceId) {
  if (couponId == null || invoiceId == null) return false;
  return db.transaction('rw', [db.coupons, db.invoices, db.syncQueue], async () => {
    const invoice = await db.invoices.get(invoiceId);
    if (!invoice) return false;
    if (invoice.couponRedeemed) return true;
    if (invoice.couponId != null && String(invoice.couponId) !== String(couponId)) return false;
    const coupon = await db.coupons.get(couponId);
    if (!coupon) return false;
    const uses = (coupon.uses || 0) + 1;
    const couponRedeemedAt = nowISO();
    await db.coupons.update(couponId, { uses });
    await db.invoices.update(invoiceId, { couponId, couponRedeemed: true, couponRedeemedAt });
    await queueSync('coupons', 'update', { id: couponId, uses });
    await queueSync('invoices', 'update', { id: invoiceId, couponId, couponRedeemed: true, couponRedeemedAt });
    return true;
  });
}

// ---------- fixed assets & depreciation (straight-line) ----------
const monthKey = (iso) => (iso || nowISO()).slice(0, 7);
export const assetMonthlyDep = (a) => {
  const base = Math.max(0, (Number(a.cost) || 0) - (Number(a.salvage) || 0));
  const months = Math.max(1, (Number(a.usefulYears) || 1) * 12);
  return Math.round((base / months) * 100) / 100;
};
export const assetBookValue = (a) => Math.round(((Number(a.cost) || 0) - (Number(a.accumulatedDep) || 0)) * 100) / 100;

export async function createAsset({ name, category, cost, salvage = 0, usefulYears, purchaseDate, branchId, recordPurchase, cashRole ='cash', userName }) {
  return db.transaction('rw', [db.assets, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const doc = {
      name: (name ||'').trim(), category: category ||'', cost: Number(cost) || 0, salvage: Number(salvage) || 0,
      usefulYears: Number(usefulYears) || 1, purchaseDate: purchaseDate || today(), method:'straight',
      accumulatedDep: 0, lastDepMonth: null, status:'active', branchId: branchId || DEFAULT_BRANCH_ID, createdAt: nowISO(),
    };
    const id = await db.assets.add(doc);
    await queueSync('assets','add', { ...doc, id });
    if (recordPurchase && doc.cost > 0) {
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: doc.purchaseDate, description:`شراء أصل: ${doc.name}`, refType:'asset_buy', refId: id,
        branchId: doc.branchId, lines: [{ role:'fixedAsset', debit: doc.cost }, { role: cashRole, credit: doc.cost }], accounts, userName,
      });
    }
    return { id };
  });
}

// Post one month's depreciation for every active asset that hasn't been
// depreciated in the given month yet (Dr depreciation expense / Cr accum. dep).
export async function runDepreciation(month, userName) {
  const mk = month || monthKey();
  return db.transaction('rw', [db.assets, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const accounts = await db.accounts.toArray();
    const assets = await db.assets.where('status').equals('active').toArray();
    let count = 0, total = 0;
    for (const a of assets) {
      if (a.lastDepMonth === mk) continue;
      const base = Math.max(0, (Number(a.cost) || 0) - (Number(a.salvage) || 0));
      const remaining = Math.round((base - (Number(a.accumulatedDep) || 0)) * 100) / 100;
      if (remaining <= 0) { await db.assets.update(a.id, { lastDepMonth: mk }); continue; }
      const dep = Math.min(assetMonthlyDep(a), remaining);
      if (dep <= 0) continue;
      await writeJournalEntry({
        date:`${mk}-28`, description:`إهلاك ${mk}: ${a.name}`, refType:'depreciation', refId: a.id,
        branchId: a.branchId, lines: [{ role:'depExpense', debit: dep }, { role:'accumDep', credit: dep }], accounts, userName,
      });
      await db.assets.update(a.id, { accumulatedDep: Math.round(((Number(a.accumulatedDep) || 0) + dep) * 100) / 100, lastDepMonth: mk });
      await queueSync('assets','update', { id: a.id });
      count++; total = Math.round((total + dep) * 100) / 100;
    }
    return { count, total, month: mk };
  });
}

// Dispose an asset: remove cost + accumulated dep, receive disposalValue in cash,
// route the difference to depreciation expense (loss debit / gain credit).
export async function disposeAsset(assetId, disposalValue, userName) {
  return db.transaction('rw', [db.assets, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const a = await db.assets.get(assetId);
    if (!a || a.status ==='disposed') return null;
    const dv = Number(disposalValue) || 0;
    const cost = Number(a.cost) || 0, accum = Number(a.accumulatedDep) || 0;
    const book = cost - accum;
    const diff = book - dv; // >0 loss, <0 gain
    const lines = [
      { role:'cash', debit: dv },
      { role:'accumDep', debit: accum },
      { role:'fixedAsset', credit: cost },
    ];
    if (diff > 0) lines.push({ role:'depExpense', debit: diff });
    else if (diff < 0) lines.push({ role:'depExpense', credit: -diff });
    const accounts = await db.accounts.toArray();
    await writeJournalEntry({ date: today(), description:`استبعاد أصل: ${a.name}`, refType:'asset_dispose', refId: assetId, branchId: a.branchId, lines, accounts, userName });
    await db.assets.update(assetId, { status:'disposed', disposedDate: today(), disposalValue: dv });
    await queueSync('assets','update', { id: assetId, status:'disposed' });
    return { book, diff };
  });
}

// ---------- payroll ----------
// Create & pay one payslip: net = basic + allowances + overtime + commission
// − deductions − advances, posting Dr salaries / Cr cash|bank.
export async function runPayslip({ employeeId, employeeName, month, basic = 0, allowances = 0, overtime = 0, commission = 0, deductions = 0, advances = 0, cashRole ='cash', branchId, userName }) {
  const gross = (Number(basic) || 0) + (Number(allowances) || 0) + (Number(overtime) || 0) + (Number(commission) || 0);
  const net = Math.round((gross - (Number(deductions) || 0) - (Number(advances) || 0)) * 100) / 100;
  return db.transaction('rw', [db.payslips, db.expenses, db.accounts, db.journalEntries, db.syncQueue], async () => {
    if (findSalaryPosting(await db.expenses.toArray(), employeeId, month, employeeName)) {
      throw new Error('المرتب ده مُرحّل للمصروفات من صفحة الموظف، مينفعش يتصرف تاني.');
    }
    const earlier = await db.payslips.where('employeeId').equals(employeeId)
      .filter((p) => p.month === month && (!p.status || p.status === 'posted')).first();
    if (earlier) throw new Error('المرتب ده اتصرف قبل كده.');
    const doc = {
      employeeId, employeeName, month, basic: Number(basic) || 0, allowances: Number(allowances) || 0,
      overtime: Number(overtime) || 0, commission: Number(commission) || 0, deductions: Number(deductions) || 0,
      advances: Number(advances) || 0, net, branchId: branchId || DEFAULT_BRANCH_ID, cashRole, status:'posted',
      createdAt: nowISO(), day: today(), userName,
    };
    const id = await db.payslips.add(doc);
    if (net > 0) {
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({
        date: doc.day, description:`راتب ${month}: ${employeeName}`, refType:'payroll', refId: id,
        branchId: doc.branchId, lines: [{ role:'salaries', debit: net }, { role: cashRole, credit: net }], accounts, userName,
      });
    }
    await queueSync('payslips','add', { ...doc, id });
    return { id, net };
  });
}

// ---------- inventory adjustments & write-offs ----------
// Set an item's counted quantity at a branch; the difference posts a stock move
// and an accounting entry against the inventory-adjustment account.
export async function adjustStock({ itemId, branchId, countedQty, note, userName }) {
  return db.transaction('rw', [db.items, db.stockMoves, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const b = branchId || DEFAULT_BRANCH_ID;
    const item = await db.items.get(itemId);
    if (!item) return null;
    const cur = Number((item.stocks && item.stocks[b]) || 0);
    const counted = Number(countedQty) || 0;
    const diff = Math.round((counted - cur) * 100) / 100;
    if (diff === 0) return { diff: 0 };
    const stocks = { ...(item.stocks || {}) };
    stocks[b] = counted;
    await db.items.update(itemId, { stocks });
    const createdAt = nowISO();
    await db.stockMoves.add({ itemId, itemName: item.name, qty: Math.abs(diff), branchId: b, direction: diff > 0 ?'in' :'out', refType:'adjust', refNumber: note ||'جرد', createdAt });
    const value = Math.round(Math.abs(diff) * (Number(item.costPrice) || 0) * 100) / 100;
    if (value > 0) {
      const accounts = await db.accounts.toArray();
      const lines = diff > 0
        ? [{ role:'inventory', debit: value }, { role:'invAdjust', credit: value }] // surplus
        : [{ role:'invAdjust', debit: value }, { role:'inventory', credit: value }]; // shortage
      await writeJournalEntry({ date: dayOf(createdAt), description:`تسوية جرد: ${item.name}`, refType:'adjust', refId: itemId, branchId: b, lines, accounts, userName });
    }
    await queueSync('items','update', { id: itemId, stocks });
    return { diff, value };
  });
}

// Write off damaged/spoiled stock: reduce qty and expense it.
export async function writeOffStock({ itemId, branchId, qty, reason, userName }) {
  return db.transaction('rw', [db.items, db.stockMoves, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const b = branchId || DEFAULT_BRANCH_ID;
    const q = Number(qty) || 0;
    if (q <= 0) return null;
    const item = await db.items.get(itemId);
    if (!item) return null;
    const stocks = { ...(item.stocks || {}) };
    stocks[b] = Number(stocks[b] || 0) - q;
    await db.items.update(itemId, { stocks });
    const createdAt = nowISO();
    await db.stockMoves.add({ itemId, itemName: item.name, qty: q, branchId: b, direction:'out', refType:'damage', refNumber: reason ||'تالف', createdAt });
    const value = Math.round(q * (Number(item.costPrice) || 0) * 100) / 100;
    if (value > 0) {
      const accounts = await db.accounts.toArray();
      await writeJournalEntry({ date: dayOf(createdAt), description:`تالف/هالك: ${item.name}${reason ?' —' + reason :''}`, refType:'damage', refId: itemId, branchId: b, lines: [{ role:'invAdjust', debit: value }, { role:'inventory', credit: value }], accounts, userName });
    }
    await queueSync('items','update', { id: itemId, stocks });
    return { qty: q, value };
  });
}

// ---------- sales reps ----------
// Log a rep visit; if it collected money and recordCollection is set, also
// record a real customer payment (balance + ledger).
export async function addRepVisit(v) {
  return db.transaction('rw', [db.repVisits, db.payments, db.customers, db.suppliers, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const doc = {
      repName: v.repName ||'', customerId: v.customerId || null, customerName: v.customerName ||'',
      date: v.date || today(), purpose: v.purpose ||'visit', result: v.result ||'',
      orderAmount: Number(v.orderAmount) || 0, collectedAmount: Number(v.collectedAmount) || 0, notes: v.notes ||'',
      day: v.date || today(), branchId: v.branchId || DEFAULT_BRANCH_ID, createdAt: nowISO(),
    };
    const id = await db.repVisits.add(doc);
    if (v.recordCollection && doc.collectedAmount > 0 && doc.customerId) {
      await recordPayment({ partyType:'customer', partyId: doc.customerId, partyName: doc.customerName, amount: doc.collectedAmount, note:`تحصيل مندوب: ${doc.repName}`, userName: doc.repName, branchId: doc.branchId });
    }
    await queueSync('repVisits','add', { ...doc, id });
    return { id };
  });
}

// ---------- maintenance / work orders ----------
export async function createWorkOrder(wo) {
  return db.transaction('rw', [db.workOrders, db.syncQueue], async () => {
    const dev = deviceBlock();
    const key ='kerp_wo_seq';
    let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
    cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
    const number =`WO${dev}-${String(cur).padStart(5,'0')}`;
    const ts = nowISO();
    const doc = {
      ...wo, number, status: wo.status ||'received', parts: wo.parts || [],
      laborCost: Number(wo.laborCost) || 0, createdAt: ts, day: today(),
      branchId: wo.branchId || DEFAULT_BRANCH_ID,
      trackToken: wo.trackToken || genToken(),
      stamps: { [wo.status ||'received']: ts },
    };
    const id = await db.workOrders.add(doc);
    await queueSync('workOrders','add', { ...doc, id });
    return { id, number };
  });
}

// Turn a work order into a sale invoice: parts (consume stock + COGS) plus a
// non-stock labor line. Reuses saveInvoice so accounting/stock/tax all apply.
export async function invoiceWorkOrder(woId, { paid, userName, branchId, userId = null, pricingExceptionReason = '' }) {
  const wo = await db.workOrders.get(woId);
  if (!wo || wo.invoiceId) return null;
  const parts = (wo.parts || []).map((p) => ({ itemId: p.itemId, name: p.name, code: p.code ||'', qty: Number(p.qty) || 0, price: Number(p.price) || 0, cost: Number(p.cost) || 0, factor: 1 }));
  const labor = Number(wo.laborCost) || 0;
  const lines = [...parts];
  if (labor > 0) lines.push({ itemId: null, name:'أجر الصيانة / العمالة', code:'', qty: 1, price: labor, cost: 0, factor: 1 });
  const subtotal = lines.reduce((s, l) => s + l.qty * l.price, 0);
  const total = subtotal;
  const paidNum = paid != null ? Number(paid) : total;
  const res = await saveInvoice({
    type:'sale', branchId: branchId || wo.branchId, partyId: wo.customerId || null, partyName: wo.customerName || null,
    lines, subtotal, discount: 0, tax: 0, total, paid: paidNum, remaining: Math.max(0, total - paidNum),
    profit: lines.reduce((s, l) => s + l.qty * (l.price - l.cost), 0), userId, userName, pricingExceptionReason,
  });
  await db.workOrders.update(woId, { status:'delivered', invoiceId: res.id, invoiceNumber: res.number, deliveredDate: today(), total, paid: paidNum });
  await queueSync('workOrders','update', { id: woId, status:'delivered', invoiceId: res.id });
  return res;
}

// ---------- projects ----------
export async function createProject({ name, customerId, customerName, budget = 0, startDate, endDate, notes, branchId, userName }) {
  return db.transaction('rw', [db.projects, db.syncQueue], async () => {
    const doc = {
      name: (name ||'').trim(), customerId: customerId || null, customerName: customerName ||'',
      budget: Number(budget) || 0, startDate: startDate || today(), endDate: endDate || null, notes: notes ||'',
      status:'active', tasks: [], entries: [], branchId: branchId || DEFAULT_BRANCH_ID, createdAt: nowISO(), userName,
    };
    const id = await db.projects.add(doc);
    await queueSync('projects','add', { ...doc, id });
    return { id };
  });
}

// Add a cost or income entry to a project and post it to the ledger
// (cost → Dr expense / Cr cash; income → Dr cash / Cr sales).
export async function addProjectEntry({ projectId, type, amount, note, cashRole ='cash', userName }) {
  return db.transaction('rw', [db.projects, db.accounts, db.journalEntries, db.syncQueue], async () => {
    const p = await db.projects.get(projectId);
    if (!p) return null;
    const amt = Number(amount) || 0;
    if (amt <= 0) return null;
    const entry = { key:`${Date.now()}_${Math.floor(Math.random() * 1e4)}`, type, amount: amt, note: note ||'', date: today(), createdAt: nowISO() };
    const entries = [...(p.entries || []), entry];
    await db.projects.update(projectId, { entries });
    const accounts = await db.accounts.toArray();
    const lines = type ==='cost'
      ? [{ role:'expense', debit: amt }, { role: cashRole, credit: amt }]
      : [{ role: cashRole, debit: amt }, { role:'sales', credit: amt }];
    await writeJournalEntry({
      date: entry.date, description:`مشروع ${p.name}: ${type ==='cost' ?'تكلفة' :'إيراد'}${note ?' —' + note :''}`,
      refType:'project', refId: projectId, branchId: p.branchId, lines, accounts, userName,
    });
    await queueSync('projects','update', { id: projectId, entries });
    return { entry };
  });
}

// Transfer stock quantities from one branch to another (atomic).
//`lines` = [{ itemId, name, qty }]. Records two stock moves per item.
export async function transferStock({ fromBranch, toBranch, lines, userName }) {
  if (fromBranch === toBranch) throw new Error('اختر فرعين مختلفين');
  return db.transaction('rw', [db.items, db.stockMoves, db.auditLog, db.syncQueue], async () => {
    const createdAt = nowISO();
    const ref =`TRF-${deviceBlock()}-${String(Date.now()).slice(-6)}`;
    let count = 0;
    for (const line of lines) {
      const qty = Number(line.qty || 0);
      if (qty <= 0) continue;
      const item = await db.items.get(line.itemId);
      if (!item) continue;
      const stocks = { ...(item.stocks || {}) };
      stocks[fromBranch] = Number(stocks[fromBranch] || 0) - qty;
      stocks[toBranch] = Number(stocks[toBranch] || 0) + qty;
      const branchUpdatedAt = {
        ...(item.branchUpdatedAt || {}),
        [fromBranch]: createdAt,
        [toBranch]: createdAt,
      };
      await db.items.update(line.itemId, { stocks, branchUpdatedAt });
      await db.stockMoves.add({ itemId: line.itemId, itemName: line.name || item.name, qty, branchId: fromBranch, direction:'out', refType:'transfer', refNumber: ref, createdAt });
      await db.stockMoves.add({ itemId: line.itemId, itemName: line.name || item.name, qty, branchId: toBranch, direction:'in', refType:'transfer', refNumber: ref, createdAt });
      count++;
    }
    await logAudit('transfer','stock', ref, { userName, extra: { ref, fromBranch, toBranch, count } });
    await queueSync('items','transfer', { ref, fromBranch, toBranch, count });
    return { ref, count };
  });
}

// ---------- manufacturing / production ----------
// Consume raw-material`components` and produce`qty` of a finished`productId`,
// all within one branch. Adjusts per-branch stock for every item involved,
// writes stock moves, computes the finished unit cost (materials + labor + other)
// and stores it on the product, and records the run.`components` = [{ itemId, qty }].
export async function recordProduction({ branchId, productId, productName, qty, components, laborCost, otherCost, saveRecipe, userId, userName }) {
  const q = Number(qty || 0);
  if (!productId || q <= 0) throw new Error('اختر المنتج النهائي والكمية');
  const comps = (components || []).filter((c) => c.itemId && Number(c.qty) > 0);
  if (comps.length === 0) throw new Error('أضف مادة خام واحدة على الأقل');
  return db.transaction('rw', [db.items, db.stockMoves, db.productions, db.auditLog, db.syncQueue], async () => {
    const b = branchId || DEFAULT_BRANCH_ID;
    const createdAt = nowISO();
    const dev = deviceBlock();
    const key ='kerp_prod_seq';
    let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
    cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
    const number =`MFG${dev}-${String(cur).padStart(5,'0')}`;

    let materialsCost = 0;
    for (const c of comps) {
      const cq = Number(c.qty || 0);
      const item = await db.items.get(c.itemId);
      if (!item) continue;
      const stocks = { ...(item.stocks || {}) };
      stocks[b] = Number(stocks[b] || 0) - cq;
      await db.items.update(c.itemId, { stocks });
      materialsCost += cq * Number(item.costPrice || 0);
      await db.stockMoves.add({
        itemId: c.itemId, itemName: item.name, qty: cq, branchId: b,
        direction:'out', refType:'production', refId: number, refNumber: number, createdAt,
      });
    }

    const totalCost = materialsCost + Number(laborCost || 0) + Number(otherCost || 0);
    const unitCost = Math.round((totalCost / q) * 100) / 100;

    const product = await db.items.get(productId);
    if (product) {
      const stocks = { ...(product.stocks || {}) };
      stocks[b] = Number(stocks[b] || 0) + q;
      const patch = { stocks, costPrice: unitCost };
      // optionally remember the recipe on the product for next time
      if (saveRecipe) patch.bom = comps.map((c) => ({ itemId: c.itemId, qty: Number(c.qty) || 0 }));
      await db.items.update(productId, patch);
      await db.stockMoves.add({
        itemId: productId, itemName: product.name, qty: q, branchId: b,
        direction:'in', refType:'production', refId: number, refNumber: number, createdAt,
      });
    }

    const doc = {
      number, branchId: b, productId, productName: productName || (product && product.name) ||'',
      qty: q, components: comps.map((c) => ({ itemId: c.itemId, name: c.name, qty: Number(c.qty) || 0 })),
      laborCost: Number(laborCost || 0), otherCost: Number(otherCost || 0),
      materialsCost, totalCost, unitCost, userId, userName, createdAt, day: dayOf(createdAt),
    };
    const id = await db.productions.add(doc);
    await logAudit('production','production', id, { userId, userName, extra: { number, productName: doc.productName, qty: q } });
    await queueSync('productions','add', { ...doc, id });
    return { id, number, unitCost };
  });
}

// ---------- double-entry accounting ----------
// Account types and their"normal" balance side. asset/expense are debit-normal
// (balance = debits − credits); liability/equity/revenue are credit-normal.
export const ACCOUNT_TYPES = {
  asset:     { label:'أصول',        normal:'debit'  },
  liability: { label:'خصوم',        normal:'credit' },
  equity:    { label:'حقوق ملكية',  normal:'credit' },
  revenue:   { label:'إيرادات',     normal:'credit' },
  expense:   { label:'مصروفات',     normal:'debit'  },
};

// Default chart of accounts, seeded once.`role` marks the"system" accounts the
// auto-posting engine targets (resolved by role so renames/re-codes don't break it).
// System accounts use FIXED ids (like DEFAULT_BRANCH_ID) so every device agrees
// on them and a concurrent double-seed (React StrictMode / racing callers) hits a
// ConstraintError on the duplicate id instead of creating a second set.
const DEFAULT_ACCOUNTS = [
  { id: 1,  code:'1100', name:'الصندوق (النقدية)',        type:'asset',     role:'cash', cashbox: true, cbType:'cash' },
  { id: 2,  code:'1200', name:'البنك',                    type:'asset',     role:'bank', cashbox: true, cbType:'bank' },
  { id: 3,  code:'1300', name:'العملاء (المدينون)',       type:'asset',     role:'ar' },
  { id: 4,  code:'1400', name:'المخزون',                  type:'asset',     role:'inventory' },
  { id: 5,  code:'2100', name:'الموردون (الدائنون)',      type:'liability', role:'ap' },
  { id: 6,  code:'2200', name:'ضريبة القيمة المضافة',     type:'liability', role:'vat' },
  { id: 7,  code:'3100', name:'رأس المال',                type:'equity',    role:'capital' },
  { id: 8,  code:'3200', name:'الأرباح المحتجزة',         type:'equity',    role:'retained' },
  { id: 9,  code:'4100', name:'إيرادات المبيعات',         type:'revenue',   role:'sales' },
  { id: 10, code:'5100', name:'تكلفة البضاعة المباعة',    type:'expense',   role:'cogs' },
  { id: 11, code:'5200', name:'مصروفات تشغيلية',          type:'expense',   role:'expense' },
  { id: 12, code:'5300', name:'الخصومات الممنوحة',        type:'expense',   role:'discount' },
];

export async function ensureChartOfAccounts() {
  if (await db.accounts.count() > 0) return;
  const iso = nowISO();
  for (const a of DEFAULT_ACCOUNTS) {
    // explicit id → the creating hook leaves it; a racing duplicate is ignored
    try { await db.accounts.add({ ...a, parentId: null, isGroup: false, system: true, createdAt: iso }); }
    catch (e) { if (e.name !=='ConstraintError') throw e; }
  }
}

// Extra system accounts the later modules need (added by role if missing, fixed ids).
const ASSET_ACCOUNTS = [
  { id: 15, code:'1500', name:'الأصول الثابتة',       type:'asset',     role:'fixedAsset' },
  { id: 16, code:'1600', name:'مجمع إهلاك الأصول',    type:'liability', role:'accumDep' },
  { id: 17, code:'5400', name:'مصروف الإهلاك',        type:'expense',   role:'depExpense' },
  { id: 18, code:'5500', name:'الرواتب والأجور',      type:'expense',   role:'salaries' },
  { id: 19, code:'5600', name:'تسويات وتوالف المخزون', type:'expense',  role:'invAdjust' },
];
export async function ensureAssetAccounts() {
  const iso = nowISO();
  for (const a of ASSET_ACCOUNTS) {
    const exists = await db.accounts.where('role').equals(a.role).first();
    if (exists) continue;
    try { await db.accounts.add({ ...a, parentId: null, isGroup: false, system: true, createdAt: iso }); }
    catch (e) { if (e.name !=='ConstraintError') throw e; }
  }
}

// Core writer — MUST run inside a transaction whose scope includes
// db.journalEntries and db.syncQueue.`accounts` is the pre-read accounts array.
//`lines` = [{ role|accountId, debit, credit }]. Skips silently (returns null)
// if it can't resolve ≥2 lines or the entry doesn't balance — never throws, so a
// business operation is never rolled back just because posting couldn't complete.
async function writeJournalEntry({ date, description, refType, refId, refNumber, branchId, lines, accounts, userId, userName }) {
  const byRole = {};
  for (const a of accounts) if (a.role) byRole[a.role] = a;
  const resolved = [];
  for (const l of (lines || [])) {
    const a = l.accountId ? accounts.find((x) => x.id === l.accountId) : byRole[l.role];
    if (!a) continue;
    const debit = Math.round(Number(l.debit || 0) * 100) / 100;
    const credit = Math.round(Number(l.credit || 0) * 100) / 100;
    if (!debit && !credit) continue;
    resolved.push({ accountId: a.id, code: a.code, name: a.name, debit, credit });
  }
  if (resolved.length < 2) return null;
  const totalDebit = Math.round(resolved.reduce((s, l) => s + l.debit, 0) * 100) / 100;
  const totalCredit = Math.round(resolved.reduce((s, l) => s + l.credit, 0) * 100) / 100;
  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    console.warn('[accounting] unbalanced entry skipped', refType, refId, totalDebit, totalCredit);
    return null;
  }
  const dev = deviceBlock();
  const key ='kerp_jv_seq';
  let cur = 0; try { cur = Number(localStorage.getItem(key)) || 0; } catch { /* ignore */ }
  cur += 1; try { localStorage.setItem(key, String(cur)); } catch { /* ignore */ }
  const number =`JV${dev}-${String(cur).padStart(5,'0')}`;
  const day = date || today();
  const doc = {
    number, date: day, day, description: description ||'', refType: refType ||'manual',
    refId: refId ?? null, refNumber: refNumber ?? null, branchId: branchId || DEFAULT_BRANCH_ID,
    lines: resolved, totalDebit, totalCredit, userId: userId || null, userName: userName || null,
    createdAt: nowISO(), status:'posted',
  };
  const id = await db.journalEntries.add(doc);
  await queueSync('journalEntries','add', { ...doc, id });
  return { id, number };
}

// The journal lines an invoice-type document generates (double-entry).
//`inv.total` is the grand total INCLUDING tax;`inv.tax` is the VAT amount, so
// the taxable-goods value (revenue / inventory) is the net = total − tax.
function invoiceJournalLines(inv) {
  const total = Number(inv.total || 0), paid = Number(inv.paid || 0);
  const remaining = Number(inv.remaining || 0), discount = Number(inv.discount || 0);
  const subtotal = Number(inv.subtotal || 0), tax = Number(inv.tax || 0);
  const cogs = Math.round((inv.lines || []).reduce((s, l) => s + Number(l.qty || 0) * Number(l.cost || 0), 0) * 100) / 100;
  const hasParty = !!inv.partyId;
  if (inv.type ==='sale') {
    const lines = [
      { role:'cash', debit: paid },
      { role:'ar', debit: remaining },
      { role:'discount', debit: discount },
      { role:'sales', credit: subtotal },
      { role:'vat', credit: tax }, // VAT collected on behalf of the tax authority
    ];
    if (cogs > 0) { lines.push({ role:'cogs', debit: cogs }, { role:'inventory', credit: cogs }); }
    return lines;
  }
  if (inv.type ==='purchase') {
    return [
      { role:'inventory', debit: total - tax }, // goods at net cost
      { role:'vat', debit: tax },               // recoverable input VAT
      { role:'cash', credit: paid },
      { role:'ap', credit: remaining },
    ];
  }
  if (inv.type ==='sale_return') {
    const lines = [
      { role:'sales', debit: total - tax },
      { role:'vat', debit: tax },
      { role: hasParty ?'ar' :'cash', credit: total },
    ];
    if (cogs > 0) { lines.push({ role:'inventory', debit: cogs }, { role:'cogs', credit: cogs }); }
    return lines;
  }
  if (inv.type ==='purchase_return') {
    return [
      { role: hasParty ?'ap' :'cash', debit: total },
      { role:'inventory', credit: total - tax },
      { role:'vat', credit: tax },
    ];
  }
  return [];
}
const reverseJournalLines = (lines) => lines.map((l) => ({ ...l, debit: l.credit || 0, credit: l.debit || 0 }));

// Public: post a manual (or standalone) journal entry in its own transaction.
export async function postJournal(args) {
  return db.transaction('rw', [db.accounts, db.journalEntries, db.syncQueue], async () => {
    const accounts = await db.accounts.toArray();
    return writeJournalEntry({ ...args, accounts });
  });
}

// ---------- treasury: cashboxes & banks ----------
// A cashbox/bank IS a chart-of-accounts asset account flagged`cashbox: true`,
// so its balance is exactly its ledger balance — one source of truth, no drift.
// Backfill flags on the seeded cash/bank accounts for databases created before this.
export async function ensureCashboxes() {
  const cash = await db.accounts.where('role').equals('cash').first();
  if (cash && !cash.cashbox) await db.accounts.update(cash.id, { cashbox: true, cbType:'cash' });
  const bank = await db.accounts.where('role').equals('bank').first();
  if (bank && !bank.cashbox) await db.accounts.update(bank.id, { cashbox: true, cbType:'bank' });
}

function nextAssetCode(accounts) {
  const nums = accounts
    .filter((a) => /^\d+$/.test(a.code)).map((a) => Number(a.code))
    .filter((n) => n >= 1100 && n < 2000);
  return String((nums.length ? Math.max(...nums) : 1400) + 10);
}

// Create a new cashbox/bank (an asset account); an opening balance posts
// Dr cashbox / Cr capital.
export async function createCashbox({ name, cbType ='cash', openingBalance = 0, branchId, userName }) {
  return db.transaction('rw', [db.accounts, db.journalEntries, db.syncQueue], async () => {
    const accounts = await db.accounts.toArray();
    const code = nextAssetCode(accounts);
    const doc = { code, name: (name ||'').trim(), type:'asset', role: null, cashbox: true, cbType, parentId: null, isGroup: false, system: false, createdAt: nowISO() };
    const id = await db.accounts.add(doc);
    await queueSync('accounts','add', { ...doc, id });
    const opening = Number(openingBalance || 0);
    if (opening > 0) {
      const capital = accounts.find((a) => a.role ==='capital');
      await writeJournalEntry({
        date: today(), description:`رصيد افتتاحي — ${doc.name}`, refType:'opening', refId: id,
        branchId: branchId || DEFAULT_BRANCH_ID,
        lines: [{ accountId: id, debit: opening }, capital && { accountId: capital.id, credit: opening }].filter(Boolean),
        accounts: [...accounts, { ...doc, id }], userName,
      });
    }
    return { id, code };
  });
}

// Cash receipt (Dr cashbox / Cr counter) or payment (Dr counter / Cr cashbox).
export async function postCashMovement({ cashboxId, direction, counterAccountId, amount, description, day, branchId, userName }) {
  const amt = Number(amount || 0);
  if (amt <= 0) throw new Error('أدخل مبلغاً صحيحاً');
  if (!counterAccountId) throw new Error('اختر الحساب المقابل');
  const lines = direction ==='in'
    ? [{ accountId: Number(cashboxId), debit: amt }, { accountId: Number(counterAccountId), credit: amt }]
    : [{ accountId: Number(counterAccountId), debit: amt }, { accountId: Number(cashboxId), credit: amt }];
  return postJournal({
    date: day || today(), description: description || (direction ==='in' ?'سند قبض' :'سند صرف'),
    refType: direction ==='in' ?'receipt' :'payment', branchId, lines, userName,
  });
}

// Transfer between two cashboxes (Dr destination / Cr source).
export async function postCashTransfer({ fromId, toId, amount, description, day, branchId, userName }) {
  const amt = Number(amount || 0);
  if (amt <= 0) throw new Error('أدخل مبلغاً صحيحاً');
  if (Number(fromId) === Number(toId)) throw new Error('اختر خزينتين مختلفتين');
  return postJournal({
    date: day || today(), description: description ||'تحويل بين الخزائن', refType:'cash_transfer', branchId,
    lines: [{ accountId: Number(toId), debit: amt }, { accountId: Number(fromId), credit: amt }], userName,
  });
}

// Balance of a single account across a set of journal-entry docs (natural sign
// for the account's type: debit-normal → debits − credits, credit-normal flipped).
export function accountBalance(account, entries) {
  let debit = 0, credit = 0;
  for (const e of entries) {
    for (const l of (e.lines || [])) {
      if (l.accountId === account.id) { debit += Number(l.debit || 0); credit += Number(l.credit || 0); }
    }
  }
  const net = debit - credit;
  return (ACCOUNT_TYPES[account.type]?.normal ==='credit') ? -net : net;
}

// ---------- demo data ----------
export async function loadDemoData() {
  const items = [
    { code:'SCR-A10', barcode:'6221001001', name:'شاشة سامسونج A10', brand:'Samsung', category:'شاشات', costPrice: 320, salePrice: 420, minStock: 3, stock: 12 },
    { code:'SCR-IP11', barcode:'6221001002', name:'شاشة ايفون 11 OLED', brand:'Apple', category:'شاشات', costPrice: 950, salePrice: 1250, minStock: 2, stock: 5 },
    { code:'BAT-OPA54', barcode:'6221001003', name:'بطارية اوبو A54', brand:'Oppo', category:'بطاريات', costPrice: 110, salePrice: 170, minStock: 5, stock: 20 },
    { code:'BAT-RN10', barcode:'6221001004', name:'بطارية ريدمي نوت 10', brand:'Xiaomi', category:'بطاريات', costPrice: 95, salePrice: 150, minStock: 5, stock: 4 },
    { code:'FLX-SHN', barcode:'6221001005', name:'فلاتة شحن سامسونج A12', brand:'Samsung', category:'فلات', costPrice: 25, salePrice: 50, minStock: 10, stock: 35 },
    { code:'GLS-9D', barcode:'6221001006', name:'اسكرينة 9D حماية', brand:'عام', category:'اكسسوارات', costPrice: 8, salePrice: 25, minStock: 20, stock: 150 },
    { code:'CBL-TYPC', barcode:'6221001007', name:'كابل Type-C اصلي', brand:'عام', category:'اكسسوارات', costPrice: 18, salePrice: 40, minStock: 15, stock: 60 },
    { code:'TCH-OPA15', barcode:'6221001008', name:'تاتش اوبو A15', brand:'Oppo', category:'شاشات', costPrice: 140, salePrice: 200, minStock: 3, stock: 2 },
  ];
  const customers = [
    { name:'محل النور للموبايلات', phone:'01001234567', address:'المنيا - شارع الحسيني', balance: 0 },
    { name:'عيد ابو سعد', phone:'01112345678', address:'بني مزار', balance: 0 },
    { name:'محل الامانة', phone:'01223456789', address:'مغاغة - السوق', balance: 0 },
  ];
  const suppliers = [
    { name:'شركة التوحيد لقطع الغيار', phone:'01099887766', balance: 0 },
    { name:'مكتب الصين للاستيراد', phone:'01155443322', balance: 0 },
  ];
  await db.transaction('rw', [db.items, db.customers, db.suppliers, db.branches], async () => {
    await ensureDefaultBranch();
    for (const it of items) {
      const { stock, ...rest } = it;
      await db.items.add({ ...rest, stocks: { [DEFAULT_BRANCH_ID]: stock }, createdAt: nowISO() });
    }
    for (const c of customers) await db.customers.add({ ...c, createdAt: nowISO() });
    for (const s of suppliers) await db.suppliers.add({ ...s, createdAt: nowISO() });
  });
}

// ---------- clear all business data (start fresh) ----------
// Wipes every business/transaction table on THIS device but KEEPS users,
// settings (sector/plan/custom fields/etc.), branches and the chart of accounts,
// so login and the shop's configuration stay intact. Local only — if cloud sync
// is enabled, a later pull can restore cloud rows.
const CLEARABLE_TABLES = ['items','customers','suppliers','invoices','payments','stockMoves','expenses','recurringExpenses','employees','empRecords','deliveries','requests','productions','installmentPlans','leads','priceLists','coupons','assets','payslips','projects','workOrders','repVisits','cashCloses','auditLog','journalEntries','lines','transactions','profiles','syncQueue','syncConflicts','fieldRoutes','fieldSettlements',
];
// ---------- opening balances (adoption: starting figures from before the app) ----------
// Idempotent & editable: each party stores its last`openingBalance`; re-saving posts
// only the delta, so running it twice never double-counts. Customer opening debt →
// Dr AR / Cr capital; supplier opening payable → Dr capital / Cr AP (reversed if lowered).
export async function setPartyOpening({ partyType, partyId, amount, userName }) {
  amount = Number(amount) || 0;
  const isCust = partyType ==='customer';
  const table = isCust ? db.customers : db.suppliers;
  return db.transaction('rw', [db.customers, db.suppliers, db.journalEntries, db.accounts, db.auditLog, db.syncQueue], async () => {
    const p = await table.get(partyId);
    if (!p) return;
    const prev = Number(p.openingBalance || 0);
    const delta = amount - prev;
    if (delta === 0) return;
    const newBalance = (p.balance || 0) + delta;
    await table.update(partyId, { balance: newBalance, openingBalance: amount });
    const amt = Math.abs(delta);
    const inc = delta > 0;
    const lines = isCust
      ? (inc ? [{ role:'ar', debit: amt }, { role:'capital', credit: amt }]
             : [{ role:'capital', debit: amt }, { role:'ar', credit: amt }])
      : (inc ? [{ role:'capital', debit: amt }, { role:'ap', credit: amt }]
             : [{ role:'ap', debit: amt }, { role:'capital', credit: amt }]);
    const accounts = await db.accounts.toArray();
    await writeJournalEntry({
      date: today(), description:`رصيد افتتاحي — ${p.name}`,
      refType:'opening', refId: partyId, branchId: DEFAULT_BRANCH_ID,
      lines, accounts, userName,
    });
    await logAudit('opening', isCust ?'customer' :'supplier', partyId, { userName, extra:`رصيد افتتاحي ${amount}` });
    await queueSync(isCust ?'customers' :'suppliers','update', { id: partyId, balance: newBalance, openingBalance: amount });
  });
}

// Post the opening inventory value (Dr inventory / Cr capital). Stores the posted
// total in`openingInventoryValue`; re-running posts only the difference.
export async function postOpeningInventory({ value, userName }) {
  value = Number(value) || 0;
  return db.transaction('rw', [db.settings, db.journalEntries, db.accounts, db.auditLog, db.syncQueue], async () => {
    const prev = Number(await getSetting('openingInventoryValue', 0)) || 0;
    const delta = value - prev;
    if (delta === 0) return;
    const amt = Math.abs(delta);
    const inc = delta > 0;
    const lines = inc
      ? [{ role:'inventory', debit: amt }, { role:'capital', credit: amt }]
      : [{ role:'capital', debit: amt }, { role:'inventory', credit: amt }];
    const accounts = await db.accounts.toArray();
    await writeJournalEntry({
      date: today(), description:'رصيد افتتاحي — المخزون',
      refType:'opening', refId:'inventory', branchId: DEFAULT_BRANCH_ID,
      lines, accounts, userName,
    });
    await setSetting('openingInventoryValue', value);
    await logAudit('opening','inventory', 0, { userName, extra:`قيمة مخزون افتتاحية ${value}` });
  });
}

export async function clearBusinessData() {
  for (const t of CLEARABLE_TABLES) {
    try { if (db[t]) await db[t].clear(); } catch { /* table may not exist */ }
  }
  // reset per-device invoice numbering so it restarts clean
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('kerp_inv_seq_')) localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
}
