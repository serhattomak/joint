import type { HealthReport } from './health';

/*
 * Hakkında sekmesinin saf çekirdeği: sürüm karşılaştırması, tanılama metni ve
 * tercih sıfırlama sınırı. Dosya/DB erişimi yok; bu yüzden test edilebilir.
 */

export const REPO_URL = 'https://github.com/serhattomak/joint';
export const RELEASES_URL = `${REPO_URL}/releases`;

export interface AppPaths {
  data: string | null;
  database: string | null;
  backups: string | null;
  downloads: string | null;
}

/** `v1.6.0` / `1.6.0-beta.1` → `[1, 6, 0]`; ayrıştırılamazsa `null`. */
export function parseVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * GitHub `releases/latest` etiketi uygulama sürümünden yeni mi?
 * Ayrıştırılamayan etiket "yeni değil" sayılır: yanlış güncelleme vaadi verme.
 */
export function isNewerVersion(current: string, latestTag: string): boolean {
  const currentParts = parseVersion(current);
  const latestParts = parseVersion(latestTag);
  if (!currentParts || !latestParts) return false;
  for (let i = 0; i < 3; i += 1) {
    if (latestParts[i] !== currentParts[i]) return latestParts[i] > currentParts[i];
  }
  return false;
}

function toolLine(
  name: string,
  status: { available: boolean; version?: string | null } | undefined,
): string {
  if (!status) return `${name}: bilinmiyor`;
  if (!status.available) return `${name}: yok`;
  return `${name}: ${status.version?.trim() || 'var'}`;
}

/** Panoya kopyalanan tanılama raporu — yollar ve bileşen durumu tek metinde. */
export function buildDiagnosticsReport(input: {
  version: string;
  userAgent: string;
  paths: AppPaths;
  health: HealthReport | null;
}): string {
  const path = (value: string | null): string => value ?? 'bilinmiyor';
  const { version, userAgent, paths, health } = input;
  return [
    `JointVault ${version}`,
    `Platform: ${userAgent}`,
    `Veri: ${path(paths.data)}`,
    `Veritabanı: ${path(paths.database)}`,
    `Yedekler: ${path(paths.backups)}`,
    `İndirmeler: ${path(paths.downloads)}`,
    toolLine('FFmpeg', health?.ffmpeg),
    toolLine('FFprobe', health?.ffprobe),
    `Whisper: ${health ? (health.whisper.available ? 'var' : 'yok') : 'bilinmiyor'}`,
  ].join('\n');
}

/**
 * "Varsayılana dön" yalnız uygulama tercihlerine dokunur. DB, yedekler ve
 * indirilen dosyalar başka bir depoda yaşar; burada silinmeleri imkânsızdır.
 */
export function isAppPreferenceKey(key: string): boolean {
  return key.startsWith('jv-') || key === 'jointvault-theme';
}

export function resetAppPreferences(storage: Storage = window.localStorage): number {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && isAppPreferenceKey(key)) keys.push(key);
  }
  // Döngü sırasında silmek indeksleri kaydırır; önce topla, sonra sil.
  for (const key of keys) storage.removeItem(key);
  return keys.length;
}
