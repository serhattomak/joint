// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listCollectionsWithCounts,
  listSmartCollections,
  moveCollection,
  removeSmartCollection,
  updateSmartCollectionName,
} from '@/lib/db/client';
import { CollectionsView } from './CollectionsView';

/*
 * Koleksiyon yönetimi: kapak/açıklama görünür, sıra düğmesi taşır, akıllı
 * kayıt uygulanır, bozuk filtre çökmez ve uygulanamaz.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@/lib/db/backup', () => ({ createBackup: vi.fn(async () => null) }));
vi.mock('@/lib/ai', () => ({
  applyRestructPlan: vi.fn(async () => undefined),
  restructurePlan: vi.fn(async () => null),
  suggestTaxonomyMerges: vi.fn(async () => []),
}));

const collection = (id: string, name: string, position: number) => ({
  id,
  name,
  description: id === 'k1' ? 'Kapak notu' : null,
  cover_item_id: null,
  cover_url: id === 'k1' ? 'https://example.com/cover.jpg' : null,
  position,
  user_id: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  count: 1,
  previewThumbnails: [],
  coverThumbnail: null,
});

vi.mock('@/lib/db/client', () => ({
  createCategory: vi.fn(async () => undefined),
  createCollection: vi.fn(async () => undefined),
  createTag: vi.fn(async () => undefined),
  getDb: vi.fn(async () => ({ select: vi.fn(async () => []) })),
  getItemIdsForCategory: vi.fn(async () => []),
  getItemIdsForTag: vi.fn(async () => []),
  listCategoriesWithCounts: vi.fn(async () => []),
  listCollectionsWithCounts: vi.fn(async () => [
    collection('k1', 'İlham', 0),
    collection('k2', 'Projeler', 1),
  ]),
  listTagsWithCounts: vi.fn(async () => []),
  listItemsPage: vi.fn(async () => ({ rows: [], total: 0 })),
  listSmartCollections: vi.fn(async () => [
    {
      id: 's1',
      name: 'Favori YouTube',
      filter_json: '{"version":1,"filters":{"platform":"youtube","favorite":true}}',
      created_at: '2026-02-01T00:00:00.000Z',
      updated_at: '2026-02-01T00:00:00.000Z',
      filter: { platform: 'youtube', favorite: true, sort: 'new' },
    },
    {
      id: 's2',
      name: 'Bozuk kayıt',
      filter_json: '{bozuk',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      filter: null,
    },
  ]),
  mergeCategories: vi.fn(async () => undefined),
  mergeTags: vi.fn(async () => undefined),
  moveCategory: vi.fn(async () => undefined),
  moveCollection: vi.fn(async () => undefined),
  purgeTaxonomy: vi.fn(async () => ({ removed: 0, affectedItemIds: [] })),
  removeCategory: vi.fn(async () => undefined),
  removeCollection: vi.fn(async () => undefined),
  removeSmartCollection: vi.fn(async () => undefined),
  removeTag: vi.fn(async () => undefined),
  updateCategory: vi.fn(async () => undefined),
  updateCollection: vi.fn(async () => undefined),
  updateCollectionDetails: vi.fn(async () => undefined),
  updateSmartCollectionName: vi.fn(async () => undefined),
  updateTag: vi.fn(async () => undefined),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(moveCollection).mockClear();
  vi.mocked(listSmartCollections).mockClear();
  vi.mocked(listCollectionsWithCounts).mockClear();
  vi.mocked(updateSmartCollectionName).mockClear();
  vi.mocked(removeSmartCollection).mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const mount = async (onSelectSmart = vi.fn()): Promise<void> => {
  await act(async () => {
    root.render(
      <CollectionsView onSelectSmart={onSelectSmart} />,
    );
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
};

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  );

describe('CollectionsView — kapak, sıra ve akıllı koleksiyon', () => {
  it('üst çubuk 768px üstünde satıra geçer, sekmeler sarar ve arama daralır', async () => {
    await mount();

    const toolbar = document.body.querySelector<HTMLElement>('[data-testid="collections-toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.className).toContain('md:flex-row');
    expect(toolbar?.className).toContain('md:flex-wrap');
    expect(toolbar?.className).not.toContain('sm:flex-row');

    const tabs = document.body.querySelector<HTMLElement>('[data-testid="collections-tabs"]');
    expect(tabs?.className).toContain('flex-wrap');

    const search = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="Koleksiyon ara…"]',
    );
    expect(search?.parentElement?.className).toContain('md:w-64');
  });

  it('koleksiyon kartı kapak URL’sini ve açıklamayı gösterir', async () => {
    await mount();
    const image = document.body.querySelector<HTMLImageElement>('img[src="https://example.com/cover.jpg"]');
    expect(image).not.toBeNull();
    expect(document.body.textContent).toContain('Kapak notu');
  });

  it('sıra düğmesi moveCollection çağırır', async () => {
    await mount();
    const down = document.body.querySelector<HTMLButtonElement>('[title="Aşağı taşı"]');
    expect(down).not.toBeNull();
    await act(async () => {
      down?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    expect(moveCollection).toHaveBeenCalledWith('k1', 'down');
  });

  it('akıllı sekmesi bozuk kaydı uygulanamaz gösterir, geçerli kaydı uygular', async () => {
    const onSelectSmart = vi.fn();
    await mount(onSelectSmart);

    const tab = buttonByText('Akıllı');
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(document.body.textContent).toContain('Bozuk kayıt');
    expect(document.body.textContent).toContain('Filtre okunamadı');

    const rows = Array.from(document.body.querySelectorAll('[data-smart-row]'));
    const badRow = rows.find((row) => row.textContent?.includes('Bozuk kayıt'));
    const badApply = Array.from(badRow?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Uygula'),
    );
    expect((badApply as HTMLButtonElement | undefined)?.disabled).toBe(true);

    const goodRow = rows.find((row) => row.textContent?.includes('Favori YouTube'));
    const goodApply = Array.from(goodRow?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Uygula'),
    );
    await act(async () => {
      goodApply?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSelectSmart).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1', name: 'Favori YouTube' }),
    );
  });

  it('akıllı kayıt yeniden adlandırılır ve silinir', async () => {
    await mount();
    const tab = buttonByText('Akıllı');
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const rows = Array.from(document.body.querySelectorAll('[data-smart-row]'));
    const goodRow = rows.find((row) => row.textContent?.includes('Favori YouTube'));
    const rename = goodRow?.querySelector<HTMLButtonElement>('[title="Yeniden Adlandır"]');
    await act(async () => {
      rename?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const editInput = goodRow?.querySelector<HTMLInputElement>('input');
    expect(editInput).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.bind(editInput);
    await act(async () => {
      setter?.('Yeni ad');
      editInput?.dispatchEvent(new Event('input', { bubbles: true }));
      editInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(vi.mocked(updateSmartCollectionName).mock.calls).toEqual([['s1', 'Yeni ad']]);

    const badRow = Array.from(document.body.querySelectorAll('[data-smart-row]')).find((row) =>
      row.textContent?.includes('Bozuk kayıt'),
    );
    const remove = badRow?.querySelector<HTMLButtonElement>('[title="Sil"]');
    await act(async () => {
      remove?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const confirm = buttonByText('Sil');
    await act(async () => {
      confirm?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });
    expect(vi.mocked(removeSmartCollection).mock.calls).toEqual([['s2']]);
  });
});
