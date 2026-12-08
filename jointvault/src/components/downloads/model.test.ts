import { describe, expect, it } from 'vitest';
import type { Item } from '@/lib/db/types';
import { vaultStatus } from './model';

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
