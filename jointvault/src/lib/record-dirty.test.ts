import { describe, expect, it } from 'vitest';
import { recordDirty } from './record-dirty';

/*
 * Kaydet düğmesinin kapısı (I-1 düzeltmesi): ItemRecord'ta yalnız KATEGORİ
 * değiştirilince düğme kapalı kalıyordu — kirli hesabı yeni alanı görmüyordu.
 * Kapı saf tutulur ki test çivileyebilsin.
 */

const initial = {
  title: 'Pizza tarifi',
  note: 'not',
  collectionId: 'c1',
  favorite: true,
  category: 'k1',
};

const same = { ...initial };

describe('recordDirty', () => {
  it('hiçbir şey değişmemişse kirli değildir', () => {
    expect(recordDirty(same, initial)).toBe(false);
  });

  it('YALNIZ kategori değişince kirli olur (kapı bunu eskiden göremiyordu)', () => {
    expect(recordDirty({ ...same, category: 'k2' }, initial)).toBe(true);
  });

  it('kategoriyi boşalmak (kaldırmak) da değişikliktir', () => {
    expect(recordDirty({ ...same, category: '' }, initial)).toBe(true);
  });

  it('yalnız favori değişince kirli olur', () => {
    expect(recordDirty({ ...same, favorite: false }, initial)).toBe(true);
  });

  it('yalnız başlık değişince kirli olur; boşluk kırpılır', () => {
    expect(recordDirty({ ...same, title: '  Pizza tarifi  ' }, initial)).toBe(false);
    expect(recordDirty({ ...same, title: 'Başka' }, initial)).toBe(true);
  });

  it("boş koleksiyon dizesi ile null eşittir (UI null'ı '' tutar)", () => {
    expect(recordDirty({ ...same, collectionId: '' }, { ...initial, collectionId: '' })).toBe(false);
    expect(
      recordDirty({ ...same, collectionId: 'c2' }, { ...initial, collectionId: '' }),
    ).toBe(true);
  });

  it('yalnız not değişince kirli olur', () => {
    expect(recordDirty({ ...same, note: 'yeni not' }, initial)).toBe(true);
  });
});
