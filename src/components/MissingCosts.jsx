import { useState } from 'react';
import { db, queueSync } from '../db';
import { fmt, money } from '../utils';
import { Modal } from './UI';
import { NumberInput } from './NumberInput';

// Fill the purchase price of every item that has none, then save them together.
export default function MissingCosts({ items, stockOfItem, onClose }) {
  // frozen on open, so rows do not jump away while typing or syncing
  const [rows] = useState(() => items.filter((it) => !(Number(it.costPrice) > 0)));
  const [costs, setCosts] = useState({});
  const [error, setError] = useState('');
  const filled = rows.filter((it) => Number(costs[it.id]) > 0);

  const save = async () => {
    setError('');
    try {
      await db.transaction('rw', [db.items, db.syncQueue], async () => {
        for (const it of filled) {
          const costPrice = Number(costs[it.id]);
          await db.items.update(it.id, { costPrice });
          await queueSync('items', 'update', { id: it.id, costPrice });
        }
      });
      onClose();
    } catch (e) {
      setError('ما اتحفظش: ' + e.message);
    }
  };

  return (
    <Modal title={`أصناف بدون سعر شراء (${rows.length})`} onClose={onClose}>
      <p className="muted">اكتب سعر القطعة الواحدة. الخانة الفاضية مش هتتغير.</p>
      <div style={{ maxHeight: '50vh', overflowY: 'auto', marginBottom: 10 }}>
        {rows.map((it) => (
          <div key={it.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: '1px solid var(--line)' }}>
            <div style={{ flex: 1 }}>
              <div>{it.name}</div>
              <div className="muted" style={{ fontSize: 12 }}>رصيد {fmt(stockOfItem(it))} · بيع {money(it.salePrice)}</div>
            </div>
            <div style={{ width: 110 }}>
              <NumberInput aria-label={`سعر شراء ${it.name}`} value={costs[it.id]} placeholder="سعر الشراء"
                onChange={(v) => setCosts((c) => ({ ...c, [it.id]: v }))} />
            </div>
          </div>
        ))}
      </div>
      {error && <p role="alert" style={{ color: 'var(--red)' }}>{error}</p>}
      <button className="btn block" onClick={save} disabled={!filled.length}>حفظ ({filled.length})</button>
    </Modal>
  );
}
