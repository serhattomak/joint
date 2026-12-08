import { describe, expect, it } from 'vitest';
import { defaultOptions, type ConversionOptions } from './conversion';
import { estimateConversionBytes } from './conversion-estimate';

const MB = 1024 * 1024;

const options = (patch: Partial<ConversionOptions> = {}): ConversionOptions => ({
  ...defaultOptions(),
  ...patch,
});

describe('estimateConversionBytes', () => {
  it('kaynak boyutu yoksa tahmin üretmez', () => {
    expect(
      estimateConversionBytes({
        family: 'video',
        target: 'mp4',
        sourceBytes: null,
        options: options(),
      }),
    ).toBeNull();
    expect(
      estimateConversionBytes({
        family: 'video',
        target: 'mp4',
        sourceBytes: 0,
        options: options(),
      }),
    ).toBeNull();
    expect(
      estimateConversionBytes({
        family: 'unknown',
        target: 'mp4',
        sourceBytes: 10 * MB,
        options: options(),
      }),
    ).toBeNull();
    expect(
      estimateConversionBytes({
        family: 'video',
        target: 'docx',
        sourceBytes: 10 * MB,
        options: options(),
      }),
    ).toBeNull();
  });

  it('video kalitesi büyüdükçe tahmin büyür', () => {
    const base = { family: 'video' as const, target: 'mp4', sourceBytes: 100 * MB };
    const compact = estimateConversionBytes({
      ...base,
      options: options({ quality: 'compact' }),
    });
    const balanced = estimateConversionBytes({
      ...base,
      options: options({ quality: 'balanced' }),
    });
    const high = estimateConversionBytes({ ...base, options: options({ quality: 'high' }) });
    expect(compact).not.toBeNull();
    expect(balanced).not.toBeNull();
    expect(high).not.toBeNull();
    expect(compact!).toBeLessThan(balanced!);
    expect(balanced!).toBeLessThan(high!);
  });

  it('çözünürlük ve kare hızı düştükçe tahmin düşer', () => {
    const base = { family: 'video' as const, target: 'mp4', sourceBytes: 100 * MB };
    const uhd = estimateConversionBytes({
      ...base,
      options: options({ resolution: '2160' }),
    });
    const hd = estimateConversionBytes({
      ...base,
      options: options({ resolution: '1080' }),
    });
    const sd = estimateConversionBytes({ ...base, options: options({ resolution: '720' }) });
    expect(uhd!).toBeGreaterThan(hd!);
    expect(hd!).toBeGreaterThan(sd!);

    const fps60 = estimateConversionBytes({ ...base, options: options({ fps: '60' }) });
    const fps15 = estimateConversionBytes({ ...base, options: options({ fps: '15' }) });
    expect(fps60!).toBeGreaterThan(fps15!);
  });

  it('ses bit hızı tahmini doğrusal büyütür', () => {
    const base = {
      family: 'audio' as const,
      target: 'mp3',
      sourceBytes: 100 * MB,
      options: options({ audio_bitrate: '96' }),
    };
    const low = estimateConversionBytes(base);
    const high = estimateConversionBytes({
      ...base,
      options: options({ audio_bitrate: '320' }),
    });
    expect(low).not.toBeNull();
    expect(high).not.toBeNull();
    expect(high!).toBeGreaterThan(low!);
  });

  it('GIF genişliği ve fps tahmini büyütür', () => {
    const base = {
      family: 'video' as const,
      target: 'gif',
      sourceBytes: 10 * MB,
      options: options({ gif_width: 320, gif_fps: 10 }),
    };
    const small = estimateConversionBytes(base);
    const wide = estimateConversionBytes({
      ...base,
      options: options({ gif_width: 640, gif_fps: 10 }),
    });
    const fast = estimateConversionBytes({
      ...base,
      options: options({ gif_width: 320, gif_fps: 20 }),
    });
    expect(small).not.toBeNull();
    expect(wide!).toBeGreaterThan(small!);
    expect(fast!).toBeGreaterThan(small!);
  });

  it('sabit örnek değerlerle çivilenir (sahte kesinlik yok, kaba tahmin)', () => {
    // 100 MB video → dengeli mp4: 0.8 katsayısı.
    expect(
      estimateConversionBytes({
        family: 'video',
        target: 'mp4',
        sourceBytes: 100 * MB,
        options: options(),
      }),
    ).toBe(Math.round(80 * MB));

    // 100 MB belge → baskı PDF: 0.9 katsayısı.
    expect(
      estimateConversionBytes({
        family: 'document',
        target: 'pdf',
        sourceBytes: 100 * MB,
        options: options({ pdf_quality: 'print' }),
      }),
    ).toBe(Math.round(90 * MB));

    // 100 MB ses → 192 kbps mp3: 0.55 katsayısı.
    expect(
      estimateConversionBytes({
        family: 'audio',
        target: 'mp3',
        sourceBytes: 100 * MB,
        options: options({ audio_bitrate: '192' }),
      }),
    ).toBe(Math.round(55 * MB));
  });

  it('bozuk ve sonsuz değerlerde NaN üretmez', () => {
    for (const sourceBytes of [NaN, Infinity, -5]) {
      const value = estimateConversionBytes({
        family: 'video',
        target: 'mp4',
        sourceBytes,
        options: options(),
      });
      expect(value).toBeNull();
    }
  });
});
