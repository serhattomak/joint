import { describe, expect, it } from 'vitest';
import { srtToVtt, subtitleCandidates } from './subtitles';

describe('SRT → WebVTT', () => {
  it('zaman damgalarını WebVTT biçimine çevirir', () => {
    const srt = '1\n00:00:01,000 --> 00:00:03,500\nMerhaba\n';
    expect(srtToVtt(srt)).toBe('WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.500\nMerhaba\n');
  });

  it('çok cue’lu dosyada her damgayı çevirir', () => {
    const srt = '1\n00:00:00,000 --> 00:00:01,000\nA\n\n2\n00:00:02,250 --> 00:00:04,000\nB\n';
    const vtt = srtToVtt(srt);
    expect(vtt).toContain('00:00:00.000 --> 00:00:01.000');
    expect(vtt).toContain('00:00:02.250 --> 00:00:04.000');
    expect(vtt?.startsWith('WEBVTT\n\n')).toBe(true);
  });

  it('boş veya cue içermeyen metinde null döner', () => {
    expect(srtToVtt('')).toBeNull();
    expect(srtToVtt('bu bir srt değil')).toBeNull();
    expect(srtToVtt('1\n00:00:01,000 --> 00:00:03,500\n')).toBeNull();
  });

  it('BOM ve CRLF temizler', () => {
    const srt = '\uFEFF1\r\n00:00:00,000 --> 00:00:01,000\r\nA\r\n';
    expect(srtToVtt(srt)).toBe('WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\nA\n');
  });
});

describe('altyazı aday yolları', () => {
  it('araç çıktılarıyla aynı iki dosyayı arar', () => {
    expect(subtitleCandidates('C:\\v\\klip.mp4')).toEqual([
      'C:\\v\\klip-transkript.srt',
      'C:\\v\\klip-cikartilmis.srt',
    ]);
  });
});
