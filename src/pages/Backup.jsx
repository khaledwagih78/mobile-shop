import { useState, useRef, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSetting, setSetting, clearBusinessData } from '../db';
import { exportBackup, importBackup, verifyBackup, testRestore } from '../backup';
import { readRecoveryHistory, subscribeRecoveryHistory, recoveryScope } from '../backupHistory';
import { uploadCloudBackup, listCloudBackups, restoreCloudBackup, deleteCloudBackup, cloudBackupConfigured } from '../cloudBackup';
import { IS_SAAS, cloudConfigured } from '../supabase';
import { fmtDate } from '../utils';
import { useSyncStatus, triggerSync } from '../sync';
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

const kindLabels = {
  download:'تنزيل محلي', checkpoint:'نسخة ما قبل التحديث', upload:'رفع سحابي مستقل',
  verify:'فحص ملف', drill:'تجربة استعادة وهمية', restore:'استرجاع فعلي', cloudRestore:'استرجاع من السحابة',
  sync:'مزامنة', prune:'تنظيف النسخ الدوّارة',
};
const statusLabels = {
  attempt:'بدء محاولة', initiated:'بدأ طلب التنزيل (الحفظ غير مؤكد)', uploaded:'نجح الرفع',
  verified:'نجح فحص الملف', failed:'فشل', passed:'نجح الاختبار التجريبي',
  completed:'نجح الاسترجاع الفعلي', syncing:'بدأت محاولة', ok:'نجحت المزامنة',
  error:'فشلت المزامنة', offline:'غير متصل', idle:'لا توجد محاولة',
};
const reasonLabels = {
  password:'كلمة السر أو التشفير', timeout:'انتهاء المهلة', pending:'عمليات معلّقة / تعارضات',
  auth:'تسجيل الدخول أو الصلاحيات', account:'ربط حساب مختلف', format:'صيغة الملف أو بنيته',
  network:'الاتصال بالشبكة', storage:'التخزين أو المساحة', unknown:'سبب آخر (راجع رسالة العملية)',
};
const historyDate = event => event?.at ? fmtDate(event.at) : 'غير مسجل على هذا الجهاز';
const historyFailure = event => event ? historyDate(event) + ' — ' + (reasonLabels[event.reason] || reasonLabels.unknown) : historyDate(null);

export default function Backup() {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const fileRef = useRef(null);
  const verifyRef = useRef(null);
  const [verification, setVerification] = useState(null);
  const [, refreshHistory] = useState(0);
  useEffect(() => subscribeRecoveryHistory(() => refreshHistory(n => n + 1)), []);
  const history = readRecoveryHistory();
  const latest = history.latest;

  const lastBackupAt = useLiveQuery(() => getSetting('lastBackupAt', null), [], undefined);
  const reminderDays = useLiveQuery(() => getSetting('backupReminderDays', 7), [], 7);
  const autoBackup = useLiveQuery(() => getSetting('autoBackup', false), [], false);
  const itemsCount = useLiveQuery(() => db.items.count(), [], 0);
  const invCount = useLiveQuery(() => db.invoices.count(), [], 0);
  const sync = useSyncStatus();
  const pending = useLiveQuery(() => db.syncQueue.where('synced').equals(0).count(), [], 0);
  const conflicts = useLiveQuery(() => db.syncQueue.where('synced').equals(2).count(), [], 0);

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
    if (pending || conflicts) { show('راجع العمليات المعلقة والتعارضات أولاً'); return; }
    if (!confirm('الاسترجاع سيستبدل كل البيانات الحالية بالنسخة السحابية المختارة. هذا ليس اختبار استعادة. متابعة؟')) return;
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

  const doExport = async (checkpoint = false) => {
    if (checkpoint && !pw.trim()) { show('أدخل كلمة سر خاصة بالنسخة قبل إنشاء نقطة الاسترداد'); return; }
    setBusy(true);
    try {
      const res = await exportBackup(pw.trim() || null, { checkpoint });
      show('بدأ طلب تنزيل الملف؛ تأكد من وجوده واحفظه في مكان مستقل');
      if (res.snapshot.pending || res.snapshot.conflicts) {
        show('بدأ التنزيل، لكن الملف لا يحفظ طابور المزامنة أو التسليم المعلّق');
      }
    } catch (e) { show('خطأ:' + e.message); }
    setBusy(false);
  };

  const doVerify = async (file) => {
    if (!file) return;
    setBusy(true);
    setVerification(null);
    const scope = recoveryScope();
    try {
      const result = await verifyBackup(file, pw.trim() || null);
      setVerification({ ...result, scope });
      show('نجح فحص الملف دون استرجاع أو تغيير بيانات المتجر');
    } catch (e) { show('خطأ: ' + e.message); }
    finally { setBusy(false); if (verifyRef.current) verifyRef.current.value = ''; }
  };

  const doDrill = async () => {
    setBusy(true);
    try {
      await testRestore();
      show('نجح اختبار استعادة بيانات وهمية؛ لم تتغير بيانات المتجر');
    } catch (e) { show('خطأ: ' + e.message); }
    finally { setBusy(false); }
  };

  const doImport = async (file) => {
    if (!file) return;
    if (cloudConfigured && (pending || conflicts)) { show('راجع العمليات المعلقة والتعارضات أولاً'); return; }
    if (!confirm('الاسترجاع سيستبدل كل البيانات الحالية بالنسخة المختارة. هذا ليس اختبار استعادة. هل ترغب في المتابعة؟')) return;
    setBusy(true);
    try {
      const date = await importBackup(file, pw.trim() || null);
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
          <p className="muted">إنشاء ملف بيانات ({itemsCount} صنف، {invCount} فاتورة)، دون طابور المزامنة المحلي أو مسودات المتصفح غير المحفوظة. تأكد من حفظ الملف المشفّر خارج هذا الجهاز.</p>
          <div className="field">
            <label>كلمة سر التشفير (اختياري — موصى به)</label>
            <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)}
              placeholder="اتركها فارغة لنسخة بدون تشفير" />
          </div>
          <button className="btn big block" onClick={() => doExport(false)} disabled={busy}>نسخ احتياطي الآن</button>
          <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
            {lastBackupAt
              ? <>آخر طلب تنزيل مسجل في الإعدادات: <b>{fmtDate(lastBackupAt)}</b> ({relTime(lastBackupAt)})</>
              : <b style={{ color:'var(--red,#d33)' }}>لم يسجل طلب تنزيل سابق.</b>}
          </p>
          <div className="field" style={{ marginTop: 10 }}>
            <label>ذكّرني بالنسخ الاحتياطي كل (أيام)</label>
            <input className="input" type="number" min="1" value={reminderDays}
              onChange={(e) => setSetting('backupReminderDays', Math.max(1, Number(e.target.value) || 7))} />
          </div>
          <label style={{ display:'flex', alignItems:'center', gap: 8, cursor:'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={!!autoBackup} onChange={(e) => setSetting('autoBackup', e.target.checked)} style={{ width: 18, height: 18 }} />
            طلب تنزيل تلقائي عند فتح التطبيق إذا تأخر (بدون تشفير؛ قد يمنعه المتصفح)
          </label>
        </div>

        <div className="card">
          <h3 style={{ marginBottom: 10 }}>استرجاع البيانات</h3>
          <p className="muted">الاسترجاع الفعلي سيستبدل البيانات. لا تستخدمه للتجربة أو للتحقق من النسخة؛ استخدم الفحص والاختبار الآمن أدناه. للنسخة المشفّرة أدخل كلمة السر في الخانة المجاورة.</p>
          <input ref={fileRef} type="file" accept=".json,.kerp" style={{ display:'none' }}
            onChange={(e) => doImport(e.target.files[0])} />
          <button className="btn ghost big block" onClick={() => fileRef.current.click()} disabled={busy}>اختيار ملف واسترجاع</button>
        </div>
      </div>

      <div className="section-title">نقطة الاسترداد واختبار آمن قبل التحديث</div>
      <div className="card">
        <p>أنشئ نسخة مشفّرة مستقلة باسم خاص قبل التحديث أو إعادة التهيئة، واحتفظ بالملف في مكان منفصل عن النسخ السحابية الدوّارة (آخر 10 ملفات). لا يمكن للبرنامج التأكد من حفظه خارج هذا الجهاز.</p>
        <p className="muted">أدخل كلمة سر التشفير في خانة النسخ المحلي بالأعلى. راجع المزامنة وأي تعارضات قبل إنشاء النقطة. بعد التنزيل، اختر نفس الملف لفحصه دون استرجاع.</p>
        <div style={{ display:'flex', flexWrap:'wrap', gap:8 }}>
          <button className="btn" onClick={() => doExport(true)} disabled={busy || (cloudConfigured && pending > 0) || conflicts > 0}>إنشاء نسخة مستقلة قبل التحديث</button>
          <input ref={verifyRef} type="file" accept=".json,.kerp" style={{ display:'none' }}
            onChange={e => doVerify(e.target.files[0])} />
          <button className="btn ghost" onClick={() => verifyRef.current.click()} disabled={busy}>فحص ملف دون استرجاع</button>
          <button className="btn ghost" onClick={doDrill} disabled={busy}>اختبار استعادة بيانات وهمية</button>
        </div>
        <p className="muted">الاختبار ينشئ نسخة مشفّرة ويستعيدها في قاعدة مؤقتة منفصلة ببيانات وهمية، ولا يستعيد ملف المتجر أو يختبر مزامنته.</p>
        <p>آخر طلب تنزيل لنقطة الاسترداد: {historyDate(latest['checkpoint:initiated'])}<br />
          آخر فحص لملف نقطة استرداد: {historyDate(latest['checkpoint:verified'])}<br />
          آخر اختبار استعادة وهمية ناجح: {historyDate(latest['drill:passed'])}</p>
        {verification?.scope === recoveryScope() && (
          <div role="status" style={{ padding:8, background:'var(--bg)' }}>
            <b>الفحص ناجح دون تغيير البيانات الحالية</b>
            <p>تاريخ الملف: {fmtDate(verification.exportedAt)} — {verification.isEncrypted ? 'مشفّر وتم فك تشفيره بنجاح' : 'غير مشفّر؛ لا توجد مصادقة تشفيرية'}</p>
            <p>الجداول: {Object.keys(verification.counts).length}؛ الأصناف: {verification.counts.items ?? 'غير متاح'}؛ الفواتير: {verification.counts.invoices ?? 'غير متاح'}</p>
            <p>عمليات معلقة عند النسخ: {verification.pending ?? 'غير معلوم'}؛ تعارضات: {verification.conflicts ?? 'غير معلوم'}</p>
            {!!(verification.missing.length || verification.unknown.length) && <p>الملف يختلف عن مخطط هذه النسخة ({verification.missing.length} جدول غائب و{verification.unknown.length} غير معروف). لا تعتبره نقطة استرداد كاملة.</p>}
            {verification.checkpoint ? <p>بيان نقطة الاسترداد سليم؛ احتفظ بالملف في مكان منفصل.</p> : <p>هذا فحص بنية الملف فقط، وليس نقطة استرداد مستقلة مؤكدة.</p>}
          </div>
        )}
      </div>
      <div className="section-title">النسخ الاحتياطي السحابي (مشفّر)</div>
      {!cloudOn && IS_SAAS ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            المزامنة تنقل بيانات العمل عند نجاحها، لكنها لا تعتبر نسخة استرداد بتاريخ مستقل.
            هذه النسخة لا تتيح الرفع لمخزن النسخ الاحتياطي المشفر؛ استخدم النسخ المحلي المستقل،
            واحفظ الملف خارج الجهاز واختبره.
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
            لو باظ الجهاز. التشفير بكلمة السر دي؛ احتفظ بها في مكان آمن. إعداد الرفع التلقائي يحتاجها لعمل النسخ.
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
            {lastCloud ? <>آخر رفع مسجل في الإعدادات: <b>{fmtDate(lastCloud)}</b> ({relTime(lastCloud)})</>
              : <b style={{ color: 'var(--red,#d33)' }}>لا توجد نسخة سحابية بعد.</b>}
          </p>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={!!autoCloud} onChange={(e) => setSetting('autoCloudBackup', e.target.checked)} style={{ width: 18, height: 18 }} />
            محاولة رفع تلقائي عند فتح التطبيق إذا تأخر (ليست ضماناً لنسخة يومية)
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
          {pending} عملية محلية بانتظار الرفع؛ {conflicts} تعارض بحاجة للمراجعة.
          {' '}{sync.state === 'ok' && pending === 0 && conflicts === 0
            ? 'آخر محاولة مزامنة نجحت؛ لا يعني ذلك وجود نسخة استرداد مستقلة أو التحقق من جهاز آخر.'
            : 'لم نتأكد من اكتمال المزامنة الحالية.'}
        </p>
      </div>

      <div className="section-title">سجل النسخ والمزامنة</div>
      <div className="card">
        <p className="muted">سجل محلي لهذا الجهاز والحساب؛ يعرض المحاولات وليس شهادة بسلامة البيانات أو وجود الملف على جهاز آخر. آخر 20 إجراءً مع مؤشرات منفصلة لآخر نجاحات مسجلة.</p>
        <p>آخر طلب تنزيل: {historyDate(latest['download:initiated'])}<br />
          آخر رفع ناجح: {historyDate(latest['upload:uploaded'])}<br />
          آخر مزامنة ناجحة: {historyDate(latest['sync:ok'])}<br />
          آخر فشل للمزامنة: {historyFailure(latest['sync:error'])}<br />
          آخر فشل للرفع: {historyFailure(latest['upload:failed'])}<br />
          آخر فشل للتنزيل: {historyFailure(latest['download:failed'])}<br />
          آخر اختبار استعادة وهمية ناجح: {historyDate(latest['drill:passed'])}</p>
        {history.events.length === 0 ? <p className="muted">لا توجد محاولات مسجلة هنا بعد.</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>الوقت</th><th>العملية</th><th>النتيجة / السبب</th><th>وقت النسخة</th></tr></thead>
            <tbody>{history.events.slice(0,20).map((event,i) => (
              <tr key={event.at + ':' + i}>
                <td>{fmtDate(event.at)}</td><td>{kindLabels[event.kind] || event.kind}</td>
                <td>{statusLabels[event.status] || event.status}{event.reason ? ' — ' + (reasonLabels[event.reason] || reasonLabels.unknown) : ''}
                  {event.pending != null ? '؛ معلقة: ' + event.pending + '؛ تعارضات: ' + event.conflicts : ''}</td>
                <td>{event.snapshotAt ? fmtDate(event.snapshotAt) : '—'}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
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
