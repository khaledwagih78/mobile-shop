import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { db, getSetting, setSetting } from '../db';
import { IS_SAAS, cloudConfigured, cloudAuthConfigured, signInCloud, signOutCloud, cloudSignedIn } from '../supabase';
import { currentAccountEmail, signOutAccount, connectAccount } from '../account';
import { Toast } from '../components/UI';
import { PLANS, FEAT_LABELS, getPlan, isAiAllowed } from '../plans';
import { IS_TRIAL, getTrial, getEffectivePlan } from '../trial';
import { getSaasPlanStateFresh, SAAS_TRIAL_DAYS } from '../accountPlan';
import { applyLicenseCode } from '../license';
import { WA_TPL_DEFAULTS, WA_TPL_VARS } from '../utils';
import { ShieldCheck, Sparkles, Check, Lock, CheckCircle2, Building, Users, FileSpreadsheet, Database, Sliders, Scale, FileText, ArrowLeftRight } from 'lucide-react';

export default function Settings() {
  const [bizName, setBizName] = useState('');
  const [usdRate, setUsdRate] = useState('');
  const [margin, setMargin] = useState('');
  const [opPassword, setOpPassword] = useState('');
  const [shop, setShop] = useState({ logo: '', address: '', phone: '', returnPolicy: '', warranty: '', repairTrackUrl: '' });
  const [waAuto, setWaAuto] = useState(false);
  const [waTpl, setWaTpl] = useState({ debt: WA_TPL_DEFAULTS.debt, promo: WA_TPL_DEFAULTS.promo, invoiceFooter: WA_TPL_DEFAULTS.invoiceFooter });
  const [preventOversell, setPreventOversell] = useState(true);
  const [aiKey, setAiKey] = useState('');
  const [pay, setPay] = useState({ vodafoneCash: '', instapay: '', instapayLink: '', bank: '', note: '', payUrl: '' });

  // Legacy single-owner web/mobile build (not SaaS): the owner signs in once to
  // sync their own data — unchanged from before multi-tenancy.
  const cloudWeb = cloudConfigured && !cloudAuthConfigured && !IS_SAAS;
  const [cloudEmail, setCloudEmail] = useState('');
  const [cloudPw, setCloudPw] = useState('');
  const [cloudConnected, setCloudConnected] = useState(false);
  const [cloudMsg, setCloudMsg] = useState('');
  useEffect(() => { if (cloudWeb) cloudSignedIn().then(setCloudConnected).catch(() => {}); }, [cloudWeb]);
  const connectCloud = async () => {
    setCloudMsg('جاري الربط...');
    const r = await signInCloud(cloudEmail, cloudPw);
    if (r.ok) {
      setCloudConnected(true); setCloudPw(''); setCloudMsg('تم الربط — جاري جلب بياناتك...');
      import('../sync').then((m) => m.triggerSync()).catch(() => {});
    } else setCloudMsg(r.error);
  };
  const disconnectCloud = async () => { await signOutCloud(); setCloudConnected(false); setCloudMsg('تم فصل هذا الجهاز عن السحابة.'); };

  // Shop account (SaaS builds): show who is signed in and allow signing this
  // device out. Sign-in itself happens on the Account screen before the app.
  const [accountEmail, setAccountEmail] = useState(null); // null = loading, '' = no live session
  const [accountMsg, setAccountMsg] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [reEmail, setReEmail] = useState('');
  const [rePw, setRePw] = useState('');
  useEffect(() => { if (IS_SAAS) currentAccountEmail().then(setAccountEmail).catch(() => setAccountEmail('')); }, []);
  // SaaS: the account's trial / activation state (server-side; see accountPlan.js)
  const [saasPlan, setSaasPlan] = useState(null);
  useEffect(() => { if (IS_SAAS) getSaasPlanStateFresh().then(setSaasPlan).catch(() => {}); }, []);
  // The device stays usable when its session expires; signing in again here
  // resumes syncing (same account → no data is replaced).
  const doReSignIn = async () => {
    setAccountMsg('لحظة...');
    const r = await connectAccount({ mode: 'signin', email: reEmail, password: rePw });
    if (r.ok) { setRePw(''); setAccountMsg(''); setAccountEmail(await currentAccountEmail()); return; }
    setAccountMsg(r.status === 'needsWipeConfirm'
      ? 'الحساب ده مش حساب البيانات اللي على الجهاز ده — ادخل بنفس حساب المحل.'
      : r.error);
  };
  const doSignOut = async () => {
    if (!window.confirm('هيتم رفع آخر تعديلاتك للسحابة، وبعدها مسح بيانات المحل من الجهاز ده (بتفضل محفوظة في السحابة). تكمّل؟')) return;
    setSigningOut(true);
    setAccountMsg('جاري رفع آخر التعديلات...');
    const r = await signOutAccount();
    if (r.ok) { window.location.reload(); return; }
    setAccountMsg(r.error);
    setSigningOut(false);
  };
  const [eta, setEta] = useState({ enabled: false, trn: '', name: '', activityCode: '', taxSubType: 'V009', branchID: '0', governate: '', regionCity: '', street: '', buildingNumber: '' });
  const [tax, setTax] = useState({ enabled: false, name: 'ضريبة القيمة المضافة', rate: '' });
  const [alerts, setAlerts] = useState({
    nearExpiryDays: '60',
    overdueDays: '30',
    discountApprovalPct: '0',
    creditDays: '30',
    pointEGP: '1',
  });
  const [plan, setPlan] = useState('full');
  const [licenseExp, setLicenseExp] = useState(null);
  const [licenseCode, setLicenseCode] = useState('');
  const [activateInput, setActivateInput] = useState('');
  const [activateMsg, setActivateMsg] = useState('');
  const [toast, setToast] = useState('');

  const notify = (m) => {
    setToast(m);
    setTimeout(() => setToast(''), 2500);
  };

  const selectPlan = async (targetId) => {
    await setSetting('plan', targetId);
    setPlan(targetId);
    notify(`تم تعيين الباقة: ${getPlan(targetId).name}`);
  };

  const activate = async () => {
    setActivateMsg('');
    const res = await applyLicenseCode(activateInput);
    if (res.valid) {
      setPlan(res.plan);
      setLicenseExp(res.exp);
      setLicenseCode(activateInput.trim());
      setActivateInput('');
      const p = getPlan(res.plan);
      notify(`تم التفعيل بنجاح — خطة ${p.name}${res.exp ? ` حتى ${res.exp}` : ''}`);
    } else {
      setActivateMsg(res.reason || 'رمز التفعيل غير صالح');
    }
  };

  useEffect(() => {
    (async () => {
      setBizName(await getSetting('bizName', ''));
      setPlan(await getEffectivePlan());
      setLicenseExp(await getSetting('licenseExp', null));
      setLicenseCode((await getSetting('licenseCode', '')) || '');
      setUsdRate((await getSetting('usdRate', '')) || '');
      setMargin((await getSetting('defaultMargin', '')) || '');
      setOpPassword((await getSetting('opPassword', '')) || '');
      setShop({
        logo: (await getSetting('bizLogo', '')) || '',
        address: (await getSetting('bizAddress', '')) || '',
        phone: (await getSetting('bizPhone', '')) || '',
        returnPolicy: (await getSetting('returnPolicy', '')) || '',
        warranty: (await getSetting('warranty', '')) || '',
        repairTrackUrl: (await getSetting('repairTrackUrl', '')) || '',
      });
      setWaAuto((await getSetting('waAutoSend', false)) === true);
      setWaTpl({
        debt: (await getSetting('waTplDebt', WA_TPL_DEFAULTS.debt)) || WA_TPL_DEFAULTS.debt,
        promo: (await getSetting('waTplPromo', WA_TPL_DEFAULTS.promo)) || WA_TPL_DEFAULTS.promo,
        invoiceFooter: (await getSetting('waTplInvoiceFooter', WA_TPL_DEFAULTS.invoiceFooter)) || WA_TPL_DEFAULTS.invoiceFooter,
      });
      setPreventOversell((await getSetting('preventOversell', true)) !== false);
      setAiKey((await getSetting('aiKey', '')) || '');
      setPay({ ...{ vodafoneCash: '', instapay: '', instapayLink: '', bank: '', note: '', payUrl: '' }, ...((await getSetting('pay', {})) || {}) });
      setEta({ ...{ enabled: false, trn: '', name: '', activityCode: '', taxSubType: 'V009', branchID: '0', governate: '', regionCity: '', street: '', buildingNumber: '' }, ...((await getSetting('eta', {})) || {}) });
      setTax({
        enabled: (await getSetting('taxEnabled', false)) === true,
        name: (await getSetting('taxName', 'ضريبة القيمة المضافة')) || 'ضريبة القيمة المضافة',
        rate: String((await getSetting('taxRate', 0)) || ''),
      });
      setAlerts({
        nearExpiryDays: String((await getSetting('nearExpiryDays', 60)) ?? 60),
        overdueDays: String((await getSetting('overdueDays', 30)) ?? 30),
        discountApprovalPct: String((await getSetting('discountApprovalPct', 0)) ?? 0),
        creditDays: String((await getSetting('creditDays', 30)) ?? 30),
        pointEGP: String((await getSetting('pointEGP', 1)) ?? 1),
      });
    })();
  }, []);

  const saveShop = async () => {
    await setSetting('bizLogo', shop.logo);
    await setSetting('bizAddress', shop.address.trim());
    await setSetting('bizPhone', shop.phone.trim());
    await setSetting('returnPolicy', shop.returnPolicy.trim());
    await setSetting('warranty', shop.warranty.trim());
    await setSetting('repairTrackUrl', (shop.repairTrackUrl || '').trim());
    notify('تم حفظ بيانات المنشأة بنجاح');
  };

  const onLogo = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 500 * 1024) {
      notify('حجم الشعار كبير — يرجى اختيار ملف أقل من 500 كيلوبايت');
      return;
    }
    const r = new FileReader();
    r.onload = () => setShop((s) => ({ ...s, logo: r.result }));
    r.readAsDataURL(f);
  };

  const toggleWaAuto = async () => {
    const next = !waAuto;
    setWaAuto(next);
    await setSetting('waAutoSend', next);
    notify(next ? 'تم تفعيل فتح واتساب التلقائي' : 'تم تعطيل فتح واتساب التلقائي');
  };

  const saveEta = async () => {
    // issuer address is nested the way the ETA builder expects it
    const payload = {
      enabled: !!eta.enabled,
      trn: (eta.trn || '').trim(),
      name: (eta.name || '').trim() || bizName.trim(),
      activityCode: (eta.activityCode || '').trim(),
      taxSubType: (eta.taxSubType || 'V009').trim() || 'V009',
      issuerType: 'B',
      address: {
        branchID: (eta.branchID || '0').trim() || '0',
        country: 'EG',
        governate: (eta.governate || '').trim(),
        regionCity: (eta.regionCity || '').trim(),
        street: (eta.street || '').trim(),
        buildingNumber: (eta.buildingNumber || '').trim(),
      },
    };
    await setSetting('eta', payload);
    notify('تم حفظ إعدادات الفاتورة الإلكترونية');
  };

  const saveAiKey = async () => {
    await setSetting('aiKey', (aiKey || '').trim());
    notify((aiKey || '').trim() ? 'تم حفظ مفتاح الذكاء الاصطناعي' : 'تم مسح مفتاح الذكاء الاصطناعي');
  };

  const savePay = async () => {
    await setSetting('pay', {
      vodafoneCash: (pay.vodafoneCash || '').trim(),
      instapay: (pay.instapay || '').trim(),
      instapayLink: (pay.instapayLink || '').trim(),
      bank: (pay.bank || '').trim(),
      note: (pay.note || '').trim(),
      payUrl: (pay.payUrl || '').trim(),
    });
    notify('تم حفظ بيانات الدفع الإلكتروني');
  };

  const saveWaTpl = async () => {
    await setSetting('waTplDebt', waTpl.debt);
    await setSetting('waTplPromo', waTpl.promo);
    await setSetting('waTplInvoiceFooter', waTpl.invoiceFooter);
    notify('تم حفظ قوالب رسائل واتساب');
  };

  const saveAlerts = async () => {
    await setSetting('nearExpiryDays', Number(alerts.nearExpiryDays) || 60);
    await setSetting('overdueDays', Number(alerts.overdueDays) || 30);
    await setSetting('discountApprovalPct', Number(alerts.discountApprovalPct) || 0);
    await setSetting('creditDays', Number(alerts.creditDays) || 30);
    await setSetting('pointEGP', Math.max(0, Number(alerts.pointEGP) || 0));
    notify('تم حفظ إعدادات التنبيهات والائتمان');
  };

  const saveTax = async () => {
    await setSetting('taxEnabled', !!tax.enabled);
    await setSetting('taxName', (tax.name || '').trim() || 'ضريبة القيمة المضافة');
    await setSetting('taxRate', Number(tax.rate) || 0);
    notify('تم حفظ الإعدادات الضريبية');
  };

  const saveGeneral = async () => {
    await setSetting('bizName', bizName.trim());
    await setSetting('usdRate', Number(usdRate) || 0);
    await setSetting('defaultMargin', Number(margin) || 0);
    await setSetting('opPassword', opPassword.trim());
    notify('تم حفظ الإعدادات العامة بنجاح');
  };

  const checkUpdate = async () => {
    notify('جاري التحقق من التحديثات...');
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update()));
      }
    } catch {
      /* ignore */
    }
    setTimeout(() => window.location.reload(), 900);
  };

  return (
    <>
      <div className="page-head">
        <h1>الإعدادات</h1>
      </div>

      {/* Cloud connect — legacy single-owner web/mobile build */}
      {cloudWeb && (
        <div className="card" style={{ maxWidth: 740, borderRadius: 10, marginBottom: 16, borderColor: cloudConnected ? 'var(--green)' : 'var(--primary)' }}>
          <h2 style={{ fontSize: 17, margin: '0 0 4px 0' }}>📱 ربط الجهاز بسحابتك</h2>
          {cloudConnected ? (
            <>
              <p className="muted" style={{ fontSize: 13, lineHeight: 1.8 }}>هذا الجهاز متصل بسحابتك — بياناتك تظهر وتتزامن تلقائياً.</p>
              <button className="btn ghost" onClick={disconnectCloud}>فصل هذا الجهاز</button>
            </>
          ) : (
            <>
              <p className="muted" style={{ fontSize: 13, lineHeight: 1.8 }}>سجّل الدخول مرة واحدة ببيانات حساب السحابة لعرض بياناتك على هذا الجهاز. لن يراها أحد غيرك.</p>
              <div className="field"><label>البريد الإلكتروني للسحابة</label><input className="input" value={cloudEmail} onChange={(e) => setCloudEmail(e.target.value)} placeholder="owner@..." autoComplete="username" /></div>
              <div className="field"><label>كلمة السر</label><input className="input" type="password" value={cloudPw} onChange={(e) => setCloudPw(e.target.value)} autoComplete="current-password" /></div>
              <button className="btn accent" onClick={connectCloud} disabled={!cloudEmail || !cloudPw}>ربط الجهاز</button>
            </>
          )}
          {cloudMsg && <p style={{ fontSize: 13, marginTop: 8, color: cloudConnected ? 'var(--green)' : 'var(--red)' }}>{cloudMsg}</p>}
        </div>
      )}

      {/* Shop account — SaaS builds: who is signed in + sign this device out */}
      {IS_SAAS && (
        <div className="card" style={{ maxWidth: 740, borderRadius: 10, marginBottom: 16, borderColor: 'var(--green)' }}>
          <h2 style={{ fontSize: 17, margin: '0 0 4px 0' }}>☁️ حساب المحل</h2>
          {accountEmail === '' ? (
            <>
              <p className="muted" style={{ fontSize: 13, lineHeight: 1.8 }}>
                جلسة الحساب انتهت على الجهاز ده — البرنامج شغّال عادي وبياناتك محفوظة عليه، بس المزامنة واقفة. ادخل تاني بحساب المحل عشان ترجع.
              </p>
              <div className="field"><label>الإيميل</label><input className="input" dir="ltr" value={reEmail} onChange={(e) => setReEmail(e.target.value)} autoComplete="username" /></div>
              <div className="field"><label>الباسورد</label><input className="input" type="password" dir="ltr" value={rePw} onChange={(e) => setRePw(e.target.value)} autoComplete="current-password" /></div>
              <button className="btn accent" onClick={doReSignIn} disabled={!reEmail || !rePw}>دخول</button>
            </>
          ) : (
            <>
              <p className="muted" style={{ fontSize: 13, lineHeight: 1.8 }}>
                الجهاز ده متصل بحساب <b dir="ltr">{accountEmail || '...'}</b> — بياناتك بتتزامن تلقائياً، ومحدش غيرك يقدر يشوفها.
              </p>
              <button className="btn ghost" onClick={doSignOut} disabled={signingOut}>
                {signingOut ? 'لحظة...' : 'تسجيل الخروج من الجهاز ده'}
              </button>
            </>
          )}
          {accountMsg && <p style={{ fontSize: 13, marginTop: 8, color: 'var(--red)' }}>{accountMsg}</p>}
        </div>
      )}

      {/* Admin Quick Hub */}
      <div className="card" style={{ maxWidth: 740, borderRadius: 10, marginBottom: 16 }}>
        <h2 style={{ fontSize: 17, margin: '0 0 4px 0' }}>إدارة النظام والبيانات المتقدمة</h2>
        <p className="muted" style={{ margin: '0 0 14px 0', fontSize: 13 }}>
          الوصول السريع لإدارة الفروع، المستخدمين، استيراد وتصدير البيانات، والنسخ الاحتياطي
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
          <NavLink to="/branches" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <Building size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>إدارة الفروع</b>
              <span className="muted" style={{ fontSize: 11 }}>إضافة وتعديل منافذ البيع</span>
            </div>
          </NavLink>

          <NavLink to="/import" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <FileSpreadsheet size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>استيراد من Excel</b>
              <span className="muted" style={{ fontSize: 11 }}>أصناف، عملاء، موردين</span>
            </div>
          </NavLink>

          <NavLink to="/users" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <Users size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>المستخدمون والصلاحيات</b>
              <span className="muted" style={{ fontSize: 11 }}>إدارة الحسابات والأدوار</span>
            </div>
          </NavLink>

          <NavLink to="/backup" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <Database size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>النسخ الاحتياطي</b>
              <span className="muted" style={{ fontSize: 11 }}>حفظ واسترجاع البيانات</span>
            </div>
          </NavLink>

          <NavLink to="/sector" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <Sliders size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>نشاط المنشأة</b>
              <span className="muted" style={{ fontSize: 11 }}>تخصيص الحقول والوحدات</span>
            </div>
          </NavLink>

          <NavLink to="/opening-balances" className="card" style={{ margin: 0, padding: 12, display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', color: 'inherit', border: '1px solid var(--line,#e2e8f0)', borderRadius: 10 }}>
            <div style={{ background: 'rgba(15,76,92,0.08)', padding: 8, borderRadius: 8, display: 'flex' }}>
              <Scale size={18} color="var(--primary)" />
            </div>
            <div>
              <b style={{ fontSize: 13, display: 'block' }}>الأرصدة الافتتاحية</b>
              <span className="muted" style={{ fontSize: 11 }}>بداية النشاط والمخزون</span>
            </div>
          </NavLink>
        </div>
      </div>

      {/* Subscription Tiers & Edition */}
      <div className="card" style={{ maxWidth: 740, borderRadius: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          <div>
            <h2 style={{ fontSize: 17, margin: 0 }}>باقات واشتراكات النظام</h2>
            <p className="muted" style={{ margin: '4px 0 0 0', fontSize: 13 }}>
              اختر الباقة المناسبة لاحتياجات نشاطك التجاري
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="muted" style={{ fontSize: 13 }}>الباقة الحالية:</span>
            <span className={`badge ${plan === 'free' ? 'gray' : 'green'}`} style={{ fontSize: 12 }}>
              {getPlan(plan).name}
            </span>
            {licenseExp && <span className="badge gray" style={{ fontSize: 12 }}>صالحة حتى {licenseExp}</span>}
          </div>
        </div>

        {/* Trial note (trial builds): the plan is controlled by the trial, not a picker */}
        {IS_TRIAL && (
          <div className="card" style={{ background: 'var(--bg2)', borderColor: 'var(--primary)', marginBottom: 14, fontSize: 13, lineHeight: 1.8 }}>
            🧪 <b>نسخة تجريبية.</b> {getTrial().expired
              ? 'انتهت الفترة التجريبية — النظام يعمل الآن بالباقة المجانية. أدخل رمز التفعيل بالأسفل لفتح النسخة الكاملة.'
              : `كل المميزات مفتوحة طوال فترة التجربة (باقي ${getTrial().daysLeft} يوم). للتفعيل الدائم أدخل رمز التفعيل بالأسفل.`}
          </div>
        )}

        {/* SaaS: the plan comes from the shop account (trial, then activation by the owner) */}
        {IS_SAAS && saasPlan && (
          <div className="card" style={{ background: 'var(--bg2)', borderColor: saasPlan.status === 'expired' ? 'var(--red)' : 'var(--primary)', marginBottom: 14, fontSize: 13, lineHeight: 1.9 }}>
            {saasPlan.status === 'active' && (
              <>✅ <b>حسابك مفعّل</b>{saasPlan.planExp ? ` حتى ${saasPlan.planExp}` : ''}. شكراً لاشتراكك!</>
            )}
            {(saasPlan.status === 'trial' || saasPlan.status === 'unknown') && (
              <>🎁 <b>فترة تجربة مجانية</b> بكل المميزات لمدة {SAAS_TRIAL_DAYS} يوم من يوم إنشاء الحساب{saasPlan.status === 'trial' ? ` — باقي ${saasPlan.daysLeft} يوم` : ''}.
              بعدها البرنامج بيكمّل بالباقة المجانية لحد ما تشترك.</>
            )}
            {saasPlan.status === 'expired' && (
              <>⏳ <b>خلصت فترة التجربة</b> — البرنامج شغال دلوقتي بالباقة المجانية، وبياناتك كلها محفوظة.</>
            )}
            {saasPlan.status !== 'active' && (
              <div style={{ marginTop: 6 }}>
                للاشتراك: ابعت للمورّد إيميل حسابك <b dir="ltr">{accountEmail || '...'}</b>، وهيتفعّل عندك تلقائياً على كل أجهزتك خلال دقايق.
              </div>
            )}
          </div>
        )}

        {/* Tier Cards Grid — hidden in trial and SaaS builds (plan is derived, not picked) */}
        {!IS_TRIAL && !IS_SAAS && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14, marginBottom: 16 }}>
          {PLANS.map((tier) => {
            const active = getPlan(plan).id === tier.id;
            return (
              <div
                key={tier.id}
                style={{
                  border: active ? '2px solid var(--primary)' : '1px solid var(--line)',
                  borderRadius: 10,
                  padding: 16,
                  background: active ? 'rgba(15, 76, 92, 0.03)' : '#ffffff',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <b style={{ fontSize: 16 }}>{tier.name}</b>
                      {tier.hasAi && <Sparkles size={15} style={{ color: 'var(--primary)' }} />}
                    </div>
                    {tier.recommended && <span className="badge green" style={{ fontSize: 11 }}>موصى بها</span>}
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 5 }}>
                      <b style={{ fontSize: 18, color: 'var(--primary)' }}>{tier.priceMonthly}</b>
                      {tier.priceYearly && <span className="muted" style={{ fontSize: 12 }}>/ شهرياً</span>}
                    </div>
                    {tier.priceYearly && <div className="muted" style={{ fontSize: 12 }}>أو {tier.priceYearly} سنوياً</div>}
                  </div>
                  <p className="muted" style={{ fontSize: 13, margin: '0 0 12px 0', lineHeight: 1.6 }}>{tier.desc}</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, marginBottom: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#334155' }}>
                      <Check size={14} style={{ color: 'var(--green)' }} />
                      <span>الأساسيات: بيع وشراء ومخزون وعملاء وتقارير</span>
                    </div>
                    {tier.hasAi ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#0f4c5c', fontWeight: 600 }}>
                        <Sparkles size={14} style={{ color: 'var(--primary)' }} />
                        <span>الذكاء الاصطناعي مفعّل</span>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#64748b' }}>
                        <Lock size={14} style={{ color: '#94a3b8' }} />
                        <span>الذكاء الاصطناعي (غير متضمن)</span>
                      </div>
                    )}
                    {(tier.feats || []).slice(0, 5).map((f) => (
                      <div key={f} style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#334155' }}>
                        <Check size={14} style={{ color: 'var(--green)' }} />
                        <span>{FEAT_LABELS[f] || f}</span>
                      </div>
                    ))}
                    {(tier.extras || []).map((x) => (
                      <div key={x} style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#64748b' }}>
                        <Lock size={14} style={{ color: '#94a3b8' }} />
                        <span>{x} <small>(قريباً)</small></span>
                      </div>
                    ))}
                  </div>
                </div>
                <button
                  className={`btn ${active ? 'ghost' : ''}`}
                  disabled={active}
                  onClick={() => selectPlan(tier.id)}
                  style={{ width: '100%', borderRadius: 8, fontSize: 13 }}
                >
                  {active ? 'الباقة المفعلة حالياً' : `التحويل لـ ${tier.name}`}
                </button>
              </div>
            );
          })}
        </div>
        )}

        {/* License Activation Section (not in SaaS: accounts are activated server-side) */}
        {!IS_SAAS && (
        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14, marginTop: 14 }}>
          <div className="field">
            <label style={{ fontSize: 13, fontWeight: 600 }}>رمز التفعيل المشفّر (لتجديد الاشتراك أو التفعيل أوفلاين)</label>
            <textarea
              className="input"
              rows="2"
              value={activateInput}
              onChange={(e) => setActivateInput(e.target.value)}
              placeholder="أدخل رمز التفعيل هنا..."
              style={{ fontFamily: 'monospace', fontSize: 12, borderRadius: 8 }}
            />
          </div>
          {activateMsg && <p style={{ color: 'var(--red)', fontSize: 13, margin: '4px 0' }}>{activateMsg}</p>}
          <button className="btn accent" onClick={activate} disabled={!activateInput.trim()} style={{ borderRadius: 8 }}>
            تفعيل الترخيص
          </button>
        </div>
        )}
      </div>

      {/* Business & Pricing Information */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>البيانات العامة والتسعير</h2>
        <div className="field">
          <label>اسم المنشأة / النشاط (يظهر في الفواتير وشاشة الدخول)</label>
          <input
            className="input lg"
            value={bizName}
            onChange={(e) => setBizName(e.target.value)}
            placeholder="اسم الشركة أو المؤسسة"
          />
        </div>
        <div className="row">
          <div className="field">
            <label>سعر صرف الدولار (ج.م)</label>
            <input
              className="input lg"
              type="number"
              min="0"
              step="0.01"
              value={usdRate}
              onChange={(e) => setUsdRate(e.target.value)}
              placeholder="مثال: 48.5"
            />
          </div>
          <div className="field">
            <label>هامش الربح الافتراضي %</label>
            <input
              className="input lg"
              type="number"
              min="0"
              value={margin}
              onChange={(e) => setMargin(e.target.value)}
              placeholder="مثال: 30"
            />
          </div>
        </div>
        <p className="muted" style={{ fontSize: 12 }}>
          عند تسجيل تكلفة الصنف بالدولار، يتم احتساب سعر الشراء والبيع تلقائياً بالاعتماد على سعر الصرف ونسبة الهامش.
        </p>

        {/* Gemini AI Status (Locked - Not Editable by User) */}
        <div
          style={{
            marginTop: 18,
            marginBottom: 14,
            padding: '12px 14px',
            background: 'rgba(15, 76, 92, 0.05)',
            borderRadius: 10,
            border: '1px solid rgba(15, 76, 92, 0.15)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--primary)', marginBottom: 4 }}>
            <ShieldCheck size={16} />
            <span>محرك الذكاء الاصطناعي: Google Gemini 3.5 Flash-Lite</span>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6 }}>
            الربط مشفّر ومضبوط في بيئة النظام (.env). الذكاء الاصطناعي يعمل بوضع <b>التحليل والاستشارة فقط (Analyze-Only)</b> دون أي قدرة على تعديل أو حذف البيانات. إعدادات المفتاح محمية ومقفلة لمنع التعديل.
          </p>
        </div>

        <button className="btn big" onClick={saveGeneral}>
          حفظ الإعدادات العامة
        </button>
      </div>

      {/* Invoice Print Settings */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>بيانات الفاتورة المطبوعة</h2>
        <div className="field">
          <label>شعار المنشأة</label>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {shop.logo ? (
              <img
                src={shop.logo}
                alt="logo"
                style={{ height: 60, borderRadius: 6, border: '1px solid var(--line,#ddd)' }}
              />
            ) : (
              <span className="muted">لا يوجد شعار محدد</span>
            )}
            <input type="file" accept="image/*" onChange={onLogo} />
            {shop.logo && (
              <button className="btn ghost sm" onClick={() => setShop({ ...shop, logo: '' })}>
                إزالة الشعار
              </button>
            )}
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label>العنوان</label>
            <input
              className="input"
              value={shop.address}
              onChange={(e) => setShop({ ...shop, address: e.target.value })}
              placeholder="العنوان الكامل للمنشأة"
            />
          </div>
          <div className="field">
            <label>رقم الهاتف</label>
            <input
              className="input"
              inputMode="tel"
              value={shop.phone}
              onChange={(e) => setShop({ ...shop, phone: e.target.value })}
              placeholder="01xxxxxxxxx"
            />
          </div>
        </div>
        <div className="field">
          <label>سياسة الاسترجاع والاستبدال</label>
          <input
            className="input"
            value={shop.returnPolicy}
            onChange={(e) => setShop({ ...shop, returnPolicy: e.target.value })}
            placeholder="مثال: الاسترجاع خلال 14 يوماً مع تقديم أصل الفاتورة"
          />
        </div>
        <div className="field">
          <label>شروط الضمان</label>
          <input
            className="input"
            value={shop.warranty}
            onChange={(e) => setShop({ ...shop, warranty: e.target.value })}
            placeholder="مثال: ضمان لمدة عام ضد عيوب الصناعة"
          />
        </div>
        <div className="field">
          <label>رابط متابعة الصيانة (صفحة track.html على موقعك)</label>
          <input
            className="input"
            dir="ltr"
            value={shop.repairTrackUrl}
            onChange={(e) => setShop({ ...shop, repairTrackUrl: e.target.value })}
            placeholder="https://yourshop.example/track.html"
          />
          <small className="muted">يُستخدم في زرار «لينك المتابعة» بصفحة الصيانة ليتابع العميل حالة جهازه.</small>
        </div>
        <button className="btn" onClick={saveShop}>
          حفظ بيانات الفاتورة
        </button>
      </div>

      {/* Security: Operation Password */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>أمان العمليات والإلغاء</h2>
        <div className="field">
          <label>كلمة سر الإلغاء والحذف (اختياري)</label>
          <input
            className="input lg"
            type="password"
            value={opPassword}
            onChange={(e) => setOpPassword(e.target.value)}
            placeholder="اتركها فارغة لتعطيل طلب التأكيد"
          />
          <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>
            عند تحديد كلمة سر، يُشترط إدخالها قبل إلغاء أي فاتورة أو استرجاع حركة محاسبية لحماية السجلات من التلاعب.
          </p>
        </div>
        <button className="btn" onClick={saveGeneral}>
          حفظ كلمة السر
        </button>
      </div>

      {/* WhatsApp Integration */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>تكامل واتساب للفواتير</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          فتح واتساب تلقائياً بنص الفاتورة عند إتمام عمليات البيع للعملاء المسجلين.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', marginTop: 8 }}>
          <input
            type="checkbox"
            checked={waAuto}
            onChange={toggleWaAuto}
            style={{ width: 20, height: 20, accentColor: 'var(--primary)' }}
          />
          <b>{waAuto ? 'مفعل' : 'معطل'}</b>
        </label>
      </div>

      {/* WhatsApp message templates */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>قوالب رسائل واتساب</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          عدّل صيغة الرسائل بكلماتك. المتغيّرات التالية تتعبّأ تلقائياً لكل عميل:{' '}
          {WA_TPL_VARS.map((v) => (
            <code key={v.key} style={{ margin: '0 3px', background: 'var(--chip,#eef4f6)', borderRadius: 4, padding: '1px 5px' }} title={v.desc}>{v.key}</code>
          ))}
        </p>

        <div className="field">
          <label>قالب تذكير الدين</label>
          <textarea className="input" rows={4} value={waTpl.debt}
            onChange={(e) => setWaTpl({ ...waTpl, debt: e.target.value })} />
        </div>
        <div className="field">
          <label>قالب العرض الترويجي</label>
          <textarea className="input" rows={4} value={waTpl.promo}
            onChange={(e) => setWaTpl({ ...waTpl, promo: e.target.value })} />
        </div>
        <div className="field">
          <label>تذييل رسالة الفاتورة</label>
          <input className="input" value={waTpl.invoiceFooter}
            onChange={(e) => setWaTpl({ ...waTpl, invoiceFooter: e.target.value })} />
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={saveWaTpl}>حفظ القوالب</button>
          <button className="btn ghost" onClick={() => setWaTpl({ debt: WA_TPL_DEFAULTS.debt, promo: WA_TPL_DEFAULTS.promo, invoiceFooter: WA_TPL_DEFAULTS.invoiceFooter })}>
            استعادة الافتراضي
          </button>
        </div>
      </div>

      {/* AI (Gemini) API key */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>مفتاح الذكاء الاصطناعي (Google Gemini)</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          لازم مفتاح Gemini عشان تشتغل <b>قراءة فواتير الموردين بالصورة</b> و<b>المساعد الذكي</b>.
          احصل على مفتاح مجاني من{' '}
          <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>
          {' '}والصقه هنا. يُحفظ على هذا الجهاز فقط ولا يُرفع للسحابة.
          {!isAiAllowed(plan) && <> <b style={{ color: 'var(--amber)' }}>(متاح في باقة Pro)</b></>}
        </p>
        <div className="field">
          <label>مفتاح API</label>
          <input
            className="input"
            dir="ltr"
            type="password"
            autoComplete="off"
            value={aiKey}
            onChange={(e) => setAiKey(e.target.value)}
            placeholder="AIza..."
          />
        </div>
        <button className="btn" onClick={saveAiKey}>حفظ المفتاح</button>
      </div>

      {/* Electronic payment link (Vodafone Cash / InstaPay / bank) */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>الدفع الإلكتروني (فودافون كاش / إنستاباي)</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          بياناتك دي بتظهر للعميل في رسالة واتساب وفي <b>لينك الدفع</b>. البرنامج مش بوابة دفع —
          مفيش تأكيد تلقائي: العميل بيحوّل ويبعت صورة الإيصال، وانت بتسجّل الدفعة بنفسك في النظام.
          بتتحفظ على هذا الجهاز فقط.
        </p>
        <div className="row">
          <div className="field"><label>رقم فودافون كاش</label>
            <input className="input" dir="ltr" value={pay.vodafoneCash} onChange={(e) => setPay({ ...pay, vodafoneCash: e.target.value })} placeholder="01001234567" /></div>
          <div className="field"><label>عنوان إنستاباي (IPA)</label>
            <input className="input" dir="ltr" value={pay.instapay} onChange={(e) => setPay({ ...pay, instapay: e.target.value })} placeholder="khaled@instapay" /></div>
        </div>
        <div className="field"><label>رابط إنستاباي للدفع (اختياري)</label>
          <input className="input" dir="ltr" value={pay.instapayLink} onChange={(e) => setPay({ ...pay, instapayLink: e.target.value })} placeholder="https://ipn.eg/..." /></div>
        <div className="field"><label>تحويل بنكي (اسم البنك + الحساب)</label>
          <input className="input" value={pay.bank} onChange={(e) => setPay({ ...pay, bank: e.target.value })} placeholder="بنك مصر — 1234567890" /></div>
        <div className="field"><label>ملاحظة تظهر للعميل (اختياري)</label>
          <input className="input" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} placeholder="الدفع خلال 24 ساعة من فضلك" /></div>
        <div className="field"><label>رابط صفحة الدفع (pay.html المرفوعة على موقعك)</label>
          <input className="input" dir="ltr" value={pay.payUrl} onChange={(e) => setPay({ ...pay, payUrl: e.target.value })} placeholder="https://yourshop.example/pay.html" /></div>
        <button className="btn" onClick={savePay}>حفظ بيانات الدفع</button>
      </div>

      {/* ETA — Egyptian e-invoice */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>الفاتورة الإلكترونية (مصلحة الضرائب - ETA)</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          بيانات المنشأة المطلوبة لتوليد مستند الفاتورة الإلكترونية. التوقيع بالتوكن والرفع يتمّان خارج البرنامج —
          راجع <NavLink to="/guide">الدليل</NavLink>.
        </p>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: '6px 0 10px' }}>
          <input type="checkbox" checked={!!eta.enabled} onChange={(e) => setEta({ ...eta, enabled: e.target.checked })}
            style={{ width: 20, height: 20, accentColor: 'var(--primary)' }} />
          <b>{eta.enabled ? 'مفعّلة — يظهر زر تصدير ETA في الفاتورة' : 'غير مفعّلة'}</b>
        </label>
        <div className="row">
          <div className="field"><label>الرقم الضريبي (TRN) *</label>
            <input className="input" dir="ltr" value={eta.trn} onChange={(e) => setEta({ ...eta, trn: e.target.value })} placeholder="123456789" /></div>
          <div className="field"><label>كود النشاط الضريبي *</label>
            <input className="input" dir="ltr" value={eta.activityCode} onChange={(e) => setEta({ ...eta, activityCode: e.target.value })} placeholder="4651" /></div>
        </div>
        <div className="row">
          <div className="field"><label>اسم المنشأة في المصلحة (افتراضي: اسم المحل)</label>
            <input className="input" value={eta.name} onChange={(e) => setEta({ ...eta, name: e.target.value })} placeholder={bizName} /></div>
          <div className="field"><label>كود الضريبة الفرعي (VAT)</label>
            <input className="input" dir="ltr" value={eta.taxSubType} onChange={(e) => setEta({ ...eta, taxSubType: e.target.value })} placeholder="V009" /></div>
        </div>
        <div className="row">
          <div className="field"><label>كود الفرع (branchID)</label>
            <input className="input" dir="ltr" value={eta.branchID} onChange={(e) => setEta({ ...eta, branchID: e.target.value })} placeholder="0" /></div>
          <div className="field"><label>المحافظة</label>
            <input className="input" value={eta.governate} onChange={(e) => setEta({ ...eta, governate: e.target.value })} placeholder="القاهرة" /></div>
        </div>
        <div className="row">
          <div className="field"><label>المدينة / المنطقة</label>
            <input className="input" value={eta.regionCity} onChange={(e) => setEta({ ...eta, regionCity: e.target.value })} placeholder="مدينة نصر" /></div>
          <div className="field"><label>الشارع</label>
            <input className="input" value={eta.street} onChange={(e) => setEta({ ...eta, street: e.target.value })} placeholder="شارع ..." /></div>
        </div>
        <div className="field"><label>رقم المبنى</label>
          <input className="input" dir="ltr" value={eta.buildingNumber} onChange={(e) => setEta({ ...eta, buildingNumber: e.target.value })} placeholder="12" /></div>
        <button className="btn" onClick={saveEta}>حفظ إعدادات الفاتورة الإلكترونية</button>
      </div>

      {/* VAT / Tax Settings */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>إعدادات ضريبة القيمة المضافة (VAT)</h2>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', margin: '8px 0' }}>
          <input
            type="checkbox"
            checked={tax.enabled}
            onChange={(e) => setTax({ ...tax, enabled: e.target.checked })}
            style={{ width: 20, height: 20, accentColor: 'var(--primary)' }}
          />
          <b>{tax.enabled ? 'الضريبة مفعلة' : 'الضريبة معطلة'}</b>
        </label>
        <div className="row">
          <div className="field">
            <label>مسمى الضريبة</label>
            <input
              className="input"
              value={tax.name}
              onChange={(e) => setTax({ ...tax, name: e.target.value })}
              placeholder="ضريبة القيمة المضافة"
            />
          </div>
          <div className="field">
            <label>النسبة المئوية %</label>
            <input
              className="input lg"
              type="number"
              min="0"
              step="0.01"
              value={tax.rate}
              onChange={(e) => setTax({ ...tax, rate: e.target.value })}
              placeholder="14"
            />
          </div>
        </div>
        <button className="btn" onClick={saveTax}>
          حفظ الإعدادات الضريبية
        </button>
      </div>

      {/* System Alerts & Limits */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>التنبيهات وحدود الائتمان</h2>
        <div className="row">
          <div className="field">
            <label>تنبيه اقتراب الصلاحية (أيام)</label>
            <input
              className="input"
              type="number"
              min="1"
              value={alerts.nearExpiryDays}
              onChange={(e) => setAlerts({ ...alerts, nearExpiryDays: e.target.value })}
            />
          </div>
          <div className="field">
            <label>اعتبار المديونية متأخرة بعد (أيام)</label>
            <input
              className="input"
              type="number"
              min="1"
              value={alerts.overdueDays}
              onChange={(e) => setAlerts({ ...alerts, overdueDays: e.target.value })}
            />
          </div>
        </div>
        <div className="field">
          <label>فترة الائتمان الافتراضية للمبيعات الآجلة (أيام)</label>
          <input
            className="input"
            type="number"
            min="0"
            value={alerts.creditDays}
            onChange={(e) => setAlerts({ ...alerts, creditDays: e.target.value })}
            placeholder="30"
          />
        </div>
        <div className="field">
          <label>نسبة الخصم المشروطة بموافقة الإدارة % (0 = بدون)</label>
          <input
            className="input"
            type="number"
            min="0"
            value={alerts.discountApprovalPct}
            onChange={(e) => setAlerts({ ...alerts, discountApprovalPct: e.target.value })}
            placeholder="مثال: 10"
          />
        </div>
        <div className="field">
          <label>منع البيع بأكثر من الرصيد المتاح (البيع بالسالب)</label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', marginTop: 4 }}>
            <input
              type="checkbox"
              checked={preventOversell}
              onChange={async (e) => { setPreventOversell(e.target.checked); await setSetting('preventOversell', e.target.checked); }}
              style={{ width: 20, height: 20, accentColor: 'var(--primary)' }}
            />
            <b>{preventOversell ? 'مفعل — لا يُباع إلا بالرصيد الموجب' : 'معطل — يسمح بالبيع بالسالب'}</b>
          </label>
        </div>
        <div className="field">
          <label>قيمة نقطة الولاء بالعملة المحلية عند الاستبدال</label>
          <input
            className="input"
            type="number"
            min="0"
            step="0.1"
            value={alerts.pointEGP}
            onChange={(e) => setAlerts({ ...alerts, pointEGP: e.target.value })}
            placeholder="1"
          />
        </div>
        <button className="btn" onClick={saveAlerts}>
          حفظ إعدادات التنبيهات والائتمان
        </button>
      </div>

      {/* Software Updates */}
      <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
        <h2 style={{ fontSize: 17, marginTop: 0 }}>تحديثات النظام</h2>
        <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>
          يقوم النظام بمزامنة التحديثات البرمجية والتحسينات الدورية تلقائياً عند الاتصال بالشبكة.
        </p>
        <button className="btn" onClick={checkUpdate}>
          التحقق من وجود تحديثات الآن
        </button>
      </div>

      <Toast msg={toast} />
    </>
  );
}
