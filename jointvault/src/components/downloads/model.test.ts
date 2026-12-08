import { describe, expect, it, vi } from 'vitest';
import type { DownloadJob } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { retryFailedRows, vaultStatus, type Transfer } from './model';

/*
 * Arşiv medyası (yt-dlp) satır durumu — İndirme Yöneticisi'nin tek satır
 * diline çevrilir. `paused` sözlüğe P0-4 ile girdi; iki motor da aynı satır
 * dilini kullanır.
 */

const status = (s: Item['download_status']) => vaultStatus({ download_status: s });

describe('vaultStatus', () => {
  it('vault paused durumunu aynı satır diline çevirir', () => {
    expect(vaultStatus({ download_status: 'paused' })).toBe('paused');
  });

  it('diğer durumları eşler', () => {
    expect(status('active')).toBe('active');
    expect(status('queued')).toBe('queued');
    expect(status('error')).toBe('error');
    expect(status('done')).toBe('done');
    expect(status('none')).toBe('done');
  });
});

/*
 * "Hatalıları yeniden dene" tek düğme: turbo ve yt-dlp hatalarını motor
 * ayrımı yapmadan, sırayla yeniden dener; tek satırın hatası toplu denemeyi
 * durdurmaz.
 */

const job: DownloadJob = {
  id: 'job-1',
  url: 'https://example.com/a.zip',
  filename: 'a.zip',
  destination_path: 'C:/İndirilenler/a.zip',
  file_size: 2048,
  downloaded_size: 0,
  status: 'error',
  category: 'archive',
  threads: 8,
  speed_bps: 0,
  eta_secs: 0,
  error_message: 'ağ koptu',
  created_at: '2026-01-01T10:00:00.000Z',
  updated_at: '2026-01-01T10:00:00.000Z',
};

const item: Item = {
  id: 'i-1',
  url: 'https://example.com/video',
  title: 'Arşiv videosu',
  note: null,
  platform: 'youtube',
  thumbnail: null,
  favorite: false,
  collection_id: null,
  user_id: null,
  local_path: null,
  download_status: 'error',
  download_error: 'indirilemedi',
  converted_path: null,
  deleted_at: null,
  created_at: '2026-01-01T10:00:00.000Z',
  updated_at: '2026-01-01T10:00:00.000Z',
};

const base = {
  key: 'k',
  id: 'i-1',
  title: 'Video',
  source: 'https://example.com/video',
  sourceLabel: null,
  engine: 'yt-dlp',
  detail: 'Video',
  status: 'error' as const,
  progress: 0,
  size: 0,
  downloaded: 0,
  speed: 0,
  eta: 0,
  speedText: null,
  etaText: null,
  path: null,
  convertedPath: null,
  createdAt: '2026-01-01T10:00:00.000Z',
  platform: 'YouTube',
  category: 'video' as const,
  error: 'hata',
};

const turboFailed: Transfer = { ...base, kind: 'turbo', job, key: 't:job-1', engine: 'Turbo' };
const vaultFailed: Transfer = { ...base, kind: 'vault', item, key: 'v:i-1' };
const vaultDone: Transfer = {
  ...base,
  kind: 'vault',
  item: { ...item, download_status: 'done' },
  key: 'v:i-2',
  status: 'done',
};

describe('retryFailedRows', () => {
  it('turbo ve yt-dlp hatalarını sırayla yeniden dener, biteni atlar', async () => {
    const calls: string[] = [];
    const count = await retryFailedRows([turboFailed, vaultFailed, vaultDone], {
      resumeTurbo: (j) => {
        calls.push(`turbo:${j.id}`);
      },
      resumeVault: (i) => {
        calls.push(`vault:${i.id}`);
      },
    });
    expect(count).toBe(2);
    expect(calls).toEqual(['turbo:job-1', 'vault:i-1']);
  });

  it('tek satırın hatası diğerlerini durdurmaz', async () => {
    const calls: string[] = [];
    const count = await retryFailedRows([turboFailed, vaultFailed], {
      resumeTurbo: () => {
        throw new Error('patladı');
      },
      resumeVault: (i) => {
        calls.push(`vault:${i.id}`);
      },
    });
    expect(count).toBe(1);
    expect(calls).toEqual(['vault:i-1']);
  });

  it('hata yoksa hiçbir şey yapmaz', async () => {
    const resumeTurbo = vi.fn();
    const count = await retryFailedRows([vaultDone], { resumeTurbo, resumeVault: vi.fn() });
    expect(count).toBe(0);
    expect(resumeTurbo).not.toHaveBeenCalled();
  });
});
