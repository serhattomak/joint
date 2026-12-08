import type { ItemFilters, ItemSort } from './db/items-sql';

/*
 * Akıllı koleksiyon filtresinin kayıt biçimi.
 *
 * `filter_json` SÜRÜMLÜDÜR: ileride filtre alanları değişirse eski kayıt
 * yanlış yorumlanmasın. Çözme taraflıdır — bozuk bir kayıt uygulamayı
 * düşürmez, yalnız o akıllı koleksiyon uygulanamaz.
 *
 * Arama (`query`) bilinçli olarak kaydedilmez: arama geçici bir eylemdir,
 * yürürlükteki filtrenin parçası değildir.
 */

export const SMART_FILTER_VERSION = 1;

const SORTS: readonly ItemSort[] = ['new', 'old', 'title', 'title-desc'];

const SORT_LABELS: Record<ItemSort, string> = {
  new: 'Yeni → eski',
  old: 'Eski → yeni',
  title: 'Başlık A → Z',
  'title-desc': 'Başlık Z → A',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null;

const positiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;

export function serializeSmartFilter(filters: ItemFilters): string {
  const saved: ItemFilters = {};
  const platform = nonEmptyString(filters.platform);
  if (platform && platform !== 'all') saved.platform = platform;
  const collectionId = nonEmptyString(filters.collectionId);
  if (collectionId && collectionId !== 'all') saved.collectionId = collectionId;
  const categoryId = nonEmptyString(filters.categoryId);
  if (categoryId && categoryId !== 'all') saved.categoryId = categoryId;
  const tagId = nonEmptyString(filters.tagId);
  if (tagId && tagId !== 'all') saved.tagId = tagId;
  if (filters.favorite === true) saved.favorite = true;
  if (filters.hasLocal === true) saved.hasLocal = true;
  if (filters.downloadedOnly === true) saved.downloadedOnly = true;
  const sinceDays = positiveInt(filters.sinceDays);
  if (sinceDays) saved.sinceDays = sinceDays;
  saved.sort = filters.sort && SORTS.includes(filters.sort) ? filters.sort : 'new';
  return JSON.stringify({ version: SMART_FILTER_VERSION, filters: saved });
}

export function parseSmartFilter(raw: string | null | undefined): ItemFilters | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.version !== SMART_FILTER_VERSION || !isRecord(data.filters)) {
    return null;
  }

  const f = data.filters;
  const parsed: ItemFilters = {};
  const platform = nonEmptyString(f.platform);
  if (platform) parsed.platform = platform;
  const collectionId = nonEmptyString(f.collectionId);
  if (collectionId) parsed.collectionId = collectionId;
  const categoryId = nonEmptyString(f.categoryId);
  if (categoryId) parsed.categoryId = categoryId;
  const tagId = nonEmptyString(f.tagId);
  if (tagId) parsed.tagId = tagId;
  if (typeof f.favorite === 'boolean') parsed.favorite = f.favorite;
  if (typeof f.hasLocal === 'boolean') parsed.hasLocal = f.hasLocal;
  if (typeof f.downloadedOnly === 'boolean') parsed.downloadedOnly = f.downloadedOnly;
  const sinceDays = positiveInt(f.sinceDays);
  if (sinceDays) parsed.sinceDays = sinceDays;
  parsed.sort =
    typeof f.sort === 'string' && SORTS.includes(f.sort as ItemSort)
      ? (f.sort as ItemSort)
      : 'new';
  return parsed;
}

export interface SmartLookups {
  collections: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  /** Platform etiketi çağırandan gelir; modül UI token'larına bağlanmaz. */
  platformLabel?: (slug: string) => string;
}

/** Yönetim listesinde tek satırlık okunur özet; adlar canlı listelerden gelir. */
export function describeSmartFilter(filters: ItemFilters, lookups: SmartLookups): string {
  const parts: string[] = [];
  if (filters.platform && filters.platform !== 'all') {
    parts.push(lookups.platformLabel?.(filters.platform) ?? filters.platform);
  }
  if (filters.collectionId && filters.collectionId !== 'all') {
    const name = lookups.collections.find((c) => c.id === filters.collectionId)?.name;
    if (name) parts.push(name);
  }
  if (filters.categoryId && filters.categoryId !== 'all') {
    const name = lookups.categories.find((c) => c.id === filters.categoryId)?.name;
    if (name) parts.push(name);
  }
  if (filters.tagId && filters.tagId !== 'all') {
    const name = lookups.tags.find((t) => t.id === filters.tagId)?.name;
    if (name) parts.push(`#${name}`);
  }
  if (filters.favorite === true) parts.push('Favoriler');
  if (filters.hasLocal === true) parts.push('Yerel');
  if (filters.downloadedOnly) parts.push('İndirilen');
  if (filters.sinceDays) parts.push(`Son ${filters.sinceDays} gün`);
  if (filters.sort && filters.sort !== 'new') parts.push(`Sıralama: ${SORT_LABELS[filters.sort]}`);
  return parts.length > 0 ? parts.join(' · ') : 'Tüm kayıtlar';
}
