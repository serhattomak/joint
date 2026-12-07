import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PhoneAccessSection,
  type PhoneAccessSectionProps,
} from '@/components/settings/PhoneAccessTab';

const noop = (): void => undefined;

const NOW = 1_700_000_000_000;

const props: PhoneAccessSectionProps = {
  status: { enabled: false, deviceCount: 0 },
  pair: null,
  devices: [],
  now: NOW,
  error: null,
  pairError: null,
  busy: false,
  pendingRevokeId: null,
  onToggle: noop,
  onRefreshPair: noop,
  onRequestRevoke: noop,
  onCancelRevoke: noop,
  onConfirmRevoke: noop,
};

const pair = {
  url: 'http://192.168.1.20:48120/pair#12345678',
  code: '12345678',
  expiresAt: NOW + 96_000,
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29"><path d="M4,4h1v1h-1z" fill="#000000"/></svg>',
};

const device = {
  id: 'device-1',
  name: 'Test Telefonu',
  createdAt: NOW - 60_000,
  lastSeenAt: NOW - 5 * 60_000,
};

describe('Telefon erişimi bölümü', () => {
  it('kapalıyken anahtarı, açıklamayı ve uyarıyı gösterir; QR çizmez', () => {
    const html = renderToStaticMarkup(<PhoneAccessSection {...props} />);
    expect(html).toContain('Telefon erişimi');
    expect(html).toContain('role="switch"');
    expect(html).toContain('Düz HTTP; güvenilmeyen ağlarda kullanmayın.');
    expect(html).not.toContain('Eşleşme kodu');
    expect(html).not.toContain('data:image/svg+xml');
  });

  it('açıkken QR, adres, 8 haneli kod ve geri sayımı gösterir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ enabled: true, lanUrl: 'http://192.168.1.20:48120', deviceCount: 0 }}
        pair={pair}
      />,
    );
    expect(html).toContain('data:image/svg+xml');
    expect(html).toContain(pair.url);
    expect(html).toContain('12345678');
    expect(html).toContain('01:36');
    expect(html).toContain('Kod 2 dakika geçerlidir');
    expect(html).toContain('Henüz eşleşmiş cihaz yok.');
  });

  it('süresi dolunca kodu geçersiz gösterir ve yeni kod düğmesi sunar', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ enabled: true, deviceCount: 0 }}
        pair={{ ...pair, expiresAt: NOW - 1 }}
      />,
    );
    expect(html).toContain('Süresi doldu');
    expect(html).toContain('Kodun süresi doldu. Yeni kod alın.');
    expect(html).toContain('Yeni kod');
    expect(html).not.toContain('Kod 2 dakika geçerlidir');
  });

  it('cihaz listesini ad ve son görülmeyle çizer', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ enabled: true, deviceCount: 1 }}
        pair={pair}
        devices={[device]}
      />,
    );
    expect(html).toContain('Test Telefonu');
    expect(html).toContain('5 dk önce');
    expect(html).toContain('İptal');
    expect(html).not.toContain('Henüz eşleşmiş cihaz yok.');
  });

  it('iptali onay adımına çevirir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ enabled: true, deviceCount: 1 }}
        pair={pair}
        devices={[device]}
        pendingRevokeId={device.id}
      />,
    );
    expect(html).toContain('Erişim iptal edilsin mi?');
    expect(html).toContain('Vazgeç');
    expect(html).toContain('İptal et');
    expect(html).not.toContain('>İptal<');
  });
});
