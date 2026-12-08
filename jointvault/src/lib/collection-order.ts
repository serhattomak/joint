/*
 * Koleksiyon elle sırası: yukarı/aşağı tek adım.
 *
 * Saf katman: `position` değerleri ilk taşımada 0..n-1 olarak normalize
 * edilir — yeni koleksiyonların varsayılan 0'ı yüzünden eşitlik birikirse
 * sıra yine belirgin kalır. Sürükle-bırak yok; mevcut "taşı" deseni yeterli.
 */

export type CollectionDirection = 'up' | 'down';

export function moveCollectionPositions<T extends { id: string }>(
  ordered: readonly T[],
  id: string,
  direction: CollectionDirection,
): { id: string; position: number }[] | null {
  const index = ordered.findIndex((c) => c.id === id);
  if (index < 0) return null;
  const target = index + (direction === 'up' ? -1 : 1);
  if (target < 0 || target >= ordered.length) return null;

  const ids = ordered.map((c) => c.id);
  [ids[index], ids[target]] = [ids[target], ids[index]];
  return ids.map((collectionId, position) => ({ id: collectionId, position }));
}
