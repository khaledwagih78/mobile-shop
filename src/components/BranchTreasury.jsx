import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Wallet } from 'lucide-react';
import { db } from '../db';
import { branchCashBalance } from '../branchCash';
import { money, can } from '../utils';
import { useAuth } from '../auth';

// Dashboard cards: the admin sees every branch's treasury, others only their own.
export default function BranchTreasury() {
  const { user, branches, activeBranch } = useAuth();
  const data = useLiveQuery(async () => ({
    accounts: await db.accounts.toArray(),
    entries: await db.journalEntries.toArray(),
  }), [], null);

  const admin = user?.role === 'admin';
  if (!can(user.role, 'cashclose') || !data) return null;

  const all = branches?.length ? branches : [{ id: activeBranch, name: 'الفرع الرئيسي' }];
  const shown = admin ? all : all.filter((b) => b.id === activeBranch);
  const balances = shown.map((b) => ({ ...b, balance: branchCashBalance(data.accounts, data.entries, b.id) }));
  const to = can(user.role, 'treasury') ? '/treasury' : '/cash-close';

  return (
    <div className="kpis">
      {balances.map((b) => (
        <Link key={b.id} to={to} className={b.id === activeBranch ? 'kpi tone-green' : 'kpi'} style={{ textDecoration: 'none' }}>
          <div className="label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Wallet size={15} /> <span>خزنة {b.name}</span>
          </div>
          <div className="value num">{money(b.balance)}</div>
          <div className="sub">{b.id === activeBranch ? 'الفرع اللي شغال عليه' : 'فرع تاني'}</div>
        </Link>
      ))}
      {balances.length > 1 && (
        <div className="kpi">
          <div className="label">إجمالي خزن الفروع</div>
          <div className="value num">{money(balances.reduce((s, b) => s + b.balance, 0))}</div>
          <div className="sub">من غير حسابات البنك</div>
        </div>
      )}
    </div>
  );
}
