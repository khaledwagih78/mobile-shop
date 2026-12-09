// Which name and local data folder (%APPDATA%\<dataDir>) each Windows edition uses.
// Every edition MUST have its own folder: they all used to share khaled-erp-pro,
// so a trial or customer (SaaS) copy installed on the owner's PC opened the
// owner's shop data, and a new install never started empty. The owner edition
// keeps khaled-erp-pro so the owner's existing data stays where it is.
function appIdentity({ saas = false, trial = false } = {}) {
  if (saas) return { name: 'ERP-SaaS', dataDir: 'khaled-erp-saas' };
  if (trial) return { name: 'ERP System', dataDir: 'khaled-erp-trial' };
  return { name: 'ERP System', dataDir: 'khaled-erp-pro' };
}

module.exports = { appIdentity };
