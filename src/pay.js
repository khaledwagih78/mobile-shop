// ---------- Payment link + WhatsApp payment-request message ----------
// This is NOT a payment gateway. There is no automatic confirmation: the shop
// sends the customer the amount + its wallet numbers, the customer transfers
// (Vodafone Cash / InstaPay / bank) and sends back a receipt, and the shop
// records the payment by hand in the app. Keeping it pure (no DB, no network)
// mirrors src/eta.js and keeps it testable.

// Build the public pay-page link by appending ?no= & amt= to the shop's payUrl.
// Only the invoice number and amount ever go in the URL — never wallet numbers
// (a tampered link on the shop's domain must not be able to redirect money).
// Returns '' when no payUrl is set so callers can fall back to the written text.
export function payLink(payUrl, { no = '', amount } = {}) {
  const base = (payUrl || '').trim();
  if (!base) return '';
  let u;
  try {
    u = new URL(base);
  } catch {
    return base; // not an absolute URL — hand it back untouched rather than drop it
  }
  if (no) u.searchParams.set('no', String(no));
  const amt = Number(amount);
  if (Number.isFinite(amt) && amt > 0) u.searchParams.set('amt', String(amt)); // raw number, so the page can parseFloat it
  return u.toString();
}

// The filled-in payment methods, one per line (Arabic). Empty fields are skipped.
export function payMethodsText(methods = {}) {
  const m = methods || {};
  const lines = [];
  if (m.vodafoneCash) lines.push(`• فودافون كاش: ${m.vodafoneCash}`);
  if (m.instapay) lines.push(`• إنستاباي: ${m.instapay}`);
  if (m.instapayLink) lines.push(`• رابط إنستاباي: ${m.instapayLink}`);
  if (m.bank) lines.push(`• تحويل بنكي: ${m.bank}`);
  if (m.note) lines.push(m.note);
  return lines.join('\n');
}

// Full WhatsApp message asking a customer to pay. `amount` is a raw number
// (the invoice's remaining, or a party's balance). Sections with no data are
// left out, so the message is still complete even if payUrl or some methods
// aren't configured.
export function buildPayText({ shop = '', no = '', amount, methods = {}, payUrl = '' } = {}) {
  const amt = Number(amount);
  const amountStr = Number.isFinite(amt) && amt > 0 ? `${amt.toLocaleString('ar-EG')} ج.م` : '';
  const L = [`*${shop || 'المحل'}*`];
  if (no) L.push(`فاتورة رقم: ${no}`);
  if (amountStr) L.push(`💰 المبلغ المطلوب: *${amountStr}*`);
  const mt = payMethodsText(methods);
  if (mt) {
    L.push('———');
    L.push('طرق الدفع:');
    L.push(mt);
  }
  const link = payLink(payUrl, { no, amount });
  if (link) {
    L.push('———');
    L.push(`رابط الدفع: ${link}`);
  }
  L.push('———');
  L.push('بعد التحويل ابعتلنا صورة الإيصال 🙏');
  return L.join('\n');
}

// True when the shop has set up anything that makes a pay link useful.
export function payConfigured(pay = {}) {
  const p = pay || {};
  return !!(p.vodafoneCash || p.instapay || p.instapayLink || p.bank || p.payUrl);
}

export const PAY_DEFAULTS = { vodafoneCash: '', instapay: '', instapayLink: '', bank: '', note: '', payUrl: '' };
