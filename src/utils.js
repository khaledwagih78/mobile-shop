export const fmt = (n) =>
  Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

export const money = (n) =>`${fmt(n)} ج.م`;

export const fmtDate = (iso) => {
  if (!iso) return'';
  const d = new Date(iso);
  return d.toLocaleDateString('ar-EG', { year:'numeric', month:'2-digit', day:'2-digit' }) +'' + d.toLocaleTimeString('ar-EG', { hour:'2-digit', minute:'2-digit' });
};

export const fmtDay = (day) => {
  if (!day) return'';
  return new Date(day +'T00:00:00').toLocaleDateString('ar-EG', {
    weekday:'long', year:'numeric', month:'long', day:'numeric',
  });
};

export const monthOf = (day) => (day ||'').slice(0, 7); // YYYY-MM

// WhatsApp helpers: Egyptian 01xxxxxxxxx -> 201xxxxxxxxx
export const waPhone = (phone) => {
  let p = String(phone ||'').replace(/\D/g,'');
  if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('0') && p.length === 11) p ='2' + p;
  return p;
};
export const waLink = (phone, text) => {
  const p = waPhone(phone);
  const t = encodeURIComponent(text);
  return p ?`https://wa.me/${p}?text=${t}` :`https://wa.me/?text=${t}`;
};
export const marginPct = (cost, sale) => (cost > 0 ? Math.round(((sale - cost) / cost) * 100) : 0);

// Unguessable public token (e.g. repair tracking links): 12 chars of [a-z0-9] ≈ 36^12.
export const genToken = (len = 12) => {
  const cs ='abcdefghijklmnopqrstuvwxyz0123456789';
  let out ='';
  try {
    const a = new Uint32Array(len); crypto.getRandomValues(a);
    for (let i = 0; i < len; i++) out += cs[a[i] % cs.length];
  } catch {
    for (let i = 0; i < len; i++) out += cs[Math.floor(Math.random() * cs.length)];
  }
  return out;
};

// ---------- WhatsApp message templates (editable in Settings) ----------
// Stored as plain-text settings; {الاسم}/{المبلغ}/{المحل}/{الهاتف} are filled per recipient.
export const WA_TPL_DEFAULTS = {
  debt:'السلام عليكم أ/ {الاسم}\nتذكير ودّي: إجمالي المستحق {المبلغ}.\nنرجو التكرم بالسداد في أقرب وقت.\nمع تحيات {المحل}',
  promo:'السلام عليكم أ/ {الاسم} 🌟\nعرض خاص من {المحل}!\n\n(اكتب تفاصيل العرض هنا)\n\nفي انتظار زيارتكم.\nللاستفسار: {الهاتف}',
  invoiceFooter:'شكراً لتعاملكم معنا',
};

// The placeholders a user can drop into a template, with human labels.
export const WA_TPL_VARS = [
  { key:'{الاسم}', desc:'اسم العميل' },
  { key:'{المبلغ}', desc:'المبلغ المستحق' },
  { key:'{المحل}', desc:'اسم المحل' },
  { key:'{الهاتف}', desc:'هاتف المحل' },
];

// Fill a template with a recipient's values. amount is pre-formatted text.
export const renderWaTpl = (tpl, { name ='', amount ='', shop ='', phone ='' } = {}) =>
  String(tpl ||'')
    .split('{الاسم}').join(name)
    .split('{المبلغ}').join(amount)
    .split('{المحل}').join(shop)
    .split('{الهاتف}').join(phone);

// Generate a unique 13-digit numeric barcode (valid EAN-13 checksum;'2' = in-store).
export const genBarcode = () => {
  let d ='2' + Date.now().toString().slice(-9);
  while (d.length < 12) d += Math.floor(Math.random() * 10);
  d = d.slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (+d[i]) * (i % 2 === 0 ? 1 : 3);
  return d + ((10 - (sum % 10)) % 10);
};
export const normAr = (s) => (s ||'')
  .replace(/[ً-ْٰ]/g,'')
  .replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه').replace(/ـ/g,'')
  .replace(/\s+/g,'').trim().toLowerCase();

// ---------- smart invoice import: line matching ----------
// Score how well a free-text line matches an item, then pick the best.
// Handles model numbers ("شاشة 530"), token overlap, code/barcode, brand.
export function matchItem(text, items) {
  const raw = String(text ||'');
  const q = normAr(raw);
  if (!q || !items || !items.length) return null;
  const qTokens = q.split('').filter((x) => x.length >= 2);
  const qNums = raw.match(/\d+/g) || [];
  let best = null, bestScore = 0;
  for (const it of items) {
    const name = normAr(it.name);
    const hay = (name +'' + normAr(it.brand ||'') +'' + normAr(it.category ||'')).split('').filter(Boolean);
    let score = 0;
    let overlap = 0;
    for (const tkn of qTokens) if (hay.includes(tkn)) overlap++;
    if (qTokens.length) score += overlap / qTokens.length;
    if (name && (name.includes(q) || q.includes(name))) score += 0.5;
    const itNums = (String(it.name).match(/\d+/g) || []).concat(String(it.code ||'').match(/\d+/g) || []);
    for (const n of qNums) if (itNums.includes(n)) score += 0.6;
    if (it.code && q.includes(normAr(it.code))) score += 1;
    if (it.barcode && raw.includes(it.barcode)) score += 1.5;
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return best ? { item: best, score: Math.round(bestScore * 100) / 100 } : null;
}

// Parse pasted/free text into invoice rows. Column separators (tab / 2+ spaces /
// comma / pipe) → [name, qty, price]; otherwise the whole line is the name.
export function parseInvoiceLines(text) {
  const rows = [];
  for (const line of String(text ||'').split('\n')) {
    const l = line.trim();
    if (!l) continue;
    // Preserve explicit empty trailing fields in tabular text; a missing
    // price must not turn the preceding quantity into a selling price.
    const parts = /[\t،,|]/.test(line)
      ? line.split(/\t|،|,|\|/).map(s => s.trim())
      : l.split(/\s{2,}/).map(s => s.trim()).filter(Boolean);
    let name = l, qty = 1, price = '';
    const parsePrice = value => value != null && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : '';
    if (parts.length >= 3) { name = parts.slice(0, parts.length - 2).join(''); qty = Number(parts[parts.length - 2]) || 1; price = parsePrice(parts[parts.length - 1]); }
    else if (parts.length === 2) { name = parts[0]; price = parsePrice(parts[1]); }
    rows.push({ raw: l, name, qty, price });
  }
  return rows;
}

export const ROLES = {
  admin:'مدير النظام',
  sales:'موظف مبيعات',
  store:'أمين مخزن',
};

// permissions per role
export const can = (role, action) => {
  const map = {
    admin: ['pos','purchase','items','customers','suppliers','invoices','reports','expenses','employees','backup','users','import','insights','settings','cancelInvoice','editItem','branches','transfer','voice','requests','quote','returns','sector','production','accounting','treasury','installments','crm','pricing','assets','payroll','projects','maintenance','reps','invops','reportbuilder','alerts','smart','smartimport','cashclose','opening','guide','viewCost','viewProfit','changePrice'],
    sales: ['pos','customers','invoices','requests','quote','returns','installments','crm','maintenance','reps','alerts','cashclose','guide'],
    store: ['purchase','items','suppliers','invoices','editItem','transfer','requests','returns','production','maintenance','invops','alerts','viewCost','changePrice','smartimport','guide'],
  };
  return (map[role] || []).includes(action);
};

// Fine-grained check that also honors per-user permission grants (`user.perms`),
// used for sensitive UI (viewCost / viewProfit / changePrice). Admins get all.
export const canUser = (user, action) => {
  if (!user) return false;
  if (user.role ==='admin') return true;
  if (Array.isArray(user.perms) && user.perms.includes(action)) return true;
  return can(user.role, action);
};

// The optional per-user sensitive grants exposed in the Users screen.
export const EXTRA_PERMS = [
  { key:'viewCost', label:'عرض التكلفة' },
  { key:'viewProfit', label:'عرض الربح' },
  { key:'changePrice', label:'تعديل السعر في الفاتورة' },
  { key:'sellBelowCost', label:'البيع بأقل من التكلفة' },
  { key:'deleteLine', label:'حذف بند من الفاتورة' },
  { key:'cancelInvoice', label:'إلغاء / مسح فاتورة' },
];
