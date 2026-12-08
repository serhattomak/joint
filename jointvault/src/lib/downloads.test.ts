import { describe, expect, it } from 'vitest';
import type { DownloadJob } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { CATEGORY_FOLDER, destinationPath, isPausedError, pauseTargets, sortTransfers } from './downloads';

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
