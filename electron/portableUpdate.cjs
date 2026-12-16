// Only announce releases of the existing SaaS customer edition. Never modify
// the running EXE, write to the shop database, or pick up the owner's build.
const REPO = 'khaledwagih78/mobile-shop';
const FEED = 'https://api.github.com/repos/' + REPO + '/releases?per_page=20';
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
function parts(s) {
  return typeof s === 'string' && VERSION.test(s) ? s.split('.').map(Number) : null;
}
function compare(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
function findPortableUpdate(releases, currentVersion) {
  if (!Array.isArray(releases) || !parts(currentVersion)) throw new Error('Invalid release metadata');
  let latest = null;
  for (const release of releases) {
    if (release?.draft !== false || release?.prerelease !== false || !Array.isArray(release.assets)) continue;
    const tag = release?.tag_name;
    const version = typeof tag === 'string' && tag.startsWith('v') ? tag.slice(1) : '';
    if (!parts(version) || compare(version, currentVersion) <= 0 || latest && compare(version, latest.version) <= 0) continue;
    if (!release.assets.some(a => a?.name === 'saas.yml' && a.state === 'uploaded' && a.size > 0)) continue;
    const name = 'ERP-SaaS-' + version + '.exe';
    const url = 'https://github.com/' + REPO + '/releases/download/' + tag + '/' + name;
    if (!release.assets.some(a => a?.name === name && a.state === 'uploaded' && a.size > 0 && a.browser_download_url === url)) continue;
    latest = { version, url };
  }
  return latest;
}
async function checkPortableUpdate(fetch, version) {
  const response = await fetch(FEED, {
    headers: { Accept: 'application/vnd.github+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Release feed unavailable');
  return findPortableUpdate(await response.json(), version);
}
module.exports = { findPortableUpdate, checkPortableUpdate };
