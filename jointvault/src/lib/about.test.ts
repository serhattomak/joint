import { describe, expect, it } from 'vitest';
import type { HealthReport } from './health';
import { buildDiagnosticsReport, isNewerVersion } from './about';

const health: HealthReport = {
  ffmpeg: { available: false, version: null },
  ffprobe: { available: true, version: '7.0' },
  whisper: { available: false },
  models: { tiny: false, base: false, small: false, 'large-v3-q5_0': false, 'large-v3': false },
  download_dir: 'C:\\indirilenler',
};

describe('isNewerVersion', () => {
  it('v önekini yok sayar ve sürümü parça parça karşılaştırır', () => {
    expect(isNewerVersion('1.5.0', 'v1.6.0')).toBe(true);
    expect(isNewerVersion('1.5.0', '1.5.1')).toBe(true);
    expect(isNewerVersion('1.5.0', 'v1.5.0')).toBe(false);
    expect(isNewerVersion('1.5.0', 'v1.4.9')).toBe(false);
  });

  it('ayrıştırılamayan etiketi "yeni değil" sayar', () => {
    expect(isNewerVersion('1.5.0', 'son-sürüm')).toBe(false);
    expect(isNewerVersion('bilinmiyor', 'v9.9.9')).toBe(false);
  });
});

describe('buildDiagnosticsReport', () => {
  it('sürümü, dört yolu ve bileşen durumunu taşır', () => {
    const text = buildDiagnosticsReport({
      version: '1.5.0',
      userAgent: 'test-agent',
      paths: {
        data: 'C:\\veri',
        database: 'C:\\veri\\jointvault.db',
        backups: 'C:\\veri\\backups',
        downloads: 'C:\\indirilenler',
      },
      health,
    });

    expect(text).toContain('JointVault 1.5.0');
    expect(text).toContain('C:\\veri\\jointvault.db');
    expect(text).toContain('C:\\veri\\backups');
    expect(text).toContain('C:\\indirilenler');
    expect(text).toContain('FFmpeg: yok');
    expect(text).toContain('FFprobe: 7.0');
  });

  it('sağlık raporu yokken "bilinmiyor" yazar', () => {
    const text = buildDiagnosticsReport({
      version: '1.5.0',
      userAgent: 'test-agent',
      paths: { data: null, database: null, backups: null, downloads: null },
      health: null,
    });
    expect(text).toContain('FFmpeg: bilinmiyor');
    expect(text).toContain('Whisper: bilinmiyor');
  });
});
