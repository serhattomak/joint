import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  EXTENSION_FILES,
  readCargoLockAppVersion,
  readProjectVersions,
  validateManifest,
  versionSyncErrors,
} from '../dev/extension-manifest.mjs';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('mağaza manifesti', () => {
  it('izin modeli ve sürüm doğrulanır', () => {
    const errors = validateManifest(manifest, {
      packageVersion: pkg.version,
      extensionDir: new URL('.', import.meta.url),
    });
    expect(errors).toEqual([]);
  });

  it('geniş host zorunlu izinlerde değil', () => {
    expect(manifest.permissions).toEqual(['activeTab', 'scripting', 'storage', 'alarms']);
    expect(manifest.optional_permissions).toEqual([
      'contextMenus',
      'cookies',
      'downloads',
      'webRequest',
    ]);
    expect(manifest.host_permissions).not.toContain('*://*/*');
    expect(manifest.optional_host_permissions).toContain('*://*/*');
  });

  it('geniş host zorunlu izinlere konursa doğrulama reddeder', () => {
    const bad = { ...manifest, host_permissions: ['*://*/*'] };
    const errors = validateManifest(bad, {
      packageVersion: pkg.version,
      extensionDir: new URL('.', import.meta.url),
    });
    expect(errors.join('\n')).toContain('host_permissions');
  });

  it('sürüm package.json ile uyuşmazsa doğrulama reddeder', () => {
    const bad = { ...manifest, version: '9.9.9' };
    const errors = validateManifest(bad, {
      packageVersion: pkg.version,
      extensionDir: new URL('.', import.meta.url),
    });
    expect(errors.join('\n')).toContain('package.json');
  });

  it('dört sürüm kaynağı manifest ile aynı', () => {
    const versions = readProjectVersions(fileURLToPath(new URL('..', import.meta.url)));
    expect(versions).toEqual({
      package: manifest.version,
      tauri: manifest.version,
      cargo: manifest.version,
    });
    expect(versionSyncErrors(manifest.version, versions)).toEqual([]);
    expect(versionSyncErrors('9.9.9', versions).length).toBe(3);
  });

  it('Cargo.lock app sürümü de manifest ile aynı', () => {
    expect(readCargoLockAppVersion(fileURLToPath(new URL('..', import.meta.url)))).toBe(
      manifest.version,
    );
  });

  it('paket yalnız çalışma zamanı dosyalarını taşır', () => {
    expect(EXTENSION_FILES).not.toContain('README.md');
    expect(EXTENSION_FILES).not.toContain('manifest.test.mjs');
    expect(EXTENSION_FILES.some((file) => file.endsWith('.test.mjs'))).toBe(false);
    expect(EXTENSION_FILES).toContain('options.html');
    expect(EXTENSION_FILES).toContain('options.js');
    expect(EXTENSION_FILES).toContain('permissions.js');
    expect(EXTENSION_FILES).toContain('ui.css');
  });

  it('WAR yalnız enjekte panelin fontlarını açar', () => {
    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ['fonts/*.woff2'],
        matches: ['http://*/*', 'https://*/*'],
        use_dynamic_url: true,
      },
    ]);
  });

  it('seçenekler sayfası ve rozet eylemleri bildirilir', () => {
    expect(manifest.options_ui).toEqual({ page: 'options.html', open_in_tab: true });
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.background.service_worker).toBe('background.js');
  });

  it('yayın ve gizlilik dokümanı izin modelini, mağazaları ve Firefox kararını taşır', () => {
    const store = readFileSync(new URL('../docs/eklenti-yayin.md', import.meta.url), 'utf8');
    const privacy = readFileSync(new URL('../docs/eklenti-gizlilik.md', import.meta.url), 'utf8');
    expect(store).toContain('optional_host_permissions');
    expect(store).toContain('Chrome Web Store');
    expect(store).toContain('Edge Add-ons');
    expect(store).toContain('Firefox kararı');
    expect(store).toContain('veri toplamaz');
    expect(privacy).toContain('127.0.0.1:48120');
    expect(privacy).toContain('veri toplamaz');
  });
});
