// electron-builder config for the CUSTOMER (multi-tenant SaaS) Windows build.
// Starts from package.json "build" (the owner config) and changes what must differ:
//  - its own appId / name / shortcut, so it installs beside the owner app, never over it;
//  - its own update channel: releases publish saas.yml (never latest.yml), and the
//    app reads only saas.yml — the owner app reads only latest.yml. Same public repo,
//    no way for one edition to pick up the other's update.
//  - releaseType "release" (not draft) so installed copies see it right away.
// Publishing happens in GitHub Actions (.github/workflows/saas-release.yml) when a
// v<version> tag is pushed — no token on anyone's PC.
const base = require('./package.json').build;

module.exports = {
  ...base,
  appId: 'com.khaled.erp.saas',
  productName: 'ERP-SaaS',
  extraMetadata: { saas: true },
  nsis: { ...base.nsis, shortcutName: 'ERP-SaaS' },
  publish: [
    { provider: 'github', owner: 'khaledwagih78', repo: 'mobile-shop', channel: 'saas', releaseType: 'release' },
  ],
};
