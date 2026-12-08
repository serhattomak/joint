import { readFileSync } from 'node:fs';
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
