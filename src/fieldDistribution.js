import { db, today, nowISO, stockOf, queueSync, logAudit, saveCashClose, computeDayCash, transferStock } from './db';
import { cloudConfigured } from './supabase';
import { checkFieldCredit, cleanPhone, coordinate, toCents, routeStops } from './fieldRules';

export const FIELD_TEST = import.meta.env.VITE_FIELD_TEST === '1' && !cloudConfigured;
const txt = (v, max = 140) => String(v ?? '').trim().slice(0, max);
const dateOk = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today();
const repKey = (branchId, day) => branchId + ':' + day;
const checkAdmin = async userId => {
  const user = userId && await db.users.get(userId);
  if (!user || user.role !== 'admin') throw new Error('هذه العملية متاحة للمدير فقط.');
  if (!FIELD_TEST) throw new Error('وحدة التوزيع متاحة في النسخة التجريبية المعزولة فقط.');
  return user;
};
const activeRep = async id => {
  const branch = await db.branches.get(id);
  if (!branch?.fieldEmployeeId || branch.status !== 'active') throw new Error('اختار عهدة مندوب نشطة.');
  return branch;
};

export async function openFieldWarehouse({ userId, employeeId }) {
  return db.transaction('rw', [db.users, db.branches, db.employees, db.auditLog, db.syncQueue], async () => {
    const user = await checkAdmin(userId);
    const employee = await db.employees.get(employeeId);
    if (!employee || employee.status === 'inactive' || employee.status === 'deleted') throw new Error('اختار مندوبًا نشطًا.');
    const existing = await db.branches.filter(b => b.fieldEmployeeId === employeeId).first();
    if (existing) {
      if (existing.status !== 'active') throw new Error('عهدة المندوب موقوفة. راجع إدارة الفروع.');
      return existing.id;
    }
    const doc = { name:'عهدة ' + employee.name, fieldEmployeeId:employeeId, status:'active', createdAt:nowISO() };
    const id = await db.branches.add(doc);
    await logAudit('fieldWarehouse', 'branches', id, { userName:user.name, extra:{ employeeId } });
    await queueSync('branches', 'add', { ...doc, id });
    return id;
  });
}

export async function moveFieldStock({ userId, fieldBranch, depotBranch, itemId, qty, returning }) {
  return db.transaction('rw', [db.users, db.branches, db.items, db.stockMoves, db.auditLog, db.syncQueue], async () => {
    const user = await checkAdmin(userId);
    await activeRep(fieldBranch);
    const depot = await db.branches.get(depotBranch);
    if (!depot || depot.fieldEmployeeId || depot.status !== 'active') throw new Error('اختار مخزنًا نشطًا.');
    const from = returning ? fieldBranch : depotBranch;
    const to = returning ? depotBranch : fieldBranch;
    const item = await db.items.get(itemId);
    const units = Number(qty);
    if (!item || !Number.isSafeInteger(units) || units <= 0 || units > stockOf(item, from)) {
      throw new Error('دخل عدد وحدات صحيح ومايزدش عن رصيد المخزن المصدر.');
    }
    const result = await transferStock({ fromBranch:from, toBranch:to, lines:[{ itemId, qty:units }], userName:user.name });
    return result;
  });
}

export async function saveFieldLead({ userId, branchId, name, phone, area, lat, lon }) {
  return db.transaction('rw', [db.users, db.branches, db.leads, db.customers, db.syncQueue], async () => {
    const user = await checkAdmin(userId);
    await activeRep(branchId);
    const label = txt(name);
    const locality = txt(area);
    const normalized = cleanPhone(phone);
    const point = coordinate(lat, lon);
    if (!label || !locality) throw new Error('اكتب اسم المحل والمنطقة.');
    if ((txt(lat) || txt(lon)) && !point) throw new Error('راجع إحداثيات المحل أو سيب الخانتين فاضيين.');
    if (txt(phone) && (normalized.length < 7 || normalized.length > 15)) throw new Error('راجع رقم التليفون.');
    const match = row => (normalized && cleanPhone(row.phone) === normalized) ||
      (txt(row.name) === label && txt(row.area || row.company || row.address) === locality);
    if (await db.leads.filter(match).first() || await db.customers.filter(match).first()) {
      throw new Error('المحل موجود بالفعل في العملاء أو العملاء المحتملين.');
    }
    const doc = { name:label, phone:normalized, company:locality, area:locality, point,
      branchId, stage:'new', status:'open', source:'جولة ميدانية', ownerName:user.name, createdAt:nowISO() };
    const id = await db.leads.add(doc);
    await queueSync('leads', 'add', { ...doc, id });
    return id;
  });
}

export async function saveFieldRoute({ userId, branchId, day, stops, origin }) {
  if (!dateOk(day) || !Array.isArray(stops) || stops.length < 1 || stops.length > 30) throw new Error('اختار يومًا ومن محطة إلى 30 محطة.');
  return db.transaction('rw', [db.users, db.branches, db.customers, db.leads, db.fieldRoutes], async () => {
    const user = await checkAdmin(userId);
    await activeRep(branchId);
    const key = repKey(branchId, day);
    const prior = await db.fieldRoutes.get(key);
    const visits = await Promise.all([...new Set(stops)].map(async entry => {
      const [type, id] = String(entry).split(':');
      const numeric = Number(id);
      const row = type === 'c' ? await db.customers.get(numeric) : type === 'l' ? await db.leads.get(numeric) : null;
      if (!row || (type === 'l' && (row.branchId !== branchId || row.status !== 'open'))) {
        throw new Error('في محطة مش متاحة لعهدة المندوب.');
      }
      return prior?.stops.find(s => s.key === entry && s.result) ||
        { key:entry, name:row.name, address:row.area || row.address || row.company || '', point:coordinate(...(Array.isArray(row.point) ? row.point : [])) };
    }));
    const point = coordinate(...(Array.isArray(origin) ? origin : []));
    const done = (prior?.stops || []).filter(s => s.result);
    await db.fieldRoutes.put({ key, day, branchId, by:user.name, updatedAt:nowISO(),
      stops:[...done, ...routeStops(visits.filter(s => !s.result), point)] });
  });
}

export async function completeFieldVisit({ userId, branchId, day, stop, result, fix, note }) {
  return db.transaction('rw', [db.users, db.branches, db.fieldRoutes], async () => {
    const user = await checkAdmin(userId);
    await activeRep(branchId);
    const route = await db.fieldRoutes.get(repKey(branchId, day));
    const visit = route?.stops.find(s => s.key === stop);
    if (!visit || visit.result || !['visited', 'closed', 'followup', 'order'].includes(result)) throw new Error('الزيارة مش متاحة للتسجيل.');
    const point = coordinate(fix?.latitude, fix?.longitude);
    const accuracy = Number(fix?.accuracy);
    visit.result = result;
    visit.doneAt = nowISO();
    visit.doneBy = user.name;
    visit.note = txt(note, 300);
    visit.fix = point && Number.isFinite(accuracy) && accuracy >= 0 ? { point, accuracy } : null;
    await db.fieldRoutes.put(route);
  });
}

export async function fieldDay(branchId, day) {
  const cash = await computeDayCash(day, branchId);
  const [items, invoices, payments, expenses, moves] = await Promise.all([
    db.items.toArray(),
    db.invoices.where('day').equals(day).filter(r => r.branchId === branchId).toArray(),
    db.payments.where('day').equals(day).filter(r => r.branchId === branchId).toArray(),
    db.expenses.where('day').equals(day).filter(r => r.branchId === branchId).toArray(),
    db.stockMoves.where('branchId').equals(branchId).filter(r => r.createdAt?.startsWith(day)).toArray(),
  ]);
  const credit = invoices.filter(i => i.status === 'active' && i.type === 'sale').reduce((s, i) => s + toCents(i.remaining), 0) / 100;
  const touched = new Set(moves.map(m => m.itemId));
  const stock = items.map(i => ({ id:i.id, name:i.name, qty:stockOf(i, branchId) })).filter(i => i.qty !== 0 || touched.has(i.id)).sort((a,b) => a.id - b.id);
  const activity = [invoices, payments, expenses, moves].map(rows => rows.map(x => [x.id, x.updatedAt || x.createdAt, x.status, x.paid, x.remaining, x.amount, x.qty]));
  return { cash, credit, stock, fingerprint:JSON.stringify([activity, stock.map(i => [i.id,i.qty])]) };
}

const fieldTables = () => [db.users, db.branches, db.fieldSettlements, db.items, db.invoices, db.payments, db.expenses, db.stockMoves, db.cashCloses, db.auditLog, db.syncQueue];
export async function submitFieldDay({ userId, branchId, day, opening, counted, handover, counts }) {
  if (day !== today()) throw new Error('الجرد الفعلي متاح ليوم التشغيل الحالي فقط.');
  const amounts = [opening, counted, handover];
  if (amounts.some(x => x == null || String(x).trim() === '' || !Number.isFinite(Number(x)) || Number(x) < 0) || toCents(handover) > toCents(counted)) {
    throw new Error('اكتب رصيد أول اليوم والكاش المعدود والمورّد. المورّد مايزدش عن المعدود.');
  }
  return db.transaction('rw', fieldTables(), async () => {
    const user = await checkAdmin(userId);
    await activeRep(branchId);
    const snapshot = await fieldDay(branchId, day);
    const key = repKey(branchId, day);
    const prior = await db.fieldSettlements.get(key);
    if (prior?.reviewedAt) throw new Error('اليومية اتراجعت بالفعل.');
    if (prior?.fingerprint === snapshot.fingerprint) throw new Error('اليومية محفوظة بالفعل لنفس السجلات.');
    if (snapshot.cash.existing) throw new Error('اليومية لها تقفيل كاش موجود. راجعه قبل تسجيل تقفيل جديد.');
    const inventory = snapshot.stock.map(i => {
      const quantity = counts?.[i.id];
      if (quantity == null || String(quantity).trim() === '' || !Number.isSafeInteger(Number(quantity)) || Number(quantity) < 0) {
        throw new Error('اكتب الجرد الفعلي لكل صنف في العهدة.');
      }
      return { ...i, counted:Number(quantity), difference:Number(quantity) - i.qty };
    });
    const expected = toCents(opening) + toCents(snapshot.cash.cashIn) - toCents(snapshot.cash.cashOut);
    const doc = { key, day, branchId, opening:toCents(opening), counted:toCents(counted), handover:toCents(handover),
      expected, difference:toCents(counted) - expected, inventory, credit:snapshot.credit,
      fingerprint:snapshot.fingerprint, createdAt:nowISO(), submittedBy:user.name };
    await db.fieldSettlements.put(doc);
    await logAudit('fieldSettlement','fieldSettlements',key, { userName:user.name, extra:{ expected, difference:doc.difference, handover:doc.handover } });
    return doc;
  });
}

export async function reviewFieldDay({ userId, branchId, day, note }) {
  return db.transaction('rw', fieldTables(), async () => {
    const user = await checkAdmin(userId);
    await activeRep(branchId);
    const key = repKey(branchId, day);
    const row = await db.fieldSettlements.get(key);
    if (!row || row.reviewedAt) throw new Error('اليومية مش متاحة للمراجعة.');
    if ((row.difference || row.inventory.some(i => i.difference)) && !txt(note)) throw new Error('اكتب سبب فرق الكاش أو الجرد قبل الاعتماد.');
    const fresh = await fieldDay(branchId, day);
    if (row.fingerprint !== fresh.fingerprint || fresh.cash.existing) throw new Error('ظهرت حركة جديدة أو تقفيل آخر؛ ماينفعش اعتماد الأرقام القديمة.');
    // Record a close, not a payment. Handover is reconciliation metadata only.
    const closingId = await saveCashClose({ day, branchId, opening:row.opening / 100,
      counted:(row.counted - row.handover) / 100, expected:(row.expected - row.handover) / 100,
      note:'تقفيل المندوب بعد التوريد: ' + txt(note, 260), userName:user.name });
    await db.fieldSettlements.update(key, { closingId, reviewedAt:nowISO(), reviewedBy:user.name, note:txt(note, 260) });
  });
}
