import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
const { findPortableUpdate, checkPortableUpdate } = createRequire(import.meta.url)('../electron/portableUpdate.cjs');
const base = 'https://github.com/khaledwagih78/mobile-shop/releases/download';
const asset = (name, version, over) => ({
  name, size: 10, state: 'uploaded', browser_download_url: base + '/v' + version + '/' + name, ...over,
});
const release = (version, over = {}) => ({
  tag_name: 'v' + version, draft: false, prerelease: false,
  assets: [asset('saas.yml', version), asset('ERP-SaaS-' + version + '.exe', version)],
  ...over,
});

it('selects the highest stable portable SaaS version, preserving semver order', () => {
  expect(findPortableUpdate([release('1.2.0'), release('1.10.0'), release('2.0.0', { draft: true })], '1.1.2'))
    .toEqual({ version: '1.10.0', url: base + '/v1.10.0/ERP-SaaS-1.10.0.exe' });
});
it('ignores old, draft, prerelease, owner, installer-only and redirected/external downloads', () => {
  expect(findPortableUpdate([
    release('1.1.2'), release('1.0.9'), release('2.0.0', { prerelease: true }),
    release('2.0.1', { draft: true }), release('2.0.2', { assets: [asset('latest.yml', '2.0.2'), asset('ERP System-2.0.2.exe', '2.0.2')] }),
    release('2.0.3', { assets: [asset('saas.yml', '2.0.3'), asset('ERP-SaaS-Setup-2.0.3.exe', '2.0.3')] }),
    release('2.0.4', { assets: [asset('saas.yml', '2.0.4'), asset('ERP-SaaS-2.0.4.exe', '2.0.4', { browser_download_url: 'https://example.com/wrong' })] }),
    release('2.0.5', { assets: [asset('saas.yml', '2.0.5'), asset('ERP-SaaS-2.0.5.exe', '2.0.5', { state: 'starter' })] }),
  ], '1.1.2')).toBeNull();
});
it('checks the public official repository without forwarding a token or using an alternate host', async () => {
  const fetch = vi.fn(async () => ({ ok: true, json: async () => [release('1.1.3')] }));
  expect((await checkPortableUpdate(fetch, '1.1.2')).version).toBe('1.1.3');
  expect(fetch).toHaveBeenCalledWith('https://api.github.com/repos/khaledwagih78/mobile-shop/releases?per_page=20', expect.objectContaining({
    redirect: 'error', headers: { Accept: 'application/vnd.github+json' },
  }));
});
it('fails closed when the releases endpoint fails', async () => {
  await expect(checkPortableUpdate(async () => ({ ok: false }), '1.1.2')).rejects.toThrow('unavailable');
  expect(() => findPortableUpdate({ error: true }, '1.1.2')).toThrow('Invalid release metadata');
});
