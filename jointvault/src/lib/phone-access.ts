/*
 * Telefon erişimi — arayüz tipleri ve saf biçimlendirme.
 * Backend sözleşmesi: `jointvault/dev/phone-access.md` (Tauri komutları).
 */

export interface PhoneAccessStatus {
  enabled: boolean;
  lanUrl?: string;
  deviceCount: number;
  /** mDNS yayını açıksa `jointvault.local`; kapalıysa null. */
  mdnsHost?: string | null;
  /** Yayın kurulamadıysa Türkçe neden. */
  mdnsError?: string | null;
}

export interface PhonePairInfo {
  url: string;
  code: string;
  expiresAt: number;
  qrSvg: string;
  /** Adres mDNS adı mı (true) yoksa LAN IP yedeği mi (false)? */
  mdns?: boolean;
}

export interface PhonePairStatus {
  codeActive: boolean;
  expiresAt?: number | null;
  lastPairedDevice?: PhoneDevice | null;
}

export type PhonePairPhase = 'pending' | 'active' | 'paired' | 'expired' | 'invalid';

export interface PhonePairAddress {
  kind: 'mdns' | 'lan';
  label: string;
  url: string;
}

export interface PhonePairAddresses {
  primary: PhonePairAddress;
  secondary: PhonePairAddress | null;
  mdnsError: string | null;
}

export interface PhoneDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
}

/** Masaüstü "Telefona gönder" düğmesinin durumu (Gelen kutusu kapısı). */
export interface PhoneOutboxState {
  canSend: boolean;
  /** Pasifse Türkçe neden; gönderilebiliyorsa null. */
  reason: string | null;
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

/** Kodun gerçek son geçerlilik anı: canlı durum aktifse onun süresi kazanır. */
export function pairExpiresAt(
  pair: PhonePairInfo | null,
  status: PhonePairStatus | null,
): number | null {
  if (!pair) return null;
  return status?.codeActive && status.expiresAt ? status.expiresAt : pair.expiresAt;
}

const PAIR_CODE_TTL_MS = 2 * 60_000;
/** Saat farkı için tolerans: eşleşme koddan hemen sonra yazılır. */
const PAIR_CLOCK_SLACK_MS = 5_000;

/**
 * Kod tüketildiyse hangi cihazın eşleştiğini söyler. `lastPairedDevice`
 * yalnız bu kodun ömründe oluşturulduysa bu koda aittir; eski cihazlar
 * "Eşleşti" durumunu yanlışlıkla canlandırmaz.
 */
export function pairedDeviceFor(
  pair: PhonePairInfo | null,
  status: PhonePairStatus | null,
): PhoneDevice | null {
  if (!pair || !status || status.codeActive) return null;
  const device = status.lastPairedDevice;
  if (!device) return null;
  const issuedAt = pair.expiresAt - PAIR_CODE_TTL_MS;
  return device.createdAt >= issuedAt - PAIR_CLOCK_SLACK_MS ? device : null;
}

/** Eşleşme panelinin durumu; tüketim, süre dolması ve yanlış denemeden ayrılır. */
export function pairPhase(
  pair: PhonePairInfo | null,
  status: PhonePairStatus | null,
  now: number,
): PhonePairPhase {
  if (!pair) return 'pending';
  const expiresAt = pairExpiresAt(pair, status) ?? pair.expiresAt;
  if (status?.codeActive && !isPairExpired(expiresAt, now)) return 'active';
  if (status && !status.codeActive) {
    if (pairedDeviceFor(pair, status)) return 'paired';
    return isPairExpired(expiresAt, now) ? 'expired' : 'invalid';
  }
  return isPairExpired(expiresAt, now) ? 'expired' : 'active';
}

function pairUrl(base: string | null | undefined, code: string): string | null {
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/pair#${code}`;
}

/**
 * Adres bloğu: mDNS birincil, LAN IP ikincil. QR hâlâ `pair.url` ile
 * çizilir; burada yalnız gösterilen/kopyalanan adresler türetilir.
 */
export function phonePairAddresses(
  status: PhoneAccessStatus | null,
  pair: PhonePairInfo | null,
): PhonePairAddresses | null {
  if (!pair) return null;
  const lanUrl = pairUrl(status?.lanUrl, pair.code);
  const mdnsUrl = pairUrl(
    status?.mdnsHost ? `http://${status.mdnsHost}:48120` : null,
    pair.code,
  );
  const mdnsPrimary = pair.mdns === true;
  const primary: PhonePairAddress =
    mdnsPrimary && (mdnsUrl || pair.url)
      ? {
          kind: 'mdns',
          label: 'Kararlı adres (mDNS)',
          url: mdnsUrl ?? pair.url,
        }
      : {
          kind: 'lan',
          label: 'Yerel ağ adresi (IP)',
          url: lanUrl ?? pair.url,
        };
  const alternate = primary.kind === 'mdns' ? lanUrl : mdnsUrl;
  const secondary: PhonePairAddress | null =
    alternate && alternate !== primary.url
      ? {
          kind: primary.kind === 'mdns' ? 'lan' : 'mdns',
          label: primary.kind === 'mdns' ? 'Yerel ağ adresi (IP)' : 'Kararlı adres (mDNS)',
          url: alternate,
        }
      : null;
  return { primary, secondary, mdnsError: status?.mdnsError ?? null };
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
