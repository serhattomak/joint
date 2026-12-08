/*
 * Mağaza paketinin tek doğrulama kaynağı.
 *
 * `package-extension.mjs` ZIP üretmeden önce, `verify-extension.mjs` ise elle
 * koşarken buradan geçer. Testler de aynı fonksiyonu çağırır: izin modeli
 * gevşerse üç yerde birden değil, tek yerde kırmızı olur.
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** ZIP'e giren çalışma zamanı dosyaları. Test/doküman bilinçli olarak yok. */
export const EXTENSION_FILES = [
  'manifest.json',
  'background.js',
  'outbox.js',
  'permissions.js',
  'popup.html',
  'popup.js',
  'options.html',
  'options.js',
  'ui.css',
  'panel.js',
  'scrape.js',
  'scrape-instagram.js',
  'scrape-youtube.js',
  'icons/16x16.png',
  'icons/32x32.png',
  'icons/48x48.png',
  'icons/128x128.png',
  'fonts/inter-latin.woff2',
  'fonts/inter-latin-ext.woff2',
  'fonts/jetbrains-mono-latin.woff2',
  'fonts/jetbrains-mono-latin-ext.woff2',
];

const REQUIRED_PERMISSIONS = ['activeTab', 'scripting', 'storage', 'alarms'];
const OPTIONAL_PERMISSIONS = ['contextMenus', 'cookies', 'downloads', 'webRequest'];
const REQUIRED_HOSTS = ['http://127.0.0.1:48120/*'];
const ALL_SITES = '*://*/*';

const sameSet = (a, b) =>
  Array.isArray(a) &&
  a.length === b.length &&
  [...a].sort((x, y) => String(x).localeCompare(String(y))).join('|') ===
    [...b].sort((x, y) => String(x).localeCompare(String(y))).join('|');

const dirOf = (extensionDir) =>
  extensionDir instanceof URL ? fileURLToPath(extensionDir) : extensionDir;

/** Manifest'i mağaza/izin sözleşmesine göre doğrular; hata listesi döner. */
export function validateManifest(manifest, { packageVersion, extensionDir }) {
  const errors = [];
  const dir = dirOf(extensionDir);

  if (manifest.manifest_version !== 3) errors.push('manifest_version 3 olmalı');
  if (!manifest.name) errors.push('name boş');
  if (!manifest.version || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    errors.push('version major.minor.patch olmalı');
  }
  if (packageVersion && manifest.version !== packageVersion) {
    errors.push(`manifest.version (${manifest.version}) package.json (${packageVersion}) ile eşit değil`);
  }
  if (!manifest.description) errors.push('description boş');
  if (typeof manifest.description === 'string' && manifest.description.length > 132) {
    errors.push('description 132 karakteri aşıyor');
  }

  if (!sameSet(manifest.permissions, REQUIRED_PERMISSIONS)) {
    errors.push(`zorunlu izinler ${REQUIRED_PERMISSIONS.join(', ')} olmalı`);
  }
  if (!sameSet(manifest.optional_permissions, OPTIONAL_PERMISSIONS)) {
    errors.push(`opsiyonel izinler ${OPTIONAL_PERMISSIONS.join(', ')} olmalı`);
  }
  if (!sameSet(manifest.host_permissions, REQUIRED_HOSTS)) {
    errors.push(`host_permissions yalnız ${REQUIRED_HOSTS.join(', ')} olmalı`);
  }
  if (!Array.isArray(manifest.optional_host_permissions) || !manifest.optional_host_permissions.includes(ALL_SITES)) {
    errors.push('optional_host_permissions *://*/* içermeli');
  }
  for (const host of manifest.host_permissions || []) {
    if (host === ALL_SITES || host === '<all_urls>') {
      errors.push('geniş host zorunlu host_permissions içinde olamaz');
    }
  }

  const optionsPage = manifest.options_ui && manifest.options_ui.page;
  if (optionsPage !== 'options.html') errors.push('options_ui.page options.html olmalı');
  const popup = manifest.action && manifest.action.default_popup;
  if (!popup) errors.push('action.default_popup eksik');
  const worker = manifest.background && manifest.background.service_worker;
  if (!worker) errors.push('background.service_worker eksik');

  const war = manifest.web_accessible_resources;
  if (!Array.isArray(war) || war.length === 0) {
    errors.push('web_accessible_resources eksik');
  } else {
    for (const entry of war) {
      const resources = Array.isArray(entry.resources) ? entry.resources : [];
      if (resources.length === 0) errors.push('web_accessible_resources.resources boş');
      for (const resource of resources) {
        if (!resource.startsWith('fonts/') || !resource.endsWith('.woff2')) {
          errors.push(`web_accessible_resources yalnız font olmalı: ${resource}`);
        }
      }
      const matches = Array.isArray(entry.matches) ? entry.matches : [];
      for (const match of matches) {
        if (match !== 'http://*/*' && match !== 'https://*/*') {
          errors.push(`web_accessible_resources.matches dar değil: ${match}`);
        }
      }
      if (entry.use_dynamic_url !== true) {
        errors.push('web_accessible_resources.use_dynamic_url true olmalı');
      }
    }
  }

  for (const file of [optionsPage, popup, worker, ...EXTENSION_FILES].filter(Boolean)) {
    if (!existsSync(path.join(dir, file))) errors.push(`dosya yok: ${file}`);
  }

  // HTML içindeki yerel script/stil bağlantıları da pakette olmalı.
  for (const html of [popup, optionsPage].filter(Boolean)) {
    const full = path.join(dir, html);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    for (const match of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
      const ref = match[1];
      if (/^(https?:|data:|#)/.test(ref)) continue;
      if (!existsSync(path.join(dir, ref))) errors.push(`${html} bağlantısı yok: ${ref}`);
    }
  }

  return errors;
}

/** Her JS dosyasını `node --check` ile ayrıştırır; hata listesi döner. */
export function checkJsSyntax(extensionDir) {
  const dir = dirOf(extensionDir);
  const errors = [];
  for (const file of EXTENSION_FILES.filter((f) => f.endsWith('.js'))) {
    const result = spawnSync(process.execPath, ['--check', path.join(dir, file)], {
      encoding: 'utf8',
    });
    if (result.status !== 0) {
      errors.push(`${file}: ${(result.stderr || result.stdout || 'sözdizimi hatası').trim()}`);
    }
  }
  return errors;
}

/** Projedeki dört sürüm kaynağını okur (package, Tauri, Cargo, manifest ayrı). */
export function readProjectVersions(root) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const tauri = JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargo = readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoVersion = cargo.match(/^version = "([^"]+)"/m)?.[1];
  return {
    package: pkg.version,
    tauri: tauri.version,
    cargo: cargoVersion,
  };
}

/**
 * `Cargo.lock` içindeki `name = "app"` paketinin sürümü. Cargo kilidi ayrı bir
 * dosya olduğu için sürüm kayması burada yakalanır; bulunamazsa `null`.
 */
export function readCargoLockAppVersion(root) {
  const lock = readFileSync(path.join(root, 'src-tauri', 'Cargo.lock'), 'utf8');
  const lines = lock.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i] === 'name = "app"') {
      return lines[i + 1]?.match(/^version = "([^"]+)"$/)?.[1] ?? null;
    }
  }
  return null;
}

/** Dört sürüm aynı mı? Hata listesi döner. */
export function versionSyncErrors(manifestVersion, versions) {
  const errors = [];
  for (const [name, value] of Object.entries(versions)) {
    if (value !== manifestVersion) {
      errors.push(`${name} sürümü (${value}) manifest sürümüyle (${manifestVersion}) eşit değil`);
    }
  }
  return errors;
}
