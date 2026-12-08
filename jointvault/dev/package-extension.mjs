/*
 * Eklentiyi Chrome Web Store / Edge Add-ons'a yüklenecek ZIP olarak paketler.
 *
 * - Sürüm `manifest.json`'dan gelir; `package.json` ile eşit değilse durur.
 * - Yalnız `EXTENSION_FILES` (çalışma zamanı) staging'e kopyalanır; test ve
 *   doküman dosyaları ZIP'e girmez.
 * - Manifest/izin modeli ve JS sözdizimi paketlemeden önce doğrulanır.
 * - Windows hedefli: Compress-Archive kullanır (ek bağımlılık yok).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { EXTENSION_FILES, checkJsSyntax, readProjectVersions, validateManifest, versionSyncErrors } from './extension-manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(root, 'extension');
const outDir = path.join(root, 'dev', 'out');

const manifest = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = manifest.version ?? '0.0.0';
const zipPath = path.join(outDir, `jointvault-collector-${version}.zip`);
const stageDir = path.join(outDir, `stage-${version}`);

const errors = [
  ...validateManifest(manifest, { packageVersion: pkg.version, extensionDir }),
  ...versionSyncErrors(manifest.version, readProjectVersions(root)),
  ...checkJsSyntax(extensionDir),
];
if (errors.length > 0) {
  console.error('Eklenti paketlenemedi:');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
rmSync(stageDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
mkdirSync(stageDir, { recursive: true });

for (const file of EXTENSION_FILES) {
  const source = path.join(extensionDir, file);
  const target = path.join(stageDir, file);
  if (!existsSync(source)) {
    console.error(`Eksik dosya: ${file}`);
    process.exit(1);
  }
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(source, target);
}

const archive = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path "${stageDir}\\*" -DestinationPath "${zipPath}" -Force`,
  ],
  { stdio: 'inherit' },
);

if (archive.status !== 0) {
  console.error('Eklenti paketlenemedi. Windows PowerShell gerekli.');
  rmSync(stageDir, { recursive: true, force: true });
  process.exit(archive.status ?? 1);
}

// ZIP içeriği: allowlist dışı dosya sızmadı mı?
const listed = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); $z.Entries | ForEach-Object { $_.FullName }; $z.Dispose()`,
  ],
  { encoding: 'utf8' },
);

rmSync(stageDir, { recursive: true, force: true });

if (listed.status !== 0) {
  console.error('ZIP içeriği okunamadı.');
  process.exit(listed.status ?? 1);
}

const entries = (listed.stdout || '')
  .split(/\r?\n/)
  .map((line) => line.trim().replace(/\\/g, '/'))
  .filter((line) => line && !line.endsWith('/'));
const expected = new Set(EXTENSION_FILES);
const missing = EXTENSION_FILES.filter((file) => !entries.includes(file));
const extra = entries.filter((file) => !expected.has(file));

if (missing.length > 0 || extra.length > 0) {
  console.error('ZIP içeriği allowlist ile uyuşmuyor:');
  for (const file of missing) console.error(`- eksik: ${file}`);
  for (const file of extra) console.error(`- fazla: ${file}`);
  process.exit(1);
}

console.log(`Hazır: ${zipPath} (${EXTENSION_FILES.length} dosya)`);
