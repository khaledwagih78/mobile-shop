import { useState, useRef, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSetting, setSetting, clearBusinessData } from '../db';
import { exportBackup, importBackup } from '../backup';
import { uploadCloudBackup, listCloudBackups, restoreCloudBackup, deleteCloudBackup, cloudBackupConfigured } from '../cloudBackup';
import { IS_SAAS, cloudConfigured } from '../supabase';
import { fmtDate } from '../utils';
import { useSyncStatus, triggerSync, markRestoreNeedsFullPush } from '../sync';
import { Toast } from '../components/UI';

function relTime(iso) {
  if (!iso) return'لم يتم بعد';
  const m = Math.floor((Date.now() - new Date(iso)) / 60_000);
  if (m < 1) return'الآن';
  if (m < 60) return`منذ ${m} دقيقة`;
  const h = Math.floor(m / 60);
  if (h < 24) return`منذ ${h} ساعة`;
  return`منذ ${Math.floor(h / 24)} يوم`;
}

export default function Backup() {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const fileRef = useRef(null);

  const lastBackupAt = useLiveQuery(() => getSetting('lastBackupAt', null), [], undefined);
  const reminderDays = useLiveQuery(() => getSetting('backupReminderDays', 7), [], 7);
  const autoBackup = useLiveQuery(() => getSetting('autoBackup', false), [], false);
  const itemsCount = useLiveQuery(() => db.items.count(), [], 0);
  const invCount = useLiveQuery(() => db.invoices.count(), [], 0);
  const sync = useSyncStatus();
  const pending = useLiveQuery(() => db.syncQueue.where('synced').equals(0).count(), [], 0);

  // ---- cloud backup state ----
  const cloudOn = cloudBackupConfigured();
  const [cloudPw, setCloudPw] = useState('');
  const [cloudList, setCloudList] = useState(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const lastCloud = useLiveQuery(() => getSetting('lastCloudBackupAt', null), [], undefined);
  const autoCloud = useLiveQuery(() => getSetting('autoCloudBackup', false), [], false);
  const cloudDays = useLiveQuery(() => getSetting('cloudBackupDays', 1), [], 1);

  useEffect(() => { getSetting('cloudBackupPw', '').then((v) => setCloudPw(v || '')); }, []);

  const show = (m) => { setToast(m); setTimeout(() => setToast(''), 3000); };

  const saveCloudPw = (v) => { setCloudPw(v); setSetting('cloudBackupPw', v).catch(() => {}); };

  const refreshCloud = async () => {
    try { setCloudList(await listCloudBackups()); }
    catch (e) { show('خطأ: ' + e.message); setCloudList([]); }
  };
  useEffect(() => { if (cloudOn) refreshCloud(); /* eslint-disable-next-line */ }, [cloudOn]);

  const doCloudUpload = async () => {
    if (!cloudPw.trim()) { show('أدخل كلمة سر التشفير للنسخة السحابية أولاً'); return; }
    setCloudBusy(true);
    try { await uploadCloudBackup(cloudPw.trim()); show('تم رفع نسخة مشفّرة للسحابة'); await refreshCloud(); }
    catch (e) { show('خطأ: ' + e.message); }
    setCloudBusy(false);
  };

  const doCloudRestore = async (name) => {
    if (!confirm('الاسترجاع سيستبدل كل البيانات الحالية بالنسخة السحابية المختارة. متابعة؟')) return;
    setCloudBusy(true);
    try {
      const date = await restoreCloudBackup(name, cloudPw.trim() || null);
      show(`تم استرجاع نسخة بتاريخ ${fmtDate(date)} — أعد تسجيل الدخول`);
      setTimeout(() => location.reload(), 2000);
    } catch (e) { show('خطأ: ' + e.message); }
    setCloudBusy(false);
  };

  const doCloudDelete = async (name) => {
    if (!confirm('حذف هذه النسخة من السحابة نهائياً؟')) return;
    try { await deleteCloudBackup(name); await refreshCloud(); show('تم حذف النسخة'); }
    catch (e) { show('خطأ: ' + e.message); }
  };

  const doExport = async () => {
    setBusy(true);
    try {
      await exportBackup(pw.trim() || null);
      show('تم تنزيل النسخة الاحتياطية بنجاح');
    } catch (e) { show('خطأ:' + e.message); }
    setBusy(false);
  };

  const doImport = async (file) => {
    if (!file) return;
    if (!confirm('الاسترجاع سيستبدل كل البيانات الحالية بالنسخة المختارة. هل ترغب في المتابعة؟')) return;
    setBusy(true);
    try {
      const date = await importBackup(file, pw.trim() || null);
      // SaaS: upload ALL restored rows to the account (they keep old edit times).
      if (IS_SAAS) markRestoreNeedsFullPush();
      show(`تم استرجاع نسخة بتاريخ ${fmtDate(date)} — أعد تسجيل الدخول`);
      setTimeout(() => location.reload(), 2000);
    } catch (e) { show('خطأ:' + e.message); }
    setBusy(false);
    fileRef.current.value ='';
  };

  return (
    <>
      <div className="page-head"><h1>النسخ الاحتياطي</h1></div>

      <div className="grid-2">
        <div className="card">
          <h3 style={{ marginBottom: 10 }}>نسخ احتياطي الآن</h3>
          <p className="muted">يتم تنزيل ملف يحتوي كل بياناتك ({itemsCount} صنف، {invCount} فاتورة). احفظه على Google Drive أو أرسله لنفسك على Gmail / واتساب.</p>
          <div className="field">
            <label>كلمة سر التشفير (اختياري — موصى به)</label>
            <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)}
              placeholder="اتركها فارغة لنسخة بدون تشفير" />
          </div>
          <button className="btn big block" onClick={doExport} disabled={busy}>نسخ احتياطي الآن</button>
          <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
            {lastBackupAt
              ? <>آخر نسخة احتياطية: <b>{fmtDate(lastBackupAt)}</b> ({relTime(lastBackupAt)})</>
              : <b style={{ color:'var(--red,#d33)' }}>لم تقم بأي نسخة احتياطية بعد.</b>}
          </p>
          <div className="field" style={{ marginTop: 10 }}>
            <label>ذكّرني بالنسخ الاحتياطي كل (أيام)</label>
            <input className="input" type="number" min="1" value={reminderDays}
              onChange={(e) => setSetting('backupReminderDays', Math.max(1, Number(e.target.value) || 7))} />
          </div>
          <label style={{ display:'flex', alignItems:'center', gap: 8, cursor:'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={!!autoBackup} onChange={(e) => setSetting('autoBackup', e.target.checked)} style={{ width: 18, height: 18 }} />
            نسخة احتياطية تلقائية عند فتح التطبيق إذا تأخرت (تُنزَّل بدون تشفير)
          </label>
        </div>

        <div className="card">
          <h3 style={{ marginBottom: 10 }}>استرجاع البيانات</h3>
          <p className="muted">اختر ملف نسخة احتياطية لاسترجاعه أو لنقل البيانات لجهاز جديد. إن كانت النسخة مشفّرة أدخل كلمة السر في الخانة المجاورة أولاً.</p>
          <input ref={fileRef} type="file" accept=".json,.kerp" style={{ display:'none' }}
            onChange={(e) => doImport(e.target.files[0])} />
          <button className="btn ghost big block" onClick={() => fileRef.current.click()} disabled={busy}>اختيار ملف واسترجاع</button>
        </div>
      </div>

      <div className="section-title">النسخ الاحتياطي السحابي (مشفّر)</div>
      {!cloudOn && IS_SAAS ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            بياناتك بتتحفظ <b>تلقائياً</b> في سحابة حسابك مع كل مزامنة، وتقدر تفتحها من أي جهاز
            بتسجيل الدخول بنفس الحساب — مش محتاج تعمل نسخة يدوي. ولو عايز نسخة على جهازك كمان،
            استخدم «نسخ احتياطي الآن» اللي فوق.
          </p>
        </div>
      ) : !cloudOn ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            النسخ السحابي يحتاج تفعيل <b>حساب المالك</b> في Supabase (بيانات
            <code> VITE_SUPABASE_OWNER_EMAIL / PASSWORD</code> في ملف <code>.env</code>) وإنشاء
            مخزن <code>backups</code>. بعد التفعيل تقدر ترفع نسخك المشفّرة للسحابة وتسترجعها من أي جهاز.
          </p>
        </div>
      ) : (
        <div className="card">
          <p className="muted" style={{ marginTop: 0 }}>
            ترفع نسخة <b>مشفّرة</b> من بياناتك لمخزن خاص لا يصل إليه غير حسابك — فلا يضيع عملك
            لو باظ الجهاز. التشفير بكلمة السر دي (تُحفظ على هذا الجهاز فقط).
          </p>
          <div className="row">
            <div className="field" style={{ flex: 1 }}>
              <label>كلمة سر تشفير النسخة السحابية *</label>
              <input className="input" type="password" value={cloudPw} onChange={(e) => saveCloudPw(e.target.value)}
                placeholder="مطلوبة لتشفير النسخة" />
            </div>
            <div className="field" style={{ alignSelf: 'flex-end' }}>
              <button className="btn big" onClick={doCloudUpload} disabled={cloudBusy}>☁️ ارفع نسخة الآن</button>
            </div>
          </div>
          <p className="muted" style={{ margin: '2px 0 10px' }}>
            {lastCloud ? <>آخر نسخة سحابية: <b>{fmtDate(lastCloud)}</b> ({relTime(lastCloud)})</>
              : <b style={{ color: 'var(--red,#d33)' }}>لا توجد نسخة سحابية بعد.</b>}
          </p>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={!!autoCloud} onChange={(e) => setSetting('autoCloudBackup', e.target.checked)} style={{ width: 18, height: 18 }} />
            رفع تلقائي للسحابة عند فتح التطبيق إذا تأخّر
          </label>
          <div className="field" style={{ marginTop: 8, maxWidth: 240 }}>
            <label>كل كام يوم (للرفع التلقائي)</label>
            <input className="input" type="number" min="1" value={cloudDays}
              onChange={(e) => setSetting('cloudBackupDays', Math.max(1, Number(e.target.value) || 1))} />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, marginBottom: 6 }}>
            <b>النسخ المتاحة في السحابة</b>
            <button className="btn ghost sm" onClick={refreshCloud} disabled={cloudBusy}>تحديث</button>
          </div>
          {cloudList === null ? (
            <p className="muted">...جاري التحميل</p>
          ) : cloudList.length === 0 ? (
            <p className="muted">لا توجد نسخ مرفوعة.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {cloudList.map((f) => (
                <div key={f.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderBottom: '1px solid var(--line)' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="num" style={{ fontSize: 12, direction: 'ltr', textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</div>
                    {f.created_at && <div className="muted" style={{ fontSize: 11 }}>{fmtDate(f.created_at)}</div>}
                  </div>
                  <button className="btn sm" onClick={() => doCloudRestore(f.name)} disabled={cloudBusy}>استرجاع</button>
                  <button className="btn ghost sm" style={{ color: 'var(--red,#d33)' }} onClick={() => doCloudDelete(f.name)}>حذف</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="section-title">المزامنة السحابية (Supabase)</div>
      <div className="card">
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap: 12 }}>
          <div>
            {sync.state ==='syncing' && <span className="badge amber">جاري المزامنة...</span>}
            {sync.state ==='ok'      && <span className="badge green">مزامن — {relTime(sync.at)}</span>}
            {sync.state ==='error'   && <span className="badge red">خطأ في المزامنة</span>}
            {sync.state ==='offline' && <span className="badge gray">غير متصل بالإنترنت</span>}
            {sync.state ==='idle'    && <span className="badge gray">في انتظار المزامنة</span>}
            {sync.error && (
              <pre className="muted" style={{ fontSize: 11, marginTop: 6, direction:'ltr', whiteSpace:'pre-wrap', maxWidth: 500, background:'#fee', padding: 8, borderRadius: 6, border:'1px solid #fcc' }}>{sync.error}</pre>
            )}
          </div>
          <button
            className="btn"
            onClick={triggerSync}
            disabled={sync.state ==='syncing' || !navigator.onLine}
          >زامن الآن</button>
        </div>
        <p className="muted" style={{ marginTop: 10 }}>
          {pending > 0
            ?`${pending} عملية محلية بانتظار الرفع — تتزامن تلقائياً كل 30 ثانية وعند عودة الإنترنت.`
            :'كل البيانات مزامنة مع السحابة. يمكنك فتح التطبيق من أي جهاز وستجد نفس البيانات.'}
        </p>
      </div>

      <div className="section-title">إعادة تهيئة البيانات</div>
      <div className="card" style={{ borderColor:'var(--red, #d33)' }}>
        {cloudConfigured ? <div role="status">
          <b>التفريغ المحلي موقوف في النسخة المرتبطة بالسحابة.</b>
          <p className="muted">تفريغ جهاز واحد لا يحذف من السحابة، وكان ممكن يرجّع السجلات القديمة. احفظ نسخة احتياطية قبل طلب بداية جديدة. لم نحذف أي سجلات.</p>
        </div> : <>
        <p className="muted" style={{ marginTop: 0 }}>
          حذف كافة البيانات التشغيلية على هذا الجهاز (الأصناف، الفواتير، العملاء، الموردين، المصروفات،
          والقيود المحاسبية) لتهيئة النظام لبدء إدخال السجلات الفعلية للمنشأة.
          <br />تبقى بيانات المستخدمين، الإعدادات، الفروع، والحقول المخصصة محفوظة دون حذف.
          <br /><b style={{ color:'var(--red,#d33)' }}>هذا الإجراء نهائي ولا يمكن التراجع عنه — يُوصى بالاحتفاظ بنسخة احتياطية أولاً.</b>
        </p>
        <button className="btn danger"
          onClick={async () => {
            if (!confirm('تأكيد: هل ترغب حقاً في تفريغ كافة البيانات التشغيلية على هذا الجهاز؟ لا يمكن التراجع عن هذه العملية.')) return;
            if (!confirm('تأكيد نهائي: سيتم مسح كافة الفواتير والأصناف والعملاء. هل أنت متأكد تماماً؟')) return;
            await clearBusinessData();
            show('تم تفريغ البيانات التشغيلية بنجاح');
            setTimeout(() => window.location.reload(), 1000);
          }}>
          تفريغ السجلات والبدء من جديد
        </button>
        </>}
      </div>

      <Toast msg={toast} />
    </>
  );
}
