import { describe, expect, it } from 'vitest';
import {
  formatJobDuration,
  historyKindFilter,
  historyRowView,
  jobKindLabel,
  jobSettingsSummary,
  parseJobSettings,
  parseJobStringArray,
} from './media-jobs';
import type { ConversionJobRow } from './db/types';

const row = (patch: Partial<ConversionJobRow> = {}): ConversionJobRow => ({
  id: 'j1',
  input_path: 'C:\\arsiv\\a.mp4',
  output_paths: ['C:\\arsiv\\a-mp4.mp4'],
  target: 'mp4',
  source_kind: 'video',
  status: 'done',
  error_message: null,
  size_bytes: null,
  created_at: '2026-12-08T10:00:00.000Z',
  finished_at: '2026-12-08T10:00:05.000Z',
  job_kind: 'convert',
  inputs: ['C:\\arsiv\\a.mp4'],
  settings: {},
  duration_ms: 5000,
  ...patch,
});

describe('historyKindFilter', () => {
  it('tür listesini parametreli IN cümlesine çevirir', () => {
    expect(historyKindFilter(['merge', 'gif'], 2)).toEqual({
      clause: ' WHERE job_kind IN ($2, $3)',
      params: ['merge', 'gif'],
    });
  });

  it('boş ya da tanımsız listede filtre üretmez', () => {
    expect(historyKindFilter(undefined, 2)).toEqual({ clause: '', params: [] });
    expect(historyKindFilter([], 1)).toEqual({ clause: '', params: [] });
  });
});

describe('formatJobDuration', () => {
  it('bilinmeyen süreyi tire ile söyler', () => {
    expect(formatJobDuration(null)).toBe('—');
    expect(formatJobDuration(0)).toBe('—');
  });

  it('saniye ve dakikayı okunur yazar', () => {
    expect(formatJobDuration(1500)).toBe('2 sn');
    expect(formatJobDuration(65_000)).toBe('1 dk 5 sn');
  });
});

describe('jobSettingsSummary', () => {
  it('dönüştürme ayarlarını kısa özetler', () => {
    expect(
      jobSettingsSummary({
        job_kind: 'convert',
        target: 'mp4',
        inputs: ['C:\\a.mp4'],
        settings: { quality: 'balanced', resolution: '1080', audio_bitrate: '192' },
      }),
    ).toBe('Dengeli · 1080p · 192 kbps');
  });

  it('PDF aracını adlandırır', () => {
    expect(
      jobSettingsSummary({
        job_kind: 'pdf',
        target: 'pdf',
        inputs: ['C:\\a.pdf'],
        settings: { tool: 'merge' },
      }),
    ).toBe('Birleştir');
  });

  it('birleştirmede dosya sayısını söyler', () => {
    expect(
      jobSettingsSummary({
        job_kind: 'merge',
        target: 'mp4',
        inputs: ['a.mp4', 'b.mp4', 'c.mp4'],
        settings: {},
      }),
    ).toBe('3 dosya');
  });

  it('GIF ölçülerini Türkçe ondalıkla yazar', () => {
    expect(
      jobSettingsSummary({
        job_kind: 'gif',
        target: 'gif',
        inputs: ['a.mp4'],
        settings: { format: 'gif', from: 1.5, to: 4, width: 320, fps: 10 },
      }),
    ).toBe('GIF · 1,5–4 sn · 320 px · 10 fps');
  });

  it('sessizlik önizlemesini işaretler', () => {
    expect(
      jobSettingsSummary({
        job_kind: 'silence',
        target: 'mp4',
        inputs: ['a.mp4'],
        settings: { preset: 'normal', preview: true },
      }),
    ).toBe('Normal · önizleme');
  });
});

describe('jobKindLabel', () => {
  it('bilinen türleri Türkçe adlandırır', () => {
    expect(jobKindLabel('merge')).toBe('Birleştirme');
    expect(jobKindLabel('transcribe')).toBe('Altyazı üretimi');
  });

  it('bilinmeyen türü uygulamayı düşürmeden genel adlandırır', () => {
    expect(jobKindLabel('gelecek-tur')).toBe('İş');
  });
});

describe('JSON ayrıştırma', () => {
  it('bozuk JSON ve yanlış tipleri güvenle boşaltır', () => {
    expect(parseJobSettings('bozuk')).toEqual({});
    expect(parseJobSettings('[]')).toEqual({});
    expect(parseJobSettings('{"quality":"balanced"}')).toEqual({ quality: 'balanced' });
    expect(parseJobStringArray('["a",1,"b"]')).toEqual(['a', 'b']);
    expect(parseJobStringArray('{}')).toEqual([]);
  });
});

describe('historyRowView', () => {
  it('var olan çıktıyı yol olarak gösterir', () => {
    const view = historyRowView(
      row(),
      new Set(['C:\\arsiv\\a.mp4', 'C:\\arsiv\\a-mp4.mp4']),
    );
    expect(view.outputMissing).toBe(false);
    expect(view.inputMissing).toBe(false);
    expect(view.meta).toBe('→ a-mp4.mp4');
  });

  it('silinmiş çıktıyı dürüstçe söyler', () => {
    const view = historyRowView(row(), new Set(['C:\\arsiv\\a.mp4']));
    expect(view.outputMissing).toBe(true);
    expect(view.meta).toBe('çıktı silinmiş: a-mp4.mp4');
  });

  it('silinmiş kaynağı işaretler', () => {
    const view = historyRowView(row(), new Set());
    expect(view.inputMissing).toBe(true);
    expect(view.sourceLabel).toBe('a.mp4');
  });

  it('durum okunamadıysa suçlama basmaz', () => {
    const view = historyRowView(row(), null);
    expect(view.inputMissing).toBe(false);
    expect(view.outputMissing).toBe(false);
  });

  it('çok çıktılı işte sayıyı söyler, biri eksikse işaretler', () => {
    const multi = row({
      output_paths: ['C:\\arsiv\\a-1.png', 'C:\\arsiv\\a-2.png'],
      target: 'png',
    });
    expect(historyRowView(multi, new Set(['C:\\arsiv\\a.mp4', 'C:\\arsiv\\a-1.png', 'C:\\arsiv\\a-2.png'])).meta).toBe(
      '→ 2 çıktı',
    );
    const missing = historyRowView(multi, new Set(['C:\\arsiv\\a.mp4', 'C:\\arsiv\\a-1.png']));
    expect(missing.outputMissing).toBe(true);
    expect(missing.meta).toBe('çıktı silinmiş: a-2.png');
  });
});
