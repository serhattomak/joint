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
  pairStatus: null,
  devices: [],
  now: NOW,
  error: null,
  pairError: null,
  busy: false,
  pendingRevokeId: null,
  editingDeviceId: null,
  editName: '',
  renameError: null,
  copiedAddress: null,
  onToggle: noop,
  onRefreshPair: noop,
  onRequestRevoke: noop,
  onCancelRevoke: noop,
  onConfirmRevoke: noop,
  onStartRename: noop,
  onEditNameChange: noop,
  onSaveRename: noop,
  onCancelRename: noop,
  onCopyAddress: noop,
};

const pair = {
  url: 'http://jointvault.local:48120/pair#12345678',
  code: '12345678',
  expiresAt: NOW + 96_000,
  qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29"><path d="M4,4h1v1h-1z" fill="#000000"/></svg>',
  mdns: true,
};

const enabledStatus = {
  enabled: true,
  lanUrl: 'http://192.168.1.20:48120',
  deviceCount: 0,
  mdnsHost: 'jointvault.local',
  mdnsError: null,
};

const activePairStatus = { codeActive: true, expiresAt: pair.expiresAt };

const device = {
  id: 'device-1',
  name: 'Test Telefonu',
  createdAt: NOW - 10_000,
  lastSeenAt: NOW - 5 * 60_000,
};

describe('Telefon erişimi bölümü', () => {
  it('kapalıyken anahtarı, açıklamayı, uyarıyı ve üç adımlı rehberi gösterir; QR çizmez', () => {
    const html = renderToStaticMarkup(<PhoneAccessSection {...props} />);
    expect(html).toContain('Telefon erişimi');
    expect(html).toContain('role="switch"');
    expect(html).toContain('Düz HTTP; güvenilmeyen ağlarda kullanmayın.');
    expect(html).toContain('Telefon erişimi nedir?');
    expect(html).toContain('aynı Wi-Fi ağındaki telefon');
    expect(html).toContain('QR kodu telefonun kamerasıyla okut');
    expect(html).toContain('indirmeler doğrudan PC');
    expect(html).not.toContain('Eşleşme kodu');
    expect(html).not.toContain('data:image/svg+xml');
  });

  it('açıkken QR, mDNS + IP adresini, kopyalama düğmelerini, kodu ve geri sayımı gösterir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={enabledStatus}
        pair={pair}
        pairStatus={activePairStatus}
      />,
    );
    expect(html).toContain('data:image/svg+xml');
    expect(html).toContain('QR’ı telefonla okut');
    expect(html).toContain('http://jointvault.local:48120/pair#12345678');
    expect(html).toContain('http://192.168.1.20:48120/pair#12345678');
    expect(html).toContain('Kararlı adres (mDNS)');
    expect(html).toContain('Yerel ağ adresi (IP)');
    expect(html).toContain('mDNS adresini kopyala');
    expect(html).toContain('IP adresini kopyala');
    expect(html).toContain('Android’de .local çözülmezse IP adresini kullanın.');
    expect(html).toContain('12345678');
    expect(html).toContain('01:36');
    expect(html).toContain('Kod 2 dakika geçerlidir');
    expect(html).toContain('Henüz eşleşmiş cihaz yok.');
  });

  it('kopyalanan adresi "Kopyalandı" olarak işaretler', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={enabledStatus}
        pair={pair}
        pairStatus={activePairStatus}
        copiedAddress="primary"
      />,
    );
    expect(html).toContain('Kopyalandı');
    expect(html).toContain('Kopyala');
  });

  it('mDNS kurulamadıysa kısa uyarıyı ve IP birincil adresini gösterir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{
          ...enabledStatus,
          mdnsHost: null,
          mdnsError: 'mDNS başlatılamadı.',
        }}
        pair={{ ...pair, mdns: false, url: 'http://192.168.1.20:48120/pair#12345678' }}
        pairStatus={activePairStatus}
      />,
    );
    expect(html).toContain('mDNS yayını kurulamadı: mDNS başlatılamadı.');
    expect(html).toContain('http://192.168.1.20:48120/pair#12345678');
    expect(html).toContain('Yerel ağ adresi (IP)');
  });

  it('kod tüketilince eşleşen cihazı ve yeni kod düğmesini gösterir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ ...enabledStatus, deviceCount: 1 }}
        pair={pair}
        pairStatus={{ codeActive: false, expiresAt: null, lastPairedDevice: device }}
        devices={[device]}
      />,
    );
    expect(html).toContain('Eşleşti:');
    expect(html).toContain('Test Telefonu');
    expect(html).toContain('Eşleşme tamamlandı');
    expect(html).toContain('Yeni kod');
    expect(html).not.toContain('Kalan süre');
  });

  it('süresi dolunca kodu geçersiz gösterir ve yeni kod düğmesi sunar', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ enabled: true, deviceCount: 0 }}
        pair={{ ...pair, expiresAt: NOW - 1 }}
        pairStatus={{ codeActive: false, expiresAt: null }}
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
        status={{ ...enabledStatus, deviceCount: 1 }}
        pair={pair}
        pairStatus={activePairStatus}
        devices={[device]}
      />,
    );
    expect(html).toContain('Test Telefonu');
    expect(html).toContain('5 dk önce');
    expect(html).toContain('Yeniden adlandır');
    expect(html).toContain('İptal');
    expect(html).not.toContain('Henüz eşleşmiş cihaz yok.');
  });

  it('yeniden adlandırmayı satır içi girişe çevirir ve hatayı gösterir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ ...enabledStatus, deviceCount: 1 }}
        pair={pair}
        pairStatus={activePairStatus}
        devices={[device]}
        editingDeviceId={device.id}
        editName="Mutfak telefonu"
        renameError="Cihaz adı değiştirilemedi."
      />,
    );
    expect(html).toContain('aria-label="Cihaz adı"');
    expect(html).toContain('value="Mutfak telefonu"');
    expect(html).toContain('Kaydet');
    expect(html).toContain('Vazgeç');
    expect(html).toContain('Son görülme:');
    expect(html).toContain('Cihaz adı değiştirilemedi.');
    expect(html).not.toContain('Yeniden adlandır');
  });

  it('iptali onay adımına çevirir', () => {
    const html = renderToStaticMarkup(
      <PhoneAccessSection
        {...props}
        status={{ ...enabledStatus, deviceCount: 1 }}
        pair={pair}
        pairStatus={activePairStatus}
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
