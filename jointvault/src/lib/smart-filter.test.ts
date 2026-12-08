import { describe, expect, it } from 'vitest';
import {
  SMART_FILTER_VERSION,
  describeSmartFilter,
  parseSmartFilter,
  serializeSmartFilter,
} from './smart-filter';

/*
 * Akıllı koleksiyonun kaydı sürümlü bir JSON'dur. Bozuk kayıt uygulamayı
 * düşürmemeli; bu testler kaydetme/çözme sınırını çivler.
 */

describe('serializeSmartFilter', () => {
  it('yürürlükteki filtreyi sürümle yazar, "all" ve aramayı düşürür', () => {
    const raw = serializeSmartFilter({
      query: 'pizza',
      platform: 'youtube',
      collectionId: 'all',
      categoryId: 'c1',
      tagId: 'all',
      favorite: true,
      hasLocal: true,
      sort: 'title',
    });

    expect(JSON.parse(raw)).toEqual({
      version: SMART_FILTER_VERSION,
      filters: {
        platform: 'youtube',
        categoryId: 'c1',
        favorite: true,
        hasLocal: true,
        sort: 'title',
      },
    });
  });

  it('sıralama yoksa "new" yazar; bilinmeyen alanları taşımaz', () => {
    const raw = serializeSmartFilter({
      platform: 'all',
      favorite: false,
      hasLocal: false,
      sort: undefined,
    });
    expect(JSON.parse(raw)).toEqual({
      version: SMART_FILTER_VERSION,
      filters: { sort: 'new' },
    });
  });
});

describe('parseSmartFilter', () => {
  it('geçerli kaydı ItemFilters olarak döndürür', () => {
    const raw = serializeSmartFilter({
      platform: 'x',
      collectionId: 'k1',
      favorite: true,
      sort: 'old',
    });
    expect(parseSmartFilter(raw)).toEqual({
      platform: 'x',
      collectionId: 'k1',
      favorite: true,
      sort: 'old',
    });
  });

  it('bozuk JSON ve yanlış sürüm null döndürür', () => {
    expect(parseSmartFilter('{bozuk')).toBeNull();
    expect(parseSmartFilter(JSON.stringify({ version: 99, filters: { platform: 'x' } }))).toBeNull();
    expect(parseSmartFilter(JSON.stringify({ version: 1, filters: [] }))).toBeNull();
    expect(parseSmartFilter(null)).toBeNull();
  });

  it('yanlış tipteki alanları yok sayar, geçerli alanları korur', () => {
    const raw = JSON.stringify({
      version: 1,
      filters: {
        platform: 42,
        collectionId: 'k1',
        favorite: 'evet',
        hasLocal: true,
        sort: 'bilinmeyen',
        yabanci: 'yok say',
      },
    });
    expect(parseSmartFilter(raw)).toEqual({
      collectionId: 'k1',
      hasLocal: true,
      sort: 'new',
    });
  });
});

describe('describeSmartFilter', () => {
  const lookups = {
    collections: [{ id: 'k1', name: 'İlham' }],
    categories: [{ id: 'c1', name: 'Yemek' }],
    tags: [{ id: 't1', name: 'pizza' }],
    platformLabel: (slug: string) => (slug === 'youtube' ? 'YouTube' : slug),
  };

  it('filtreleri tek satırda okunur biçimde özetler', () => {
    expect(
      describeSmartFilter(
        {
          platform: 'youtube',
          collectionId: 'k1',
          categoryId: 'c1',
          tagId: 't1',
          favorite: true,
          hasLocal: true,
          sort: 'title',
        },
        lookups,
      ),
    ).toBe('YouTube · İlham · Yemek · #pizza · Favoriler · Yerel · Sıralama: Başlık A → Z');
  });

  it('boş filtre "Tüm kayıtlar" der', () => {
    expect(describeSmartFilter({ sort: 'new' }, lookups)).toBe('Tüm kayıtlar');
  });
});
