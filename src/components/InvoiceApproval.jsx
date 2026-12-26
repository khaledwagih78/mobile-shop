import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSetting } from '../db';
import { Modal } from './UI';

export default function InvoiceApproval({ title, message, actor, requireReason = true, requireOpPassword = false,
  onConfirm, onClose }) {
  const managers = useLiveQuery(async () => (await db.users.where('role').equals('admin').toArray())
    .map(({ id, name }) => ({ id, name })), [], []);
  const opPasswordRequired = useLiveQuery(async () => requireOpPassword && Boolean(await getSetting('opPassword', '')),
    [requireOpPassword], undefined);
  const [managerId, setManager] = useState(actor?.role === 'admin' ? String(actor.id) : '');
  const [pin, setPin] = useState('');
  const [opPassword, setOpPassword] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (saving || !managerId || !pin || requireReason && !reason.trim() || opPasswordRequired && !opPassword) return;
    setSaving(true); setError('');
    try {
      // Nothing in this form is persisted; credentials are passed directly
      // to the same transaction that validates and applies the approved edit.
      await onConfirm({ managerId:Number(managerId), pin, opPassword }, reason);
      onClose();
    } catch(e) {
      setError(e?.message || 'تعذّر اعتماد العملية. لم يتم حفظ التغيير.');
    } finally { setPin(''); setOpPassword(''); setSaving(false); }
  };
  return <Modal title={title} onClose={() => { if (!saving) onClose(); }}>
    <p>{message}</p>
    <p className="muted">اعتماد قبل التنفيذ على الجهاز. لا يمنع المبيعات العادية دون إنترنت.</p>
    <label htmlFor="approval-manager">المدير المعتمد</label>
    <select id="approval-manager" className="input" value={managerId} onChange={e => setManager(e.target.value)} disabled={saving}>
      <option value="">اختار المدير</option>
      {managers.map(m => <option key={m.id} value={String(m.id)}>{m.name}</option>)}
    </select>
    <div className="field"><label htmlFor="approval-pin">رمز دخول المدير</label>
      <input id="approval-pin" className="input" type="password" inputMode="numeric" autoComplete="off"
        value={pin} onChange={e => setPin(e.target.value)} disabled={saving} /></div>
    {opPasswordRequired && <div className="field"><label htmlFor="approval-operation-password">كلمة سر الإلغاء/الاسترجاع</label>
      <input id="approval-operation-password" className="input" type="password" autoComplete="off" value={opPassword}
        onChange={e => setOpPassword(e.target.value)} disabled={saving} /></div>}
    {requireReason && <div className="field"><label htmlFor="approval-reason">سبب العملية</label>
      <textarea id="approval-reason" className="input" maxLength={250} value={reason} onChange={e => setReason(e.target.value)} disabled={saving} /></div>}
    {error && <p role="alert" style={{ color:'var(--red)' }}>{error}</p>}
    <div style={{ display:'flex', gap:8 }}>
      <button className="btn" onClick={submit} disabled={saving || opPasswordRequired === undefined || !managerId || !pin || requireReason && !reason.trim() || opPasswordRequired && !opPassword}>
        {saving ? 'جاري الاعتماد…' : 'اعتماد وتنفيذ'}
      </button>
      <button className="btn ghost" onClick={onClose} disabled={saving}>رجوع بدون تنفيذ</button>
    </div>
  </Modal>;
}
