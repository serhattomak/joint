import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/*
 * Dağıtım sözleşmesi: updater yapılandırması, eklenti bağlantısı ve yetkiler.
 * Yayın workflow'u ayrı testte (release-workflow) doğrulanır.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const readJson = (p) => JSON.parse(read(p));

const tauri = readJson('src-tauri/tauri.conf.json');
const pkg = readJson('package.json');
const capabilities = readJson('src-tauri/capabilities/default.json');
const cargo = read('src-tauri/Cargo.toml');
const lib = read('src-tauri/src/lib.rs');

describe('güncelleme yapılandırması', () => {
  it('Tauri sürümü paket sürümüyle aynı', () => {
    expect(tauri.version).toBe(pkg.version);
  });

  it('updater artefaktları ve GitHub endpoint yapılandırılmış', () => {
    expect(tauri.bundle.createUpdaterArtifacts).toBe(true);
    expect(tauri.plugins?.updater?.endpoints).toEqual([
      'https://github.com/serhattomak/joint/releases/latest/download/latest.json',
    ]);
    const pubkey = tauri.plugins?.updater?.pubkey;
    expect(typeof pubkey).toBe('string');
    expect(pubkey.trim().length).toBeGreaterThan(40);
    expect(pubkey).not.toMatch(/\.(key|pub)$/i);
  });

  it('updater ve process eklentileri hem npm hem Cargo tarafında bağlı', () => {
    expect(pkg.dependencies['@tauri-apps/plugin-updater']).toBeTruthy();
    expect(pkg.dependencies['@tauri-apps/plugin-process']).toBeTruthy();
    expect(cargo).toContain('tauri-plugin-updater =');
    expect(cargo).toContain('tauri-plugin-process =');
    expect(lib).toContain('tauri_plugin_updater::Builder');
    expect(lib).toContain('tauri_plugin_process::init()');
  });

  it('updater ve yeniden başlatma yetkileri verilmiş', () => {
    expect(capabilities.permissions).toContain('updater:default');
    expect(capabilities.permissions).toContain('process:allow-restart');
  });
});

const workflowPath = path.join(root, '..', '.github', 'workflows', 'release.yml');
const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : '';

describe('yayın workflow’u', () => {
  it('v* etiketi ve elle çalıştırma ile tetiklenir', () => {
    expect(existsSync(workflowPath)).toBe(true);
    expect(workflow).toContain('tags:');
    expect(workflow).toContain("'v*'");
    expect(workflow).toContain('workflow_dispatch:');
  });

  it('release yazma izni ve imza secret’ları bağlı', () => {
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain('TAURI_SIGNING_PRIVATE_KEY');
    expect(workflow).toContain('TAURI_SIGNING_PRIVATE_KEY_PASSWORD');
  });

  it('Windows installer + updater JSON üretir', () => {
    expect(workflow).toContain('tauri-apps/tauri-action');
    expect(workflow).toContain('uploadUpdaterJson: true');
    expect(workflow).toContain('updaterJsonPreferNsis: true');
    expect(workflow).toContain('tagName: v__VERSION__');
    expect(workflow).toContain('projectPath: jointvault');
  });

  it('yayın öncesi kapılar ve eklenti ZIP’i çalışır', () => {
    expect(workflow).toContain('npm run verify:extension');
    expect(workflow).toContain('npm run check');
    expect(workflow).toContain('cargo test');
    expect(workflow).toContain('npm run package:extension');
    expect(workflow).toContain('gh release upload');
  });

  it('LFS yan dosyasını çeker ve gerçek olduğunu doğrular', () => {
    expect(workflow).toMatch(/lfs:\s*true/);
    expect(workflow).toContain('yt-dlp yan dosyasını doğrula');
  });
});
