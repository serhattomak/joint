import { describe, expect, it } from 'vitest';
import { clipboardCandidate, isDirectDownloadUrl } from './clipboard-save';

describe('clipboardCandidate', () => {
  it('platform ve doğrudan dosya bağlantısını aday sayar', () => {
    expect(clipboardCandidate('https://www.youtube.com/watch?v=1')).toBe(true);
    expect(clipboardCandidate('https://x.com/kullanici/status/1')).toBe(true);
    expect(clipboardCandidate('https://example.com/arsiv.zip?x=1')).toBe(true);
    expect(clipboardCandidate('https://example.com/klip.MP4')).toBe(true);
  });

  it('platform olmayan makale linkini ve pano metnini aday saymaz', () => {
    expect(clipboardCandidate('https://example.com/makale')).toBe(false);
    expect(clipboardCandidate('sadece düz metin')).toBe(false);
    expect(clipboardCandidate('ftp://example.com/a.zip')).toBe(false);
  });
});

describe('isDirectDownloadUrl', () => {
  it('uzantıyı sorgu dizesinden önce okur', () => {
    expect(isDirectDownloadUrl('https://example.com/a.pdf?token=1')).toBe(true);
    expect(isDirectDownloadUrl('https://example.com/a.pdfx')).toBe(false);
  });
});
