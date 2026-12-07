import { describe, expect, it } from 'vitest';
import {
  formatCountdown,
  formatLastSeen,
  isPairExpired,
  pairPhase,
  pairedDeviceFor,
  phonePairAddresses,
  phoneSourceLabel,
  qrDataUrl,
} from '@/lib/phone-access';

const NOW = 1_700_000_000_000;

const pair = {
  url: 'http://jointvault.local:48120/pair#12345678',
  code: '12345678',
  expiresAt: NOW + 96_000,
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  mdns: true,
};

const lanStatus = {
  enabled: true,
  lanUrl: 'http://192.168.1.20:48120',
  deviceCount: 1,
  mdnsHost: 'jointvault.local',
  mdnsError: null,
};

const pairedDevice = {
  id: 'device-1',
  name: 'Test Telefonu',
  createdAt: NOW - 10_000,
  lastSeenAt: NOW - 5_000,
};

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

describe('canlı eşleşme durumu', () => {
  it('aktif, tüketilmiş, süresi dolmuş ve geçersiz kodu ayırır', () => {
    expect(
      pairPhase(pair, { codeActive: true, expiresAt: pair.expiresAt }, NOW),
    ).toBe('active');
    expect(
      pairPhase(pair, { codeActive: false, expiresAt: null, lastPairedDevice: pairedDevice }, NOW),
    ).toBe('paired');
    expect(
      pairPhase({ ...pair, expiresAt: NOW - 1 }, { codeActive: false, expiresAt: null }, NOW),
    ).toBe('expired');
    expect(pairPhase(pair, { codeActive: false, expiresAt: null }, NOW)).toBe('invalid');
    expect(pairPhase(null, null, NOW)).toBe('pending');
  });

  it('eski cihazı bu kodun eşleşmesi saymaz', () => {
    const oldDevice = { ...pairedDevice, createdAt: NOW - 10 * 60_000 };
    expect(
      pairedDeviceFor(pair, { codeActive: false, lastPairedDevice: oldDevice }),
    ).toBeNull();
    expect(
      pairedDeviceFor(pair, { codeActive: false, lastPairedDevice: pairedDevice })?.id,
    ).toBe('device-1');
    expect(
      pairedDeviceFor(pair, { codeActive: true, lastPairedDevice: pairedDevice }),
    ).toBeNull();
  });

  it('mDNS adresini birincil, LAN IP’sini ikincil verir', () => {
    const addresses = phonePairAddresses(lanStatus, pair);
    expect(addresses?.primary.kind).toBe('mdns');
    expect(addresses?.primary.url).toBe('http://jointvault.local:48120/pair#12345678');
    expect(addresses?.secondary?.kind).toBe('lan');
    expect(addresses?.secondary?.url).toBe('http://192.168.1.20:48120/pair#12345678');
    expect(addresses?.mdnsError).toBeNull();
  });

  it('mDNS yoksa IP’yi birincil yapar ve hatayı taşır', () => {
    const addresses = phonePairAddresses(
      {
        enabled: true,
        lanUrl: 'http://192.168.1.20:48120',
        deviceCount: 0,
        mdnsHost: null,
        mdnsError: 'mDNS başlatılamadı.',
      },
      { ...pair, mdns: false, url: 'http://192.168.1.20:48120/pair#12345678' },
    );
    expect(addresses?.primary.kind).toBe('lan');
    expect(addresses?.primary.url).toBe('http://192.168.1.20:48120/pair#12345678');
    expect(addresses?.secondary).toBeNull();
    expect(addresses?.mdnsError).toBe('mDNS başlatılamadı.');
  });
});
