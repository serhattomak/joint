import { check, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

/*
 * Gerçek güncelleme akışının saf çekirdeği: denetle, indir/kur, yeniden başlat.
 * Tauri eklentileri burada toplanır; arayüz yalnız bu sözleşmeyi bilir.
 */

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  date: string | null;
}

export interface DownloadProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
}

/** Yayınlanmış imzalı güncellemeyi denetler; yoksa `null`. */
export function findUpdate(): Promise<Update | null> {
  return check();
}

export function updateInfo(update: Update): UpdateInfo {
  return {
    version: update.version,
    currentVersion: update.currentVersion,
    notes: update.body?.trim() ?? '',
    date: update.date ?? null,
  };
}

/** Tauri olayındaki bayt sayısını okunur metne çevirir (tr-TR ondalık). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 }).format(value);
  return `${text} ${units[unit]}`;
}

/** Toplam bilinmiyorsa yüzde üretilmez; aksi halde 0-100 arası yuvarlanır. */
export function downloadPercent(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
}

/**
 * İndirir ve kurar. Windows'ta kurulum adımı uygulamayı kapatabilir; bu yüzden
 * çağıran taraf "kapanabilir" notunu gösterir. macOS/Linux'ta çağrı döner,
 * ardından `restartApp` ile yeni sürüm açılır.
 */
export async function installUpdate(
  update: Update,
  onProgress: (progress: DownloadProgress) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;

  const publish = (): void => {
    onProgress({ downloaded, total, percent: downloadPercent(downloaded, total) });
  };

  await update.downloadAndInstall((event: DownloadEvent) => {
    if (event.event === 'Started') {
      total = event.data.contentLength ?? null;
      publish();
      return;
    }
    if (event.event === 'Progress') {
      downloaded += event.data.chunkLength;
    }
    publish();
  });
}

export async function restartApp(): Promise<void> {
  await relaunch();
}
