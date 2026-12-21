import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { setDownloadState, listDownloadedItems, listOpenDownloadJobs, updateDownloadJob, createItem, listItems, type DownloadCategory, type DownloadJob } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { pauseTurboDownload } from './turbo_download';
import { requestNotificationPermission } from './notifications';
import { detectPlatform } from './platform';

export type DownloadKind = 'video' | 'audio';

export type DownloadQuality = '360' | '480' | '720' | '1080' | '1440' | '2160' | 'best';

export const QUALITY_OPTIONS: { value: DownloadQuality; label: string }[] = [
  { value: '360', label: '360p' },
  { value: '480', label: '480p' },
  { value: '720', label: '720p' },
  { value: '1080', label: '1080p' },
  { value: '1440', label: '1440p' },
  { value: '2160', label: '4K' },
];

const QUALITY_KEY = 'jv-quality';

export function getDefaultQuality(): DownloadQuality {
  const v = window.localStorage.getItem(QUALITY_KEY);
  return QUALITY_OPTIONS.some((o) => o.value === v) ? (v as DownloadQuality) : '720';
}

export function setDefaultQuality(q: DownloadQuality): void {
  window.localStorage.setItem(QUALITY_KEY, q);
}

// Rust renames item_id → itemId in the payload (serde rename); percent is 0–100.
export interface DownloadProgressEvent {
  itemId: string;
  percent: number;
  speed?: string | null;
  eta?: string | null;
}

/**
 * `items.download_error` alanına yazılan ham metin (şema TEXT kalır; DEĞİŞMEZ).
 *
 * Neden ham saklanır: backend bir bileşen eksikken `BILESEN_EKSIK:<id>` makine
 * işareti döndürür. İşaret yalnızca "hangi bileşen eksik" bilgisini taşır ve
 * yeniden deneme/gösterim için bu id GEREKLİDİR; bu yüzden kayıt anında soyulmaz.
 * Önek kullanıcıya ASLA gösterilmez: her gösterim sınırında `parseMissingComponent`
 * ile ayrıştırılıp `missingComponentText` ile okunabilir cümleye çevrilir
 * (bkz. src/lib/components.ts).
 */
export type StoredDownloadError = string;

/**
 * İndirme durumu değişti (başladı/bitti/hata). `download-progress` olayı
 * **bitişi bildirmez** (yt-dlp son satırı yazar, sonra süreç kapanır); şerit ve
 * indirme listesi bu bildirimle tazelenir.
 */
export const DOWNLOADS_CHANGED_EVENT = 'jv-downloads-changed';

export function notifyDownloadsChanged(): void {
  window.dispatchEvent(new Event(DOWNLOADS_CHANGED_EVENT));
}

// Frontend owns queued/active/done/error via setDownloadState. Resolves done,
// maps the reject string into error state; never throws.
// Rust komutu tek `payload` nesnesi alır (sürüm kaymalarına dayanıklı);
// iki anahtar stili de kabul edilir.
export interface DownloadOptions {
  subfolder?: string;
  cookiesFromBrowser?: string;
}

/**
 * Son indirme tarifi (item başına, oturum belleği). Duraklat/devam aynı komutu
 * yeniden kurar: farklı bir format seçilirse `--continue` başka dosyayı sürer,
 * yani devam gerçekten kaldığı yerden olmaz. Uygulama yeniden başlarsa tarif
 * yoktur ve video/720 varsayılanına düşülür (paused işler zaten kendiliğinden
 * başlamaz).
 */
const lastSpec = new Map<string, { url: string; kind: DownloadKind; quality: DownloadQuality; formatId?: string; options?: DownloadOptions }>();

/**
 * Duraklatma isteği süren `startDownload` çağrısına işaret eder: süreç
 * öldürülünce komut hata döner; yakalayıcı bunu `error` değil `paused` yazar.
 */
const pausingItems = new Set<string>();

export function markMediaPausing(itemId: string): void {
  pausingItems.add(itemId);
}

export function clearMediaPausing(itemId: string): void {
  pausingItems.delete(itemId);
}

/** yt-dlp sürecini öldürür (`.part` korunur). Süreç yoksa `false`. */
export async function cancelMediaDownload(itemId: string): Promise<boolean> {
  return invoke<boolean>('cancel_media_download', { itemId });
}

/**
 * Rust, kuyrukta beklerken duraklatılan iş için bu işareti döndürür. Böyle bir
 * hata `error` değil `paused` yazılır (P0-4 sözlüğü).
 */
export function isPausedError(error: unknown): boolean {
  return typeof error === 'string' && error.includes('IPTAL:');
}

/** Toplu duraklatmanın hedef seçimi: iki motorda yalnız aktif/kuyruk işler. */
export function pauseTargets(
  jobs: Pick<DownloadJob, 'id' | 'status'>[],
  items: Pick<Item, 'id' | 'download_status'>[],
): { turbo: Pick<DownloadJob, 'id' | 'status'>[]; vault: Pick<Item, 'id' | 'download_status'>[] } {
  return {
    turbo: jobs.filter((job) => job.status === 'active' || job.status === 'queued'),
    vault: items.filter(
      (item) => item.download_status === 'active' || item.download_status === 'queued',
    ),
  };
}

export interface PauseAllResult {
  turbo: number;
  vault: number;
  failed: number;
}

/**
 * Tepsi "İndirmeleri Duraklat": aktif ve kuyruktaki tüm işleri P0-4'ün
 * `paused` hattıyla durdurur. Turbo aktifleri motorda duraklatılır; yt-dlp
 * aktifleri süreç iptaliyle, kuyruktakiler tek kullanımlık iptal bayrağıyla
 * (bkz. `download.rs`) durur.
 */
export async function pauseAllActiveDownloads(): Promise<PauseAllResult> {
  const [jobs, items] = await Promise.all([listOpenDownloadJobs(), listDownloadedItems()]);
  const targets = pauseTargets(jobs, items);
  let turbo = 0;
  let vault = 0;
  let failed = 0;

  for (const job of targets.turbo) {
    try {
      if (job.status === 'active') await pauseTurboDownload(job.id);
      await updateDownloadJob(job.id, { status: 'paused', speed_bps: 0, eta_secs: 0 });
      turbo += 1;
    } catch {
      failed += 1;
    }
  }

  for (const item of targets.vault) {
    try {
      // Kuyruktaki yt-dlp çağrısı da iptal bayrağını almalı; yalnız süreç
      // öldürmek, kilidi bekleyen işi durdurmaz.
      markMediaPausing(item.id);
      const stopped = await cancelMediaDownload(item.id);
      // Çalışan iş arada bittiyse `done` durumunu `paused` ile ezme.
      if (item.download_status === 'active' && !stopped) continue;
      await setDownloadState(item.id, { status: 'paused', error: null });
      vault += 1;
    } catch {
      failed += 1;
    } finally {
      clearMediaPausing(item.id);
    }
  }

  if (turbo + vault > 0) notifyDownloadsChanged();
  return { turbo, vault, failed };
}

/**
 * Medya sayfası URL'sini (Facebook reel, YouTube, Instagram…) turbo motoru
 * yerine yt-dlp hattına verir: arşive kaydeder ve en iyi kalitede indirmeyi
 * arka planda başlatır. Aynı URL arşivde varsa yeni kayıt açmaz.
 */
export async function queueMediaPageDownload(url: string): Promise<Item> {
  const existing = (await listItems().catch(() => [] as Item[])).find((it) => it.url === url);
  const item = existing ?? (await createItem({ url, platform: detectPlatform(url), title: null }));
  void startDownload(item.id, url, 'video', 'best');
  return item;
}

export async function startDownload(
  itemId: string,
  url: string,
  kind: DownloadKind,
  quality: DownloadQuality = '720',
  formatId?: string,
  options?: DownloadOptions,
): Promise<string | null> {
  pausingItems.delete(itemId);
  // İzin bir kez istenir (yalnız `default` iken sorar); verilmezse OS
  // bildirimi sessizce atlanır, uygulama içi Notice kalır.
  requestNotificationPermission();
  lastSpec.set(itemId, { url, kind, quality, formatId, options });
  await setDownloadState(itemId, { status: 'queued', error: null });
  notifyDownloadsChanged();
  try {
    const out = await invoke<string>('download_media', {
      payload: {
        item_id: itemId,
        url,
        kind,
        quality,
        format_id: formatId ?? null,
        subfolder: options?.subfolder ?? null,
        cookies_from_browser: options?.cookiesFromBrowser ?? null,
      },
    });
    const localPath = out && out !== 'done' ? out : null;
    await setDownloadState(itemId, { status: 'done', local_path: localPath, error: null });
    return localPath;
  } catch (e) {
    if (pausingItems.has(itemId) || isPausedError(e)) {
      // Duraklatma süreç öldürdüğü için komut hata döner; durum hata değil
      // duraklatıldı'dır. `.part` yerinde kalır, devam `--continue` sürer.
      pausingItems.delete(itemId);
      await setDownloadState(itemId, { status: 'paused', error: null });
      return null;
    }
    // Ham mesaj (varsa `BILESEN_EKSIK:<id>` işaretiyle) DB'ye AYNEN yazılır:
    // böylece id korunur ve gösterim sınırında soyulup kurulum akışına bağlanabilir
    // (bkz. StoredDownloadError).
    const message = typeof e === 'string' ? e : e instanceof Error ? e.message : 'İndirme başarısız.';
    await setDownloadState(itemId, { status: 'error', error: message });
    return null;
  } finally {
    notifyDownloadsChanged();
  }
}

/** Duraklatılmış indirmeyi son tarifle sürdürür; tarif yoksa video/720. */
export function resumeDownload(itemId: string, url: string): Promise<string | null> {
  const spec = lastSpec.get(itemId);
  return startDownload(itemId, url, spec?.kind ?? 'video', spec?.quality ?? '720', spec?.formatId, spec?.options);
}

export interface RemoteFormat {
  id: string;
  height: number | null;
  ext: string;
  vcodec: string;
  acodec: string;
  filesize: number | null;
  fps: number | null;
}

// yt-dlp -J çıktısı: linkin GERÇEK seçenekleri (preset varsayımı yok).
export async function listFormats(url: string): Promise<RemoteFormat[]> {
  return invoke<RemoteFormat[]>('list_formats', { payload: { url } });
}

/**
 * Yaş doğrulaması, oturum ya da tarayıcı çerezi kaynaklı yt-dlp hatasını
 * tanır: backend'in Türkçe mesajı da ham İngilizce stderr de yakalanır.
 */
export function isCookieAuthError(error: string): boolean {
  const text = error.toLowerCase();
  const keys = [
    'yaş doğrulama',
    'bot doğrulama',
    'çerez veritabanı',
    'çerezleri aktar',
    'cookies.txt',
    'confirm your age',
    'age-restricted',
    'age restricted',
    'inappropriate for some users',
    'confirm you are not a bot',
    'not a bot',
    'could not copy',
    'cookie database',
    'database locked',
    'winerror 32',
    'sign in to confirm',
  ];
  return keys.some((key) => text.includes(key));
}

export function formatBytes(n: number | null): string {
  if (n == null) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export type TransferSort = 'newest' | 'oldest' | 'name' | 'size';

/** Sıralanabilir indirme satırı: görünüm modelinin yapısal alt kümesi. */
export interface SortableTransfer {
  title: string;
  size: number;
  createdAt: string;
}

/** Görünüm sırası — girdi dizisini değiştirmez (DB sırası korunur). */
export function sortTransfers<T extends SortableTransfer>(rows: T[], sort: TransferSort): T[] {
  const list = [...rows];
  switch (sort) {
    case 'oldest':
      return list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    case 'name':
      return list.sort((a, b) => a.title.localeCompare(b.title, 'tr'));
    case 'size':
      return list.sort((a, b) => b.size - a.size || b.createdAt.localeCompare(a.createdAt));
    default:
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/**
 * Hedefte aynı adlı dosya varsa `ad (2).uzantı` döner — üzerine yazmaz.
 * Varlık kontrolü Rust tarafında yapılır (dosya sistemi orada) ve yol izinli
 * köklerle sınırlanır.
 */
export async function uniqueDownloadPath(path: string): Promise<string> {
  return invoke<string>('unique_path', { path });
}

/**
 * Kategori → klasör adı. IDM'in Video/Music/Programs/Documents/Compressed
 * düzeni; adlar arayüzün sözlüğüyle (indirme filtresi etiketleri) aynıdır.
 */
export const CATEGORY_FOLDER: Record<DownloadCategory, string> = {
  video: 'Video',
  audio: 'Ses',
  archive: 'Sıkıştırılmış',
  document: 'Belge',
  program: 'Program',
  other: 'Diğer',
};

/**
 * Hedef yol. `separateFolders` açıkken dosya kendi kategorisinin alt klasörüne
 * iner; kapalıyken doğrudan indirme köküne.
 *
 * Klasör henüz yoksa sorun değil: `unique_path` yolu en yakın var olan atadan
 * çözümler, motor da indirmeye başlarken klasörü açar.
 */
export function destinationPath(
  dir: string,
  filename: string,
  category: DownloadCategory,
  separateFolders: boolean,
): string {
  const root = dir.replace(/[/\\]+$/, '');
  return separateFolders
    ? `${root}/${CATEGORY_FOLDER[category]}/${filename}`
    : `${root}/${filename}`;
}

// Single 'download-progress' subscription; unlistens on unmount.
export function useDownloadProgress(onEvent: (e: DownloadProgressEvent) => void): void {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    void listen<DownloadProgressEvent>('download-progress', (event) => {
      ref.current(event.payload);
    }).then((u) => {
      if (live) unlisten = u;
      else u();
    });
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);
}
