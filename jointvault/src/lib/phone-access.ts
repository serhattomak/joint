/*
 * Telefon erişimi — arayüz tipleri ve saf biçimlendirme.
 * Backend sözleşmesi: `jointvault/dev/phone-access.md` (Tauri komutları).
 */

export interface PhoneAccessStatus {
  enabled: boolean;
  lanUrl?: string;
  deviceCount: number;
}

export interface PhonePairInfo {
  url: string;
  code: string;
  expiresAt: number;
  qrSvg: string;
}

export interface PhoneDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
}

/** Her zaman görünür uyarı (v1'de TLS yok). */
export const PHONE_WARNING = 'Düz HTTP; güvenilmeyen ağlarda kullanmayın.';

/**
 * `downloads.source` → satır etiketi. Telefon kaynaklı satırlar `telefon:<cihaz>`
 * taşır (göç 11); masaüstü satırları `null` döner.
 */
export function phoneSourceLabel(source: string | null | undefined): string | null {
  if (!source || !source.startsWith('telefon:')) return null;
  const name = source.slice('telefon:'.length).trim();
  return name ? `Telefon · ${name}` : 'Telefon';
}

/** QR SVG'yi `<img>` kaynağına çevirir: SVG içindeki betik çalışamaz. */
export function qrDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function remainingMs(expiresAt: number, now: number): number {
  return Math.max(0, expiresAt - now);
}

export function isPairExpired(expiresAt: number, now: number): boolean {
  return remainingMs(expiresAt, now) <= 0;
}

/** `mm:ss`; süre dolduğunda `00:00`. */
export function formatCountdown(expiresAt: number, now: number): string {
  const total = Math.ceil(remainingMs(expiresAt, now) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const LAST_SEEN_DATE = new Intl.DateTimeFormat('tr-TR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Cihazın son görülme anı: göreli, bir günden eskisinde tarih. */
export function formatLastSeen(lastSeenAt: number | null, now: number): string {
  if (!lastSeenAt) return 'Henüz bağlanmadı';
  const diff = Math.max(0, now - lastSeenAt);
  if (diff < MINUTE) return 'az önce';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} dk önce`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} sa önce`;
  return LAST_SEEN_DATE.format(new Date(lastSeenAt));
}
