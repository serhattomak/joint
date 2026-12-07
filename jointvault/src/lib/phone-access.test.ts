import { describe, expect, it } from 'vitest';
import {
  formatCountdown,
  formatLastSeen,
  isPairExpired,
  phoneSourceLabel,
  qrDataUrl,
} from '@/lib/phone-access';

const NOW = 1_700_000_000_000;

describe('telefon erişimi biçimlendirme', () => {
  it('geri sayımı mm:ss yazar ve süre dolunca sıfırlar', () => {
    expect(formatCountdown(NOW + 96_000, NOW)).toBe('01:36');
    expect(formatCountdown(NOW + 1_500, NOW)).toBe('00:02');
    expect(formatCountdown(NOW, NOW)).toBe('00:00');
    expect(formatCountdown(NOW - 5_000, NOW)).toBe('00:00');
    expect(isPairExpired(NOW, NOW)).toBe(true);
    expect(isPairExpired(NOW + 1, NOW)).toBe(false);
  });

  it('son görülmeyi göreli anlatır', () => {
    expect(formatLastSeen(null, NOW)).toBe('Henüz bağlanmadı');
    expect(formatLastSeen(NOW - 30_000, NOW)).toBe('az önce');
    expect(formatLastSeen(NOW - 5 * 60_000, NOW)).toBe('5 dk önce');
    expect(formatLastSeen(NOW - 3 * 3_600_000, NOW)).toBe('3 sa önce');
    expect(formatLastSeen(NOW - 2 * 86_400_000, NOW)).toMatch(/\d{2}\.\d{2}\.\d{4}/);
  });

  it('downloads.source alanını kaynak etiketine çevirir', () => {
    expect(phoneSourceLabel('telefon:Pixel 7')).toBe('Telefon · Pixel 7');
    expect(phoneSourceLabel('telefon:')).toBe('Telefon');
    expect(phoneSourceLabel('https://example.com/a.zip')).toBeNull();
    expect(phoneSourceLabel(null)).toBeNull();
  });

  it('QR SVG\'yi güvenli img veri adresine çevirir', () => {
    const src = qrDataUrl('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(src.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(src).not.toContain('<svg');
    expect(src).toContain('%3Csvg');
  });
});
