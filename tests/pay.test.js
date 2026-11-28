import { describe, it, expect } from 'vitest';
import { payLink, payMethodsText, buildPayText, payConfigured } from '../src/pay';

describe('payLink', () => {
  it('returns empty when no payUrl', () => {
    expect(payLink('', { no: 'INV-1', amount: 100 })).toBe('');
    expect(payLink('   ', { amount: 100 })).toBe('');
  });

  it('appends no and amt as query params', () => {
    const u = new URL(payLink('https://shop.example/pay.html', { no: 'INV-9', amount: 250 }));
    expect(u.searchParams.get('no')).toBe('INV-9');
    expect(u.searchParams.get('amt')).toBe('250');
  });

  it('preserves an existing query string on payUrl', () => {
    const u = new URL(payLink('https://shop.example/pay.html?v=2', { no: 'INV-9', amount: 250 }));
    expect(u.searchParams.get('v')).toBe('2');
    expect(u.searchParams.get('no')).toBe('INV-9');
  });

  it('puts a RAW number in amt (parseFloat-safe), not a formatted string', () => {
    const u = new URL(payLink('https://shop.example/pay.html', { amount: 1234.5 }));
    expect(u.searchParams.get('amt')).toBe('1234.5');
    expect(parseFloat(u.searchParams.get('amt'))).toBe(1234.5);
  });

  it('omits amt when amount is zero, negative, or not a number', () => {
    expect(new URL(payLink('https://s.example/p', { amount: 0 })).searchParams.has('amt')).toBe(false);
    expect(new URL(payLink('https://s.example/p', { amount: -5 })).searchParams.has('amt')).toBe(false);
    expect(new URL(payLink('https://s.example/p', { amount: 'abc' })).searchParams.has('amt')).toBe(false);
  });

  it('omits no when not given (debt reminder has no invoice number)', () => {
    const u = new URL(payLink('https://s.example/p', { amount: 80 }));
    expect(u.searchParams.has('no')).toBe(false);
    expect(u.searchParams.get('amt')).toBe('80');
  });

  it('returns a non-URL base untouched rather than dropping it', () => {
    expect(payLink('pay.html', { no: 'X', amount: 1 })).toBe('pay.html');
  });
});

describe('payMethodsText', () => {
  it('lists only the filled methods', () => {
    const t = payMethodsText({ vodafoneCash: '01000', instapay: '', bank: 'بنك مصر 123' });
    expect(t).toContain('فودافون كاش: 01000');
    expect(t).toContain('تحويل بنكي: بنك مصر 123');
    expect(t).not.toContain('إنستاباي');
  });

  it('returns empty for no methods', () => {
    expect(payMethodsText({})).toBe('');
    expect(payMethodsText()).toBe('');
  });
});

describe('buildPayText', () => {
  it('includes shop, number, amount, methods and link', () => {
    const t = buildPayText({
      shop: 'محل خالد', no: 'INV-5', amount: 300,
      methods: { vodafoneCash: '01001234567' },
      payUrl: 'https://shop.example/pay.html',
    });
    expect(t).toContain('*محل خالد*');
    expect(t).toContain('فاتورة رقم: INV-5');
    expect(t).toContain('المبلغ المطلوب');
    expect(t).toContain('فودافون كاش: 01001234567');
    expect(t).toContain('https://shop.example/pay.html');
    expect(t).toContain('amt=300');
    expect(t).toContain('صورة الإيصال');
  });

  it('is still complete with no payUrl (written methods only)', () => {
    const t = buildPayText({ shop: 'محل', amount: 50, methods: { instapay: 'khaled@instapay' } });
    expect(t).toContain('إنستاباي: khaled@instapay');
    expect(t).not.toContain('رابط الدفع');
  });

  it('omits the amount line when amount is missing', () => {
    const t = buildPayText({ shop: 'محل', methods: { bank: 'x' } });
    expect(t).not.toContain('المبلغ المطلوب');
  });
});

describe('payConfigured', () => {
  it('true when any method or payUrl is set, false otherwise', () => {
    expect(payConfigured({ vodafoneCash: '0100' })).toBe(true);
    expect(payConfigured({ payUrl: 'https://x/pay.html' })).toBe(true);
    expect(payConfigured({ note: 'hi' })).toBe(false); // a note alone isn't a way to pay
    expect(payConfigured({})).toBe(false);
    expect(payConfigured()).toBe(false);
  });
});
