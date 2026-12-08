import { describe, expect, it } from 'vitest';
import { categoryPathOf, pickDeepestCategory, planCategoryNormalization } from './category-depth';

/*
 * Tek kategori sözleşmesinin saf çekirdeği (PRODUCT.md): bir kayıt TEK
 * kategoriye bağlanır. Eski çoklu atamalar açılışta normalizasyonla en derin
 * kategoriye iner; eşit derinlikte kategori ADI sırası deterministik seçer
 * (onaylı karar — ad UNIQUE olduğundan sıra toplamdır).
 */

const depth = new Map([
  ['a', 1],
  ['b', 2],
  ['c', 2],
]);
const names = new Map([
  ['a', 'Genel'],
  ['b', 'Buluş'],
  ['c', 'Caz'],
]);
const depthOf = (id: string): number => depth.get(id) ?? 0;
const nameOf = (id: string): string => names.get(id) ?? id;

describe('pickDeepestCategory', () => {
  it('her kayıt için en derin kategoriyi seçer', () => {
    const result = pickDeepestCategory(
      [
        { itemId: 'i1', categoryId: 'a' },
        { itemId: 'i1', categoryId: 'b' },
        { itemId: 'i1', categoryId: 'c' },
      ],
      depthOf,
      nameOf,
    );
    expect(result).toEqual([{ itemId: 'i1', categoryId: 'b' }]);
  });

  it('eşit derinlikte kategori ADI sırası seçer (id sırası değil)', () => {
    // b id'de önde ama adı 'Zeynep'; c'nin adı 'Ada' — kazanır.
    const swapped = new Map([
      ['b', 'Zeynep'],
      ['c', 'Ada'],
    ]);
    const result = pickDeepestCategory(
      [
        { itemId: 'i1', categoryId: 'b' },
        { itemId: 'i1', categoryId: 'c' },
      ],
      depthOf,
      (id) => swapped.get(id) ?? id,
    );
    expect(result).toEqual([{ itemId: 'i1', categoryId: 'c' }]);
  });

  it('girdi boşsa boş döner', () => {
    expect(pickDeepestCategory([], depthOf, nameOf)).toEqual([]);
  });

  it('birden çok kaydın her biri tek atamaya iner', () => {
    const result = pickDeepestCategory(
      [
        { itemId: 'i2', categoryId: 'c' },
        { itemId: 'i1', categoryId: 'a' },
        { itemId: 'i2', categoryId: 'a' },
      ],
      depthOf,
      nameOf,
    );
    expect(result).toEqual([
      { itemId: 'i1', categoryId: 'a' },
      { itemId: 'i2', categoryId: 'c' },
    ]);
  });
});

describe('planCategoryNormalization', () => {
  it('yalnız ÇOKLU atamalı kayıtları değiştirir', () => {
    const plan = planCategoryNormalization(
      [
        { itemId: 'i1', categoryId: 'a' },
        { itemId: 'i1', categoryId: 'b' },
        { itemId: 'i2', categoryId: 'a' }, // tek atama: dokunulmaz
      ],
      depthOf,
      nameOf,
    );
    expect(plan.changed).toEqual([{ itemId: 'i1', categoryId: 'b' }]);
  });

  it('idempotent: normalize edilmiş girdide ikinci geçiş 0 değiştirir', () => {
    const first = planCategoryNormalization(
      [
        { itemId: 'i1', categoryId: 'a' },
        { itemId: 'i1', categoryId: 'b' },
      ],
      depthOf,
      nameOf,
    );
    const second = planCategoryNormalization(first.changed, depthOf, nameOf);
    expect(second.changed).toEqual([]);
  });

  it('boş girdide hiçbir şey değişmez', () => {
    expect(planCategoryNormalization([], depthOf, nameOf).changed).toEqual([]);
  });
});

describe('categoryPathOf', () => {
  const cats = [
    { id: 'yemek', name: 'Yemek', parent_id: null },
    { id: 'tatli', name: 'Tatlı', parent_id: 'yemek' },
    { id: 'sutlu', name: 'Sütlü Tatlı', parent_id: 'tatli' },
  ];

  it('tam yolu üstten alta birleştirir', () => {
    expect(categoryPathOf(cats, 'sutlu')).toBe('Yemek › Tatlı › Sütlü Tatlı');
  });

  it('kök yalnız kendi adıdır', () => {
    expect(categoryPathOf(cats, 'yemek')).toBe('Yemek');
  });

  it('bozuk veri (döngü) sonlanır, asılı kalmaz', () => {
    const cyclic = [
      { id: 'a', name: 'A', parent_id: 'b' },
      { id: 'b', name: 'B', parent_id: 'a' },
    ];
    expect(categoryPathOf(cyclic, 'a')).toBe('B › A');
  });

  it('bilinmeyen id boş dize döner', () => {
    expect(categoryPathOf(cats, 'yok')).toBe('');
  });
});
