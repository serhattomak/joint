import { describe, expect, it } from 'vitest';
import type { DownloadJob } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { isMediaPageUrl } from './platform';
import { isHtmlContentType } from './turbo_download';
import {
  CATEGORY_FOLDER,
  destinationPath,
  isCookieAuthError,
  isPausedError,
  pauseTargets,
  sortTransfers,
} from './downloads';

describe('medya sayfası yönlendirmesi', () => {
  it('bilinen medya sitelerini yakalar (Facebook reels dahil)', () => {
    expect(isMediaPageUrl('https://www.facebook.com/reel/1622907669881198')).toBe(true);
    expect(isMediaPageUrl('https://m.facebook.com/watch/?v=1')).toBe(true);
    expect(isMediaPageUrl('https://fb.watch/abc/')).toBe(true);
    expect(isMediaPageUrl('https://www.instagram.com/reel/x/')).toBe(true);
    expect(isMediaPageUrl('https://www.youtube.com/watch?v=abc')).toBe(true);
  });

  it('doğrudan dosya ve sahte alan adlarını yakalamaz', () => {
    expect(isMediaPageUrl('https://video.fist4-1.fna.fbcdn.net/x.mp4')).toBe(false);
    expect(isMediaPageUrl('https://facebook.com.evil.test/reel/1')).toBe(false);
    expect(isMediaPageUrl('https://example.com/a.zip')).toBe(false);
  });

  it('HTML content-type tanınır', () => {
    expect(isHtmlContentType('text/html; charset=utf-8')).toBe(true);
    expect(isHtmlContentType('application/xhtml+xml')).toBe(true);
    expect(isHtmlContentType('video/mp4')).toBe(false);
    expect(isHtmlContentType(null)).toBe(false);
  });
});

describe('destinationPath (kategori klasörleri)', () => {
  it('açıkken dosyayı türüne göre alt klasöre koyar', () => {
    expect(destinationPath('C:\\dl\\', 'arsiv.zip', 'archive', true)).toBe(
      'C:\\dl/Sıkıştırılmış/arsiv.zip',
    );
    expect(destinationPath('C:\\dl', 'klip.mp4', 'video', true)).toBe('C:\\dl/Video/klip.mp4');
  });

  it('kapalıyken doğrudan indirme köküne koyar', () => {
    expect(destinationPath('C:\\dl\\', 'arsiv.zip', 'archive', false)).toBe('C:\\dl/arsiv.zip');
  });

  it('her kategori için bir klasör adı tanımlıdır', () => {
    const categories = ['video', 'audio', 'archive', 'document', 'program', 'other'] as const;
    for (const c of categories) {
      expect(CATEGORY_FOLDER[c]).toBeTruthy();
    }
  });
});

describe('sortTransfers', () => {
  const row = (title: string, size: number, createdAt: string) => ({ title, size, createdAt });

  const rows = [
    row('b.zip', 300, '2026-01-02T00:00:00Z'),
    row('a.mp4', 900, '2026-01-03T00:00:00Z'),
    row('c.mp3', 100, '2026-01-01T00:00:00Z'),
  ];

  it('ada ve boyuta göre sıralar', () => {
    expect(sortTransfers(rows, 'name').map((r) => r.title)).toEqual(['a.mp4', 'b.zip', 'c.mp3']);
    expect(sortTransfers(rows, 'size').map((r) => r.title)).toEqual(['a.mp4', 'b.zip', 'c.mp3']);
  });

  it('en yeni/en eski tarihe göre sıralar ve girdiyi değiştirmez', () => {
    expect(sortTransfers(rows, 'oldest').map((r) => r.title)).toEqual(['c.mp3', 'b.zip', 'a.mp4']);
    expect(sortTransfers(rows, 'newest').map((r) => r.title)).toEqual(['a.mp4', 'b.zip', 'c.mp3']);
    expect(rows.map((r) => r.title)).toEqual(['b.zip', 'a.mp4', 'c.mp3']);
  });
});

describe('pauseTargets', () => {
  it('yalnız aktif/kuyruktaki iki motoru hedefler', () => {
    const jobs: Pick<DownloadJob, 'id' | 'status'>[] = [
      { id: 't1', status: 'active' },
      { id: 't2', status: 'queued' },
      { id: 't3', status: 'completed' },
    ];
    const items: Pick<Item, 'id' | 'download_status'>[] = [
      { id: 'v1', download_status: 'paused' },
      { id: 'v2', download_status: 'active' },
      { id: 'v3', download_status: 'queued' },
      { id: 'v4', download_status: 'done' },
    ];

    const targets = pauseTargets(jobs, items);
    expect(targets.turbo.map((job) => job.id)).toEqual(['t1', 't2']);
    expect(targets.vault.map((item) => item.id)).toEqual(['v2', 'v3']);
  });
});

describe('isPausedError', () => {
  it('yalnız kuyruk iptali işaretini paused sayar', () => {
    expect(isPausedError('IPTAL:duraklatildi')).toBe(true);
    expect(isPausedError('yt-dlp exited with code 1')).toBe(false);
    expect(isPausedError(new Error('IPTAL:duraklatildi'))).toBe(false);
  });
});

describe('isCookieAuthError', () => {
  it('backend Türkçe mesajlarını tanır', () => {
    expect(
      isCookieAuthError(
        'Bu video yaş doğrulaması istiyor. YouTube oturumu olmadan yalnızca sınırlı kalite (ör. 720p) sunulur.',
      ),
    ).toBe(true);
    expect(
      isCookieAuthError(
        'Tarayıcının çerez veritabanı kullanımda olduğu için okunamadı. Eklentideki Çerezleri Aktar veya cookies.txt yükleme yolunu kullanabilirsin.',
      ),
    ).toBe(true);
  });

  it('ham yt-dlp yaş, bot ve çerez kilidi hatalarını tanır', () => {
    expect(isCookieAuthError('ERROR: Sign in to confirm your age')).toBe(true);
    expect(isCookieAuthError('Video is age-restricted')).toBe(true);
    expect(isCookieAuthError("Sign in to confirm you're not a bot")).toBe(true);
    expect(isCookieAuthError('Could not copy Chrome cookie database')).toBe(true);
    expect(isCookieAuthError('winerror 32')).toBe(true);
  });

  it('ilgisiz hataları tanımaz', () => {
    expect(isCookieAuthError('HTTP Error 404: Not Found')).toBe(false);
    expect(isCookieAuthError('yt-dlp exited with code 1')).toBe(false);
  });
});
