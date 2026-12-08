import { invoke } from '@tauri-apps/api/core';

export interface LatestRelease {
  tag: string;
  url: string;
  notes: string;
  publishedAt: string;
}

/**
 * GitHub `releases/latest` sürümünü okur.
 * Yayınlanmış sürüm yoksa `null`; ağ/API hatası fırlatır. Arayüz ikisini ayrı
 * gösterir — sessiz çökme veya sahte "güncelleme var" yok.
 */
export async function checkLatestRelease(): Promise<LatestRelease | null> {
  return invoke<LatestRelease | null>('check_latest_release');
}
