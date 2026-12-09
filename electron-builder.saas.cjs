// electron-builder config for the CUSTOMER (multi-tenant SaaS) Windows build.
// Starts from package.json "build" (the owner config) and changes what must differ:
//  - its own appId / name / shortcut, so it installs beside the owner app, never over it;
//  - its own update channel: releases publish saas.yml (never latest.yml), and the
//    app reads only saas.yml — the owner app reads only latest.yml. Same public repo,
//    no way for one edition to pick up the other's update.
//  - releaseType "release" (not draft) so installed copies see it right away.
// Publishing happens in GitHub Actions (.github/workflows/saas-release.yml) when a
// v<version> tag is pushed — no token on anyone's PC. The workflow builds with
// --publish never and uploads everything to ONE release itself: electron-builder's
// own publishing uploads targets in parallel and created two releases for one tag.
const base = require('./package.json').build;

module.exports = {
  ...base,
  appId: 'com.khaled.erp.saas',
  productName: 'ERP-SaaS',
  extraMetadata: { saas: true },
  // No spaces in file names: saas.yml points at "ERP-SaaS-Setup-<v>.exe", and the
  // release upload must use exactly that name.
  nsis: { ...base.nsis, shortcutName: 'ERP-SaaS', artifactName: '${productName}-Setup-${version}.${ext}' },
  portable: { artifactName: '${productName}-${version}.${ext}' },
  publish: [
    { provider: 'github', owner: 'khaledwagih78', repo: 'mobile-shop', channel: 'saas', releaseType: 'release' },
  ],
};
