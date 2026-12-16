import { useEffect, useState, useSyncExternalStore } from 'react';
import { PROGRAM_VERSION, programUpdates } from '../programUpdates';

const WEB_STATUS = {
  checking: 'جاري التحقق من التحديثات…',
  none: 'لم يظهر تحديث جديد الآن.',
  offline: 'اتصل بالإنترنت علشان تتحقق من التحديثات.',
  unavailable: 'التحديث من داخل الصفحة مش متاح حاليًا. افتح رابط البرنامج المعتاد مرة تانية وأنت متصل بالإنترنت.',
  downloading: 'جاري تجهيز التحديث. لما يجهز، هتقدر تثبته وقت ما يناسبك.',
  ready: 'في تحديث جاهز. احفظ شغلك قبل التحديث.',
  applying: 'جاري تطبيق تحديث البرنامج…',
  error: 'تعذر التحقق من التحديث. جرّب مرة تانية بعد الاتصال.',
};

const WINDOWS_STATUS = {
  current: 'النسخة المثبّتة محدثة.',
  downloading: 'في إصدار أحدث. البرنامج بينزّله وهيطلب إعادة التشغيل لما يجهز.',
  ready: 'التحديث جاهز. احفظ شغلك قبل إعادة التشغيل.',
  portable_ready: 'في تحديث للنسخة المحمولة. افتح تنزيل الملف الرسمي، وبعد حفظ شغلك افتح الإصدار الجديد.',
  manual: 'النسخة المحمولة لا تتحدث تلقائيًا. استخدم ملف الإصدار الجديد لنفس النسخة فقط، بعد أخذ نسخة احتياطية.',
  disabled: 'التحديث التلقائي مش متاح في النسخة دي.',
  error: 'تعذر التحقق من التحديث. راجع اتصال الإنترنت وجرّب تاني.',
  checking: 'جاري التحقق من التحديثات…',
};

const confirmApply = () => programUpdates.apply(window.confirm(
  'احفظ أي فاتورة أو تغييرات مفتوحة قبل التحديث. هل تحب تحدّث البرنامج الآن؟'
));

export function ProgramUpdateBanner() {
  const state = useSyncExternalStore(programUpdates.subscribe, programUpdates.getSnapshot);
  if (state !== 'ready' && state !== 'applying') return null;
  return <aside className="card" dir="rtl" role="status" style={{ margin: '8px auto', padding: 10, maxWidth: 900 }}>
    {WEB_STATUS[state]}{' '}
    {state === 'ready' && <button type="button" className="btn sm" onClick={confirmApply}>تحديث البرنامج</button>}
  </aside>;
}

export default function ProgramUpdateSettings() {
  const desktop = typeof window !== 'undefined' && window.electronAPI?.isElectron;
  const [desktopState, setDesktopState] = useState('idle');
  const [version, setVersion] = useState(PROGRAM_VERSION);
  const webState = useSyncExternalStore(programUpdates.subscribe, programUpdates.getSnapshot);
  const current = desktop ? desktopState : webState;

  useEffect(() => {
    if (!desktop || !window.electronAPI.getAppVersion) return;
    let mounted = true;
    window.electronAPI.getAppVersion().then(v => { if (mounted && v) setVersion(v); }).catch(() => {});
    return () => { mounted = false; };
  }, [desktop]);

  async function check() {
    if (!desktop) return programUpdates.check();
    if (!window.electronAPI.checkUpdates) return setDesktopState('disabled');
    setDesktopState('checking');
    try {
      const status = await window.electronAPI.checkUpdates();
      setDesktopState(Object.hasOwn(WINDOWS_STATUS, status) ? status : 'error');
    } catch { setDesktopState('error'); }
  }
  async function downloadPortable() {
    try {
      if (!(await window.electronAPI.downloadPortableUpdate())) setDesktopState('error');
    } catch { setDesktopState('error'); }
  }
  return <div className="card" style={{ maxWidth: 640, marginTop: 16 }}>
    <h2 style={{ fontSize: 17, marginTop: 0 }}>تحديثات النظام</h2>
    <p>إصدار البرنامج: <b dir="ltr">{version}</b></p>
    <p className="muted">التحديث يغيّر ملفات البرنامج فقط. احفظ أي فاتورة مفتوحة قبل تطبيقه.</p>
    <button type="button" className="btn" onClick={check} disabled={['checking', 'applying'].includes(current)}>
      التحقق من وجود تحديثات الآن
    </button>
    {!desktop && current === 'ready' && <button type="button" className="btn accent" onClick={confirmApply}>تحديث البرنامج</button>}
    {desktop && current === 'portable_ready' && <button type="button" className="btn accent" onClick={downloadPortable}>تنزيل التحديث</button>}
    {current !== 'idle' && <p role="status">{(desktop ? WINDOWS_STATUS : WEB_STATUS)[current]}</p>}
  </div>;
}
