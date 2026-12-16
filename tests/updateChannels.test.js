import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

// Customer (SaaS) installs auto-update from GitHub Releases. The owner build reads
// the same repo's feed, so the two MUST use different channel files: customer
// copies read only saas.yml, owner copies only latest.yml. Otherwise a customer
// release could install itself over the owner's app (or the reverse).
const require = createRequire(import.meta.url);
const { appIdentity } = require('../electron/appIdentity.cjs');
const saasConfig = require('../electron-builder.saas.cjs');
const pkg = require('../package.json');

describe('update channels', () => {
  it('the customer build publishes only to the "saas" channel, as a real (non-draft) release', () => {
    expect(saasConfig.publish).toHaveLength(1);
    expect(saasConfig.publish[0]).toMatchObject({
      provider: 'github', owner: 'khaledwagih78', repo: 'mobile-shop', channel: 'saas', releaseType: 'release',
    });
  });

  it('the owner build never uses the "saas" channel', () => {
    for (const p of pkg.build.publish) expect(p.channel ?? 'latest').not.toBe('saas');
  });

  it('the app reads the same channel the customer build publishes', () => {
    expect(appIdentity({ saas: true }).updateChannel).toBe(saasConfig.publish[0].channel);
    expect(appIdentity({}).updateChannel).toBe('latest');
    expect(appIdentity({ trial: true }).updateChannel).toBe(null); // trial never updates
  });

  it('installer file names have no spaces (must match the url inside saas.yml)', () => {
    expect(saasConfig.nsis.artifactName).toBe('${productName}-Setup-${version}.${ext}');
    expect(saasConfig.portable.artifactName).toBe('${productName}-${version}.${ext}');
    expect(saasConfig.productName).not.toMatch(/\s/);
  });

  it('the customer build keeps its own identity', () => {
    expect(saasConfig.appId).toBe('com.khaled.erp.saas');
    expect(saasConfig.productName).toBe('ERP-SaaS');
    expect(saasConfig.extraMetadata).toMatchObject({ saas: true });
    expect(saasConfig.nsis.shortcutName).toBe('ERP-SaaS');
    expect(saasConfig.nsis.deleteAppDataOnUninstall).toBe(false);
    expect(saasConfig.appId).not.toBe(pkg.build.appId);
  });
});
