import { Icon } from'../components/Icon';
import { useMemo, useState } from'react';
import { useLiveQuery } from'dexie-react-hooks';
import { db, today, postJournal, ensureChartOfAccounts, accountBalance, ACCOUNT_TYPES } from'../db';
import { money, fmt, fmtDate } from'../utils';
import { Modal, Toast } from'../components/UI';
import { useAuth } from'../auth';
import InventoryReconciliation from '../components/InventoryReconciliation';
import { buildAccountLedger } from '../inventoryReconciliation';
import { useProfitUnlocked, ProfitLockButton } from'../components/ProfitGate';

const TYPE_ORDER = ['asset','liability','equity','revenue','expense'];

export default function Accounting() {
  const profitUnlocked = useProfitUnlocked();
  const { user, activeBranch } = useAuth();
  const accounts = useLiveQuery(() => db.accounts.toArray(), [], []);
  // Indexed orderBy(createdAt) omits old entries without that field. Include
  // those records and use date as a display fallback to avoid a hidden gap.
  const entries = useLiveQuery(async () => (await db.journalEntries.toArray()).sort((a, b) =>
    String(b.createdAt || b.day || b.date || '').localeCompare(String(a.createdAt || a.day || a.date || ''))), [], []);

  const [tab, setTab] = useState('chart');
  const [from, setFrom] = useState(today().slice(0, 7) +'-01');
  const [to, setTo] = useState(today());
  const [ledgerAcc, setLedgerAcc] = useState('');
  const [toast, setToast] = useState('');
  const [acctForm, setAcctForm] = useState(null); // { code, name, type }
  const [jvForm, setJvForm] = useState(null); // { date, description, lines: [{accountId, debit, credit}] }

  const entriesInRange = useMemo(
    () => entries.filter((e) => e.day >= from && e.day <= to),
    [entries, from, to]
  );

  // ---- add account ----
  const saveAccount = async () => {
    const code = acctForm.code.trim();
    const name = acctForm.name.trim();
    if (!code || !name) return;
    if (accounts.some((a) => a.code === code)) { setToast(' كود الحساب مستخدم بالفعل'); setTimeout(() => setToast(''), 2500); return; }
    await db.accounts.add({ code, name, type: acctForm.type, role: null, parentId: null, isGroup: false, system: false, createdAt: new Date().toISOString() });
    import('../sync').then((m) => m.triggerSync()).catch(() => {});
    setAcctForm(null);
    setToast(' تم إضافة الحساب');
    setTimeout(() => setToast(''), 2000);
  };

  // ---- manual journal entry ----
  const openJv = () => setJvForm({ date: today(), description:'', lines: [{ accountId:'', debit:'', credit:'' }, { accountId:'', debit:'', credit:'' }] });
  const setJvLine = (i, patch) => setJvForm((f) => ({ ...f, lines: f.lines.map((l, idx) => idx === i ? { ...l, ...patch } : l) }));
  const addJvLine = () => setJvForm((f) => ({ ...f, lines: [...f.lines, { accountId:'', debit:'', credit:'' }] }));
  const removeJvLine = (i) => setJvForm((f) => ({ ...f, lines: f.lines.filter((_, idx) => idx !== i) }));

  const jvTotals = useMemo(() => {
    if (!jvForm) return { d: 0, c: 0 };
    return jvForm.lines.reduce((s, l) => ({ d: s.d + Number(l.debit || 0), c: s.c + Number(l.credit || 0) }), { d: 0, c: 0 });
  }, [jvForm]);
  const jvBalanced = jvForm && jvTotals.d > 0 && Math.abs(jvTotals.d - jvTotals.c) < 0.01;

  const saveJv = async () => {
    const lines = jvForm.lines
      .filter((l) => l.accountId && (Number(l.debit) > 0 || Number(l.credit) > 0))
      .map((l) => ({ accountId: Number(l.accountId), debit: Number(l.debit || 0), credit: Number(l.credit || 0) }));
    const res = await postJournal({
      date: jvForm.date, description: jvForm.description.trim() ||'قيد يدوي',
      refType:'manual', branchId: activeBranch, lines, userId: user.id, userName: user.name,
    });
    if (res) { setToast(` تم حفظ القيد ${res.number}`); setJvForm(null); }
    else { setToast(' القيد غير متوازن أو غير صالح'); }
    setTimeout(() => setToast(''), 3000);
  };

  const accountsByType = useMemo(() => {
    const m = {}; for (const t of TYPE_ORDER) m[t] = [];
    for (const a of [...accounts].sort((x, y) => (x.code ||'').localeCompare(y.code ||''))) {
      if (m[a.type]) m[a.type].push(a);
    }
    return m;
  }, [accounts]);

  // trial balance rows
  const trial = useMemo(() => {
    const rows = accounts.map((a) => {
      let debit = 0, credit = 0;
      for (const e of entriesInRange) for (const l of (e.lines || [])) {
        if (l.accountId === a.id) { debit += Number(l.debit || 0); credit += Number(l.credit || 0); }
      }
      const net = debit - credit;
      return { a, debit, credit, net };
    }).filter((r) => Math.abs(r.debit) > 0.001 || Math.abs(r.credit) > 0.001);
    const totDebit = rows.reduce((s, r) => s + (r.net > 0 ? r.net : 0), 0);
    const totCredit = rows.reduce((s, r) => s + (r.net < 0 ? -r.net : 0), 0);
    return { rows, totDebit, totCredit };
  }, [accounts, entriesInRange]);

  // income statement
  const income = useMemo(() => {
    const rev = [], exp = [];
    for (const a of accounts) {
      if (a.type !=='revenue' && a.type !=='expense') continue;
      const bal = accountBalance(a, entriesInRange);
      if (Math.abs(bal) < 0.001) continue;
      (a.type ==='revenue' ? rev : exp).push({ a, bal });
    }
    const totRev = rev.reduce((s, r) => s + r.bal, 0);
    const totExp = exp.reduce((s, r) => s + r.bal, 0);
    return { rev, exp, totRev, totExp, net: totRev - totExp };
  }, [accounts, entriesInRange]);

  // VAT report from the tax account movement in range
  const taxReport = useMemo(() => {
    const vat = accounts.find((a) => a.role ==='vat');
    if (!vat) return null;
    let collected = 0, paid = 0;
    for (const e of entriesInRange) for (const l of (e.lines || [])) {
      if (l.accountId !== vat.id) continue;
      collected += Number(l.credit || 0); // output VAT on sales
      paid += Number(l.debit || 0);       // input VAT on purchases (+ returns adjust)
    }
    return { collected, paid, net: collected - paid };
  }, [accounts, entriesInRange]);

  // balance sheet (cumulative up to`to`)
  const balanceSheet = useMemo(() => {
    const upTo = entries.filter((e) => e.day <= to);
    const byType = { asset: [], liability: [], equity: [] };
    let rev = 0, exp = 0;
    for (const a of accounts) {
      const bal = accountBalance(a, upTo);
      if (a.type ==='revenue') rev += bal;
      else if (a.type ==='expense') exp += bal;
      else if (byType[a.type] && Math.abs(bal) > 0.001) byType[a.type].push({ a, bal });
    }
    const netIncome = rev - exp;
    const assets = byType.asset.reduce((s, r) => s + r.bal, 0);
    const liab = byType.liability.reduce((s, r) => s + r.bal, 0);
    const equity = byType.equity.reduce((s, r) => s + r.bal, 0);
    return { byType, assets, liab, equity, netIncome, rightSide: liab + equity + netIncome };
  }, [accounts, entries, to]);

  // cash flow over the period (movement of cashbox accounts)
  const cashFlow = useMemo(() => {
    const cashIds = new Set(accounts.filter((a) => a.cashbox || a.role ==='cash' || a.role ==='bank').map((a) => a.id));
    let opening = 0, inflow = 0, outflow = 0;
    for (const e of entries) for (const l of (e.lines || [])) {
      if (!cashIds.has(l.accountId)) continue;
      const delta = Number(l.debit || 0) - Number(l.credit || 0);
      if (e.day < from) opening += delta;
      else if (e.day <= to) { if (delta > 0) inflow += delta; else outflow += -delta; }
    }
    return { opening, inflow, outflow, closing: opening + inflow - outflow };
  }, [accounts, entries, from, to]);

  // General ledger: show the carry-in plus period movement, rather than
  // resetting the running balance to zero at an arbitrary date.
  const ledger = useMemo(() => {
    if (!ledgerAcc) return null;
    const account = accounts.find((a) => a.id === Number(ledgerAcc));
    if (!account) return null;
    return buildAccountLedger({ account, entries, from, to });
  }, [ledgerAcc, accounts, entries, from, to]);

  const needsSeed = accounts.length === 0;

  return (
    <>
      <div className="page-head"><h1>المحاسبة</h1></div>

      {needsSeed && (
        <div className="card" style={{ marginBottom: 14 }}>
          <p>لم يتم إنشاء دليل الحسابات بعد.</p>
          <button className="btn accent" onClick={async () => { await ensureChartOfAccounts(); setToast(' تم إنشاء دليل الحسابات'); setTimeout(() => setToast(''), 2000); }}> إنشاء دليل الحسابات الافتراضي </button>
        </div>
      )}

      <div className="list-tools" style={{ flexWrap:'wrap' }}>
        <button className={`btn ${tab ==='chart' ?'' :'ghost'}`} onClick={() => setTab('chart')}> دليل الحسابات</button>
        <button className={`btn ${tab ==='journal' ?'' :'ghost'}`} onClick={() => setTab('journal')}> القيود</button>
        <button className={`btn ${tab ==='trial' ?'' :'ghost'}`} onClick={() => setTab('trial')}> ميزان المراجعة</button>
        <button className={`btn ${tab ==='income' ?'' :'ghost'}`} onClick={() => setTab('income')}> قائمة الدخل</button>
        <button className={`btn ${tab ==='balance' ?'' :'ghost'}`} onClick={() => setTab('balance')}> الميزانية</button>
        <button className={`btn ${tab ==='cashflow' ?'' :'ghost'}`} onClick={() => setTab('cashflow')}> التدفق النقدي</button>
        <button className={`btn ${tab ==='tax' ?'' :'ghost'}`} onClick={() => setTab('tax')}> الضرائب</button>
        <button className={`btn ${tab ==='ledger' ?'' :'ghost'}`} onClick={() => setTab('ledger')}> الأستاذ العام</button>
        <button className={`btn ${tab ==='inventory-reconciliation' ?'' :'ghost'}`} onClick={() => setTab('inventory-reconciliation')}>مطابقة المخزون</button>
      </div>

      {(tab ==='trial' || tab ==='income' || tab ==='ledger' || tab ==='tax' || tab ==='balance' || tab ==='cashflow') && (
        <div className="list-tools">
          <span className="muted" style={{ alignSelf:'center', fontSize: 13 }}>الفترة من</span>
          <input className="input" style={{ maxWidth: 155 }} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span className="muted" style={{ alignSelf:'center', fontSize: 13 }}>إلى</span>
          <input className="input" style={{ maxWidth: 155 }} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          {tab ==='ledger' && (
            <select className="input" style={{ maxWidth: 260 }} value={ledgerAcc} onChange={(e) => setLedgerAcc(e.target.value)}>
              <option value="">اختر الحساب...</option>
              {[...accounts].sort((a, b) => (a.code ||'').localeCompare(b.code ||'')).map((a) => (
                <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {tab ==='inventory-reconciliation' && <InventoryReconciliation />}

      {/* ── Chart of accounts ── */}
      {tab ==='chart' && (
        <>
          <p className="muted">أرصدة دليل الحسابات تشمل القيود المحملة لكل الفروع وكل التواريخ. للمقارنة مع قيمة مخزون فرع بعينه استخدم «مطابقة المخزون».</p>
          <div style={{ display:'flex', justifyContent:'flex-end', margin:'10px 0' }}>
            <button className="btn accent" onClick={() => setAcctForm({ code:'', name:'', type:'asset' })}>＋ حساب جديد</button>
          </div>
          {TYPE_ORDER.map((t) => accountsByType[t] && accountsByType[t].length > 0 && (
            <div className="card" key={t} style={{ marginBottom: 12 }}>
              <h3 style={{ marginTop: 0 }}>{ACCOUNT_TYPES[t].label}</h3>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>الكود</th><th>الحساب</th><th>الرصيد</th></tr></thead>
                  <tbody>
                    {accountsByType[t].map((a) => (
                      <tr key={a.id}>
                        <td className="num muted">{a.code}</td>
                        <td>{a.name}{a.system && <span className="badge gray" style={{ marginRight: 6, fontSize: 10 }}>نظامي</span>}</td>
                        <td className="num">{money(accountBalance(a, entries))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </>
      )}

      {/* ── Journal ── */}
      {tab ==='journal' && (
        <>
          <div style={{ display:'flex', justifyContent:'flex-end', margin:'10px 0' }}>
            <button className="btn accent" onClick={openJv}>＋ قيد يدوي</button>
          </div>
          {entries.length === 0 ? (
            <div className="card empty"><div className="big-ico" style={{ display:'flex', justifyContent:'center' }}><Icon name="FileText" size={40} color="var(--ink-soft)" strokeWidth={1.5} /></div><p>لا توجد قيود بعد — أي عملية بيع/شراء/دفع تنشئ قيدها تلقائياً</p></div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>رقم</th><th>التاريخ</th><th>البيان</th><th>مدين</th><th>دائن</th></tr></thead>
                <tbody>
                  {entries.slice(0, 200).map((e) => (
                    <tr key={e.id}>
                      <td className="num">{e.number}</td>
                      <td className="muted">{e.day}</td>
                      <td>{e.description}
                        <div className="meta muted" style={{ fontSize: 11 }}>
                          {(e.lines || []).map((l) =>`${l.name} ${l.debit ?`مدين ${fmt(l.debit)}` :`دائن ${fmt(l.credit)}`}`).join(' ·')}
                        </div>
                      </td>
                      <td className="num">{money(e.totalDebit)}</td>
                      <td className="num">{money(e.totalCredit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Trial balance ── */}
      {tab ==='trial' && (
        <div className="table-wrap">
          <table>
            <thead><tr><th>الكود</th><th>الحساب</th><th>مدين</th><th>دائن</th></tr></thead>
            <tbody>
              {trial.rows.length === 0 ? (
                <tr><td colSpan={4} className="muted" style={{ textAlign:'center', padding: 20 }}>لا توجد حركات في هذه الفترة</td></tr>
              ) : trial.rows.map((r) => (
                <tr key={r.a.id}>
                  <td className="num muted">{r.a.code}</td>
                  <td>{r.a.name}</td>
                  <td className="num">{r.net > 0 ? money(r.net) :'—'}</td>
                  <td className="num">{r.net < 0 ? money(-r.net) :'—'}</td>
                </tr>
              ))}
              <tr style={{ borderTop:'2px solid var(--line)', fontWeight: 800 }}>
                <td></td><td>الإجمالي</td>
                <td className="num">{money(trial.totDebit)}</td>
                <td className="num">{money(trial.totCredit)}</td>
              </tr>
              <tr>
                <td></td><td className="muted">التوازن</td>
                <td colSpan={2} style={{ textAlign:'center' }}>
                  {Math.abs(trial.totDebit - trial.totCredit) < 0.01
                    ? <span className="badge green">متوازن </span>
                    : <span className="badge red">فرق {money(Math.abs(trial.totDebit - trial.totCredit))}</span>}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* ── Income statement ── */}
      {tab ==='income' && (
        <div className="card" style={{ maxWidth: 640 }}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            <h3 style={{ marginTop: 0 }}>قائمة الدخل — {from} إلى {to}</h3><ProfitLockButton className="btn ghost sm" />
          </div>
          <div className="totals">
            <div className="trow" style={{ fontWeight: 700 }}><span>الإيرادات</span><span /></div>
            {income.rev.map((r) => (
              <div className="trow" key={r.a.id}><span style={{ paddingRight: 12 }}>{r.a.name}</span><span className="num">{money(r.bal)}</span></div>
            ))}
            <div className="trow" style={{ borderTop:'1px solid var(--line)' }}><span>إجمالي الإيرادات</span><span className="num">{money(income.totRev)}</span></div>
            <div className="trow" style={{ fontWeight: 700, marginTop: 8 }}><span>المصروفات</span><span /></div>
            {income.exp.map((r) => (
              <div className="trow" key={r.a.id}><span style={{ paddingRight: 12 }}>{r.a.name}</span><span className="num">{money(r.bal)}</span></div>
            ))}
            <div className="trow" style={{ borderTop:'1px solid var(--line)' }}><span>إجمالي المصروفات</span><span className="num">{money(income.totExp)}</span></div>
            <div className="trow grand" style={{ color: profitUnlocked && income.net >= 0 ?'var(--green)' :'var(--red)' }}>
              <span>صافي الربح / الخسارة</span><span className="num">{profitUnlocked ? money(income.net) : 'مخفي'}</span>
            </div>
          </div>
        </div>
      )}

      {/* ── Tax (VAT) report ── */}
      {tab ==='tax' && (
        <div className="card" style={{ maxWidth: 560 }}>
          <h3 style={{ marginTop: 0 }}>تقرير الضريبة — {from} إلى {to}</h3>
          {!taxReport ? (
            <p className="muted">لا يوجد حساب ضريبة.</p>
          ) : (
            <div className="totals">
              <div className="trow"><span>ضريبة المبيعات المُحصّلة (مخرجات)</span><span className="num">{money(taxReport.collected)}</span></div>
              <div className="trow"><span>ضريبة المشتريات (مدخلات)</span><span className="num">- {money(taxReport.paid)}</span></div>
              <div className="trow grand" style={{ color: taxReport.net >= 0 ?'var(--red)' :'var(--green)' }}>
                <span>{taxReport.net >= 0 ?'صافي الضريبة المستحقة للمصلحة' :'رصيد ضريبة لصالحك'}</span>
                <span className="num">{money(Math.abs(taxReport.net))}</span>
              </div>
            </div>
          )}
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            المُحصّلة = ضريبة فواتير البيع، المدخلات = ضريبة فواتير الشراء. الصافي = ما يجب توريده لمصلحة الضرائب عن الفترة.
          </p>
        </div>
      )}

      {/* ── Balance sheet ── */}
      {tab ==='balance' && (
        <div className="card" style={{ maxWidth: 680 }}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            <h3 style={{ marginTop: 0 }}>الميزانية العمومية — حتى {to}</h3><ProfitLockButton className="btn ghost sm" />
          </div>
          <div className="grid-2">
            <div>
              <div className="totals">
                <div className="trow" style={{ fontWeight: 700 }}><span>الأصول</span><span /></div>
                {balanceSheet.byType.asset.map((r) => <div className="trow" key={r.a.id}><span style={{ paddingRight: 10 }}>{r.a.name}</span><span className="num">{money(r.bal)}</span></div>)}
                <div className="trow grand"><span>إجمالي الأصول</span><span className="num">{money(balanceSheet.assets)}</span></div>
              </div>
            </div>
            <div>
              <div className="totals">
                <div className="trow" style={{ fontWeight: 700 }}><span>الخصوم</span><span /></div>
                {balanceSheet.byType.liability.map((r) => <div className="trow" key={r.a.id}><span style={{ paddingRight: 10 }}>{r.a.name}</span><span className="num">{money(r.bal)}</span></div>)}
                <div className="trow" style={{ fontWeight: 700, marginTop: 6 }}><span>حقوق الملكية</span><span /></div>
                {balanceSheet.byType.equity.map((r) => <div className="trow" key={r.a.id}><span style={{ paddingRight: 10 }}>{r.a.name}</span><span className="num">{money(r.bal)}</span></div>)}
                <div className="trow"><span style={{ paddingRight: 10 }}>صافي الربح (غير مرحّل)</span><span className="num">{profitUnlocked ? money(balanceSheet.netIncome) : 'مخفي'}</span></div>
                <div className="trow grand"><span>إجمالي الخصوم وحقوق الملكية</span><span className="num">{money(balanceSheet.rightSide)}</span></div>
              </div>
            </div>
          </div>
          <div style={{ textAlign:'center', marginTop: 10 }}>
            {Math.abs(balanceSheet.assets - balanceSheet.rightSide) < 0.01
              ? <span className="badge green">الميزانية متوازنة </span>
              : <span className="badge red">فرق {money(Math.abs(balanceSheet.assets - balanceSheet.rightSide))}</span>}
          </div>
        </div>
      )}

      {/* ── Cash flow ── */}
      {tab ==='cashflow' && (
        <div className="card" style={{ maxWidth: 520 }}>
          <h3 style={{ marginTop: 0 }}>التدفق النقدي — {from} إلى {to}</h3>
          <div className="totals">
            <div className="trow"><span>الرصيد النقدي الافتتاحي</span><span className="num">{money(cashFlow.opening)}</span></div>
            <div className="trow" style={{ color:'var(--green)' }}><span>+ المقبوضات</span><span className="num">{money(cashFlow.inflow)}</span></div>
            <div className="trow" style={{ color:'var(--red)' }}><span>− المدفوعات</span><span className="num">{money(cashFlow.outflow)}</span></div>
            <div className="trow"><span>صافي التدفق</span><span className="num">{money(cashFlow.inflow - cashFlow.outflow)}</span></div>
            <div className="trow grand"><span>الرصيد النقدي الختامي</span><span className="num">{money(cashFlow.closing)}</span></div>
          </div>
        </div>
      )}

      {/* ── General ledger ── */}
      {tab ==='ledger' && (
        !ledger ? (
          <div className="card empty"><div className="big-ico" style={{ display:'flex', justifyContent:'center' }}><Icon name="BookOpen" size={40} color="var(--ink-soft)" strokeWidth={1.5} /></div><p>{ledgerAcc ? 'راجع نطاق التاريخ والحساب المختار' : 'اختر حساباً لعرض حركته'}</p></div>
        ) : (
          <>
            <p className="muted">الأستاذ العام — كل الفروع حسب القيود المحملة. الرصيد المحمول يشمل القيود قبل تاريخ البداية.</p>
            {(ledger.quality.invalidEntry > 0 || ledger.quality.legacyStatus > 0 || ledger.quality.excludedStatus > 0) &&
              <p className="muted">بيانات تحتاج تحققًا: قيود غير صالحة مستبعدة {fmt(ledger.quality.invalidEntry)}، غير مرحّلة مستبعدة {fmt(ledger.quality.excludedStatus)}، قديمة بلا حالة مدرجة {fmt(ledger.quality.legacyStatus)}.</p>}
            <div className="totals">
              <div className="trow"><span>الرصيد قبل بداية الفترة</span><span className="num">{money(ledger.openingBalance)}</span></div>
              <div className="trow"><span>صافي حركة الفترة</span><span className="num">{money(ledger.periodMovement)}</span></div>
              <div className="trow grand"><span>الرصيد حتى نهاية الفترة</span><span className="num">{money(ledger.closingBalance)}</span></div>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>التاريخ</th><th>القيد</th><th>البيان</th><th>مدين</th><th>دائن</th><th>الرصيد المتراكم</th></tr></thead>
                <tbody>
                  {ledger.periodRows.length === 0 ? (
                    <tr><td colSpan={6} className="muted" style={{ textAlign:'center', padding: 20 }}>لا توجد حركات في الفترة؛ الرصيد المحمول ظاهر أعلاه</td></tr>
                  ) : ledger.periodRows.map((r, i) => (
                    <tr key={r.entry.id ?? i}>
                      <td className="muted">{r.day}</td>
                      <td className="num muted">{r.entry.number}</td>
                      <td>{r.entry.description}</td>
                      <td className="num">{r.debit ? money(r.debit) :'—'}</td>
                      <td className="num">{r.credit ? money(r.credit) :'—'}</td>
                      <td className="num" style={{ fontWeight: 700 }}>{money(r.running)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )
      )}

      {/* ── Add account modal ── */}
      {acctForm && (
        <Modal title="حساب جديد" onClose={() => setAcctForm(null)}>
          <div className="row">
            <div className="field"><label>الكود *</label>
              <input className="input" value={acctForm.code} autoFocus onChange={(e) => setAcctForm({ ...acctForm, code: e.target.value })} placeholder="مثال: 5400" /></div>
            <div className="field"><label>النوع *</label>
              <select className="input" value={acctForm.type} onChange={(e) => setAcctForm({ ...acctForm, type: e.target.value })}>
                {TYPE_ORDER.map((t) => <option key={t} value={t}>{ACCOUNT_TYPES[t].label}</option>)}
              </select></div>
          </div>
          <div className="field"><label>اسم الحساب *</label>
            <input className="input" value={acctForm.name} onChange={(e) => setAcctForm({ ...acctForm, name: e.target.value })} placeholder="مثال: مصاريف كهرباء" /></div>
          <button className="btn block" onClick={saveAccount} disabled={!acctForm.code.trim() || !acctForm.name.trim()}> حفظ</button>
        </Modal>
      )}

      {/* ── Manual journal entry modal ── */}
      {jvForm && (
        <Modal title="قيد يومية يدوي" onClose={() => setJvForm(null)}>
          <div className="row">
            <div className="field"><label>التاريخ</label>
              <input className="input" type="date" value={jvForm.date} onChange={(e) => setJvForm({ ...jvForm, date: e.target.value })} /></div>
            <div className="field"><label>البيان</label>
              <input className="input" value={jvForm.description} onChange={(e) => setJvForm({ ...jvForm, description: e.target.value })} placeholder="وصف القيد" /></div>
          </div>
          <div className="table-wrap" style={{ marginBottom: 8 }}>
            <table>
              <thead><tr><th>الحساب</th><th>مدين</th><th>دائن</th><th></th></tr></thead>
              <tbody>
                {jvForm.lines.map((l, i) => (
                  <tr key={i}>
                    <td>
                      <select className="input" value={l.accountId} onChange={(e) => setJvLine(i, { accountId: e.target.value })}>
                        <option value="">—</option>
                        {[...accounts].sort((a, b) => (a.code ||'').localeCompare(b.code ||'')).map((a) => (
                          <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                        ))}
                      </select>
                    </td>
                    <td style={{ maxWidth: 100 }}><input className="input" type="number" min="0" value={l.debit} onChange={(e) => setJvLine(i, { debit: e.target.value, credit:'' })} /></td>
                    <td style={{ maxWidth: 100 }}><input className="input" type="number" min="0" value={l.credit} onChange={(e) => setJvLine(i, { credit: e.target.value, debit:'' })} /></td>
                    <td>{jvForm.lines.length > 2 && <button className="x" onClick={() => removeJvLine(i)}></button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button className="btn ghost sm" onClick={addJvLine}>＋ سطر</button>
          <div className="totals" style={{ margin:'10px 0' }}>
            <div className="trow"><span>إجمالي المدين</span><span className="num">{money(jvTotals.d)}</span></div>
            <div className="trow"><span>إجمالي الدائن</span><span className="num">{money(jvTotals.c)}</span></div>
            <div className="trow"><span>التوازن</span><span>{jvBalanced ? <span className="badge green">متوازن </span> : <span className="badge amber">فرق {money(Math.abs(jvTotals.d - jvTotals.c))}</span>}</span></div>
          </div>
          <button className="btn accent big block" onClick={saveJv} disabled={!jvBalanced}> حفظ القيد</button>
        </Modal>
      )}

      <Toast msg={toast} />
    </>
  );
}
