import { HashRouter, Routes, Route, Navigate } from'react-router-dom';
import { useLiveQuery } from'dexie-react-hooks';
import { AuthProvider, useAuth } from'./auth';
import { getSetting } from'./db';
import { useAccountGate } from'./account';
import Layout from'./components/Layout';
import SetupWizard from'./components/SetupWizard';
import Account from'./pages/Account';
import Login from'./pages/Login';
import Dashboard from'./pages/Dashboard';
import InvoiceEditor from'./components/InvoiceEditor';
import Invoices from'./pages/Invoices';
import InvoiceView from'./pages/InvoiceView';
import InvoiceEdit from'./pages/InvoiceEdit';
import Items from'./pages/Items';
import Parties from'./pages/Parties';
import WaBlast from'./pages/WaBlast';
import Reports from'./pages/Reports';
import Expenses from'./pages/Expenses';
import Backup from'./pages/Backup';
import Import from'./pages/Import';
import Settings from'./pages/Settings';
import Users from'./pages/Users';
import Employees from'./pages/Employees';
import EmployeeDetail from'./pages/EmployeeDetail';
import AuditLog from'./pages/AuditLog';
import Deliveries from'./pages/Deliveries';
import Branches from'./pages/Branches';
import Transfer from'./pages/Transfer';
import Voice from'./pages/Voice';
import Requests from'./pages/Requests';
import CustomFields from'./pages/CustomFields';
import Sector from'./pages/Sector';
import Production from'./pages/Production';
import Accounting from'./pages/Accounting';
import Treasury from'./pages/Treasury';
import CashClose from'./pages/CashClose';
import OpeningBalances from'./pages/OpeningBalances';
import ProfitReports from'./pages/ProfitReports';
import Analytics from'./pages/Analytics';
import Guide from'./pages/Guide';
import Installments from'./pages/Installments';
import CRM from'./pages/CRM';
import Pricing from'./pages/Pricing';
import Assets from'./pages/Assets';
import Payroll from'./pages/Payroll';
import Projects from'./pages/Projects';
import WorkOrders from'./pages/WorkOrders';
import Reps from'./pages/Reps';
import FieldDistribution from './pages/FieldDistribution';
import { FIELD_TEST } from './fieldDistribution';
import InventoryOps from'./pages/InventoryOps';
import ReportBuilder from'./pages/ReportBuilder';
import Alerts from'./pages/Alerts';
import SmartAnalytics from'./pages/SmartAnalytics';
import SmartPricing from'./pages/SmartPricing';
import SmartImport from'./pages/SmartImport';
import Api from'./pages/Api';
import OperationsReview from './pages/OperationsReview';
import { can } from'./utils';

function Guard({ action, children }) {
  const { user } = useAuth();
  if (action && !can(user.role, action)) return <Navigate to="/" replace />;
  return children;
}

function Shell() {
  const { user, ready } = useAuth();
  // SaaS builds: a device must be bound to a shop account before first use.
  // Once bound it opens even offline (only syncing needs a live session).
  const gate = useAccountGate();
  // first-run setup: undefined while loading, then true/false
  const setupDone = useLiveQuery(() => getSetting('setupDone', false), [], undefined);
  if (gate ==='account') return <Account />;
  if (!ready) return null;
  if (!user) return <Login />;
  if (setupDone === undefined) return null; // wait for the flag to avoid a flash
  // show the one-time wizard to the admin before the app (only once we know the flag)
  if (setupDone === false && user.role ==='admin') {
    return <SetupWizard onDone={() => { /* setupDone flips via live query → app renders */ }} />;
  }
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="pos" element={<Guard action="pos"><InvoiceEditor type="sale" key="sale" /></Guard>} />
        <Route path="purchase" element={<Guard action="purchase"><InvoiceEditor type="purchase" key="purchase" /></Guard>} />
        <Route path="purchase-order" element={<Guard action="purchase"><InvoiceEditor type="po" key="po" /></Guard>} />
        <Route path="quote" element={<Guard action="quote"><InvoiceEditor type="quote" key="quote" /></Guard>} />
        <Route path="sale-return" element={<Guard action="returns"><InvoiceEditor type="sale_return" key="sret" /></Guard>} />
        <Route path="purchase-return" element={<Guard action="returns"><InvoiceEditor type="purchase_return" key="pret" /></Guard>} />
        <Route path="invoices" element={<Guard action="invoices"><Invoices /></Guard>} />
        <Route path="invoices/:id/edit" element={<Guard action="invoices"><InvoiceEdit /></Guard>} />
        <Route path="invoices/:id" element={<Guard action="invoices"><InvoiceView /></Guard>} />
        <Route path="items" element={<Guard action="items"><Items /></Guard>} />
        <Route path="customers" element={<Guard action="customers"><Parties kind="customer" key="c" /></Guard>} />
        <Route path="suppliers" element={<Guard action="suppliers"><Parties kind="supplier" key="s" /></Guard>} />
        <Route path="wa-blast" element={<Guard action="customers"><WaBlast /></Guard>} />
        <Route path="reports" element={<Guard action="reports"><Reports /></Guard>} />
        <Route path="expenses" element={<Guard action="expenses"><Expenses /></Guard>} />
        <Route path="insights" element={<Navigate to="/analytics" replace />} />
        <Route path="settings" element={<Guard action="settings"><Settings /></Guard>} />
        <Route path="import" element={<Guard action="import"><Import /></Guard>} />
        <Route path="backup" element={<Guard action="backup"><Backup /></Guard>} />
        <Route path="users" element={<Guard action="users"><Users /></Guard>} />
        <Route path="employees" element={<Guard action="employees"><Employees /></Guard>} />
        <Route path="employees/:id" element={<Guard action="employees"><EmployeeDetail /></Guard>} />
        <Route path="payroll" element={<Guard action="payroll"><Payroll /></Guard>} />
        <Route path="projects" element={<Guard action="projects"><Projects /></Guard>} />
        <Route path="maintenance" element={<Guard action="maintenance"><WorkOrders /></Guard>} />
        {FIELD_TEST && <Route path="field-distribution" element={<Guard action="settings"><FieldDistribution /></Guard>} />}
        <Route path="reps" element={<Guard action="reps"><Reps /></Guard>} />
        <Route path="inventory-ops" element={<Guard action="invops"><InventoryOps /></Guard>} />
        <Route path="report-builder" element={<Guard action="reportbuilder"><ReportBuilder /></Guard>} />
        <Route path="alerts" element={<Guard action="alerts"><Alerts /></Guard>} />
        <Route path="smart" element={<Guard action="smart"><SmartAnalytics /></Guard>} />
        <Route path="smart-pricing" element={<Guard action="items"><SmartPricing /></Guard>} />
        <Route path="smart-import" element={<Guard action="smartimport"><SmartImport /></Guard>} />
        <Route path="operations-review" element={<OperationsReview />} />
        <Route path="audit" element={<Guard action="reports"><AuditLog /></Guard>} />
        <Route path="deliveries" element={<Guard action="pos"><Deliveries /></Guard>} />
        <Route path="branches" element={<Guard action="branches"><Branches /></Guard>} />
        <Route path="transfer" element={<Guard action="transfer"><Transfer /></Guard>} />
        <Route path="voice" element={<Guard action="voice"><Voice /></Guard>} />
        <Route path="requests" element={<Guard action="requests"><Requests /></Guard>} />
        <Route path="custom-fields" element={<Guard action="settings"><CustomFields /></Guard>} />
        <Route path="sector" element={<Guard action="sector"><Sector /></Guard>} />
        <Route path="production" element={<Guard action="production"><Production /></Guard>} />
        <Route path="accounting" element={<Guard action="accounting"><Accounting /></Guard>} />
        <Route path="treasury" element={<Guard action="treasury"><Treasury /></Guard>} />
        <Route path="cash-close" element={<Guard action="cashclose"><CashClose /></Guard>} />
        <Route path="opening-balances" element={<Guard action="opening"><OpeningBalances /></Guard>} />
        <Route path="profit-reports" element={<Guard action="reports"><ProfitReports /></Guard>} />
        <Route path="analytics" element={<Guard action="reports"><Analytics /></Guard>} />
        <Route path="guide" element={<Guard action="guide"><Guide /></Guard>} />
        <Route path="installments" element={<Guard action="installments"><Installments /></Guard>} />
        <Route path="crm" element={<Guard action="crm"><CRM /></Guard>} />
        <Route path="pricing" element={<Guard action="pricing"><Pricing /></Guard>} />
        <Route path="api" element={<Guard action="settings"><Api /></Guard>} />
        <Route path="assets" element={<Guard action="assets"><Assets /></Guard>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <Shell />
      </HashRouter>
    </AuthProvider>
  );
}
