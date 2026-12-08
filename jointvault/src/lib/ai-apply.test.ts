// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getCategoriesForItem,
  getOrCreateCategory,
  setCategoriesForItem,
  setCategoryForItem,
} from '@/lib/db/client';
import { applyCategorization } from './ai';

/*
 * P0-1'den devreden minör: AI kategori yazma yolu ÇOKLU atama üretiyordu.
 * PRODUCT.md tek kategori sözleşmesi: yeni öneri, mevcut atamanın yerine
 * geçer — ikinci bir kategori eklemez.
 */

vi.mock('@/lib/db/client', () => ({
  getCategoriesForItem: vi.fn(),
  getOrCreateCategory: vi.fn(),
  getOrCreateTag: vi.fn(),
  getTagsForItem: vi.fn(async () => []),
  setCategoriesForItem: vi.fn(),
  setCategoryForItem: vi.fn(),
  setTagsForItem: vi.fn(),
}));

const oldCat = { id: 'old', name: 'Eski', parent_id: null, user_id: null, created_at: '', updated_at: '' };
const newCat = { id: 'new', name: 'Yeni', parent_id: null, user_id: null, created_at: '', updated_at: '' };

describe('applyCategorization — tek kategori sözleşmesi', () => {
  beforeEach(() => {
    vi.mocked(getCategoriesForItem).mockResolvedValue([oldCat]);
    vi.mocked(getOrCreateCategory).mockResolvedValue(newCat);
  });

  it('mevcut atamanın yerine tek kategori yazar', async () => {
    await applyCategorization('i1', ['Yeni'], []);

    expect(setCategoryForItem).toHaveBeenCalledWith('i1', 'new');
    expect(setCategoriesForItem).not.toHaveBeenCalled();
  });
});
