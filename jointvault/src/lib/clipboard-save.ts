import { createItem, listItemUrls } from './db/client';
import type { Item } from './db/types';
import { detectPlatform } from './platform';
import { isKnownUrl } from './urls';

/*
 * Panodan kaydetmenin TEK hattı. Pano izleyicisi (öneri çubuğu) ve tepsideki
 * "Panodan Kaydet" aynı aday kuralını ve aynı kayıt yolunu kullanır; ikinci
 * bir hat yoktur.
 */

export function isDirectDownloadUrl(url: string): boolean {
  const clean = url.split('?')[0].toLowerCase();
  return /\.(zip|rar|7z|tar|gz|bz2|xz|iso|dmg|exe|msi|apk|pdf|mp4|mkv|avi|mov|mp3|flac|wav)$/i.test(
    clean,
  );
}

/** Platform linki veya doğrudan dosya bağlantısı mı? Düz makale linki değil. */
export function clipboardCandidate(raw: string): boolean {
  const url = raw.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  return detectPlatform(url) !== 'other' || isDirectDownloadUrl(url);
}

export type SaveClipboardResult =
  | { status: 'saved'; item: Item }
  | { status: 'exists' }
  | { status: 'invalid' };

/**
 * Panodaki metni arşive kaydeder. Aday değilse `invalid`, URL zaten arşivdeyse
 * `exists` (ikinci kayıt açmaz), değilse kaydı oluşturur.
 */
export async function saveClipboardUrl(raw: string): Promise<SaveClipboardResult> {
  const url = raw.trim();
  if (!clipboardCandidate(url)) return { status: 'invalid' };

  const existing = (await listItemUrls()).map((item) => item.url);
  if (isKnownUrl(existing, url)) return { status: 'exists' };

  const item = await createItem({ url, platform: detectPlatform(url), title: null });
  return { status: 'saved', item };
}
