import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Item } from '@/lib/db/types';
import { TrashEmptyState, TrashRows } from './TrashView';

/*
 * Repo deseni (bkz. TransferRow.test.tsx): @testing-library yok; saf bileşenler
 * statik render ile çivilenir. TrashView'in veri yükleme kısmı Tauri'ye
 * bağlıdır; satır listesi ve boş durum saf alt bileşenlerdir (R3).
 */

const noop = (): void => undefined;

const trashed: Item = {
  id: 'i-1',
  url: 'https://example.com/video',
  title: 'Eski kayıt',
  note: null,
  platform: 'youtube',
  thumbnail: null,
  favorite: false,
  collection_id: null,
  user_id: null,
  local_path: null,
  download_status: 'none',
  download_error: null,
  converted_path: null,
  deleted_at: '2026-12-01T10:00:00.000Z',
  created_at: '2026-11-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

describe('TrashView — saf parçalar', () => {
  it('boş çöpte öğretici durum gösterir', () => {
    const html = renderToStaticMarkup(<TrashEmptyState />);
    expect(html).toContain('Çöp boş');
    expect(html).toContain('Silinen kayıtlar burada');
  });

  it('satır başlığı, platform, silinme tarihi ve iki eylemi taşır', () => {
    const html = renderToStaticMarkup(<TrashRows rows={[trashed]} onRestore={noop} onPurge={noop} />);
    expect(html).toContain('Eski kayıt');
    expect(html).toContain('YouTube');
    expect(html).toContain('Geri al');
    expect(html).toContain('Kalıcı sil');
    // Silinme tarihi ölçüm yüzüdür: data-num taşır.
    expect(html).toContain('data-num');
  });
});
