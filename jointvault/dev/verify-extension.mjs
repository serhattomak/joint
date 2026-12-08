/*
 * Eklenti manifesti + izin modeli + JS sözdizimi doğrulaması.
 * Paketlemeden bağımsız koşar: `npm run verify:extension`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXTENSION_FILES,
  checkJsSyntax,
  readCargoLockAppVersion,
  readProjectVersions,
  validateManifest,
  versionSyncErrors,
} from './extension-manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = path.join(root, 'extension');
const manifest = JSON.parse(readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const lockVersion = readCargoLockAppVersion(root);

const errors = [
  ...validateManifest(manifest, { packageVersion: pkg.version, extensionDir }),
  ...versionSyncErrors(manifest.version, readProjectVersions(root)),
  ...(lockVersion === manifest.version
    ? []
    : [
        `Cargo.lock app sürümü (${lockVersion ?? 'bulunamadı'}) manifest sürümüyle (${manifest.version}) eşit değil`,
      ]),
  ...checkJsSyntax(extensionDir),
];

if (errors.length > 0) {
  console.error('Eklenti doğrulaması başarısız:');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`Eklenti manifesti ve JS sözdizimi geçti (${EXTENSION_FILES.length} dosya).`);
