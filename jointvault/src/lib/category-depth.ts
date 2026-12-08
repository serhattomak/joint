/**
 * Tek kategori sözleşmesinin saf çekirdeği (DB/IPC yok, Node'da test edilir).
 *
 * PRODUCT.md: bir kayıt TEK kategoriye bağlanır. Veri modeli geçmişte çoktan-
 * çoğa yazıldığı için eski arşivlerde çoklu atama olabilir; bunlar açılışta
 * (`initDb` → `normalizeItemCategories`) en derin kategoriye İNDİRGENİR.
 *
 * Determinizm kuralı (onaylı karar): eşit derinlikte kategori ADI sırası
 * seçer — adlar UNIQUE olduğundan sıra toplamdır; aynı girdi her zaman aynı
 * sonucu verir. Atılan fazla atamalar sessiz kaybolmaz: çağıran raporlar.
 */

export interface CategoryAssignment {
  itemId: string;
  categoryId: string;
}

export interface CategoryLike {
  id: string;
  name: string;
  parent_id: string | null;
}

/**
 * Her kaydın atamaları içinden tekini seçer: derinliği en büyük kategori;
 * eşit derinlikte adı sözlükte önce gelen. Girdi boşsa boş döner. Çıktı
 * `itemId`'ye göre sıralıdır (determinizm girdi sırasından bağımsız).
 */
export function pickDeepestCategory(
  assignments: CategoryAssignment[],
  depthOf: (id: string) => number,
  nameOf: (id: string) => string,
): CategoryAssignment[] {
  const byItem = new Map<string, CategoryAssignment[]>();
  for (const a of assignments) {
    const list = byItem.get(a.itemId);
    if (list) list.push(a);
    else byItem.set(a.itemId, [a]);
  }

  const out: CategoryAssignment[] = [];
  for (const [itemId, group] of byItem) {
    let best = group[0];
    for (const candidate of group.slice(1)) {
      const d = depthOf(candidate.categoryId);
      const dBest = depthOf(best.categoryId);
      if (d > dBest || (d === dBest && nameOf(candidate.categoryId) < nameOf(best.categoryId))) {
        best = candidate;
      }
    }
    out.push({ itemId, categoryId: best.categoryId });
  }
  return out.sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
}

/**
 * Normalizasyon planı: yalnız ÇOKLU atamalı kayıtlar değişir; tek atamalı
 * kayıtlara dokunulmaz (veri kaybı yok, yazma turu da yok).
 *
 * `changed`, her değişen kaydın HEDEF atamasını taşır — `pickDeepestCategory`
 * çıktısının çoklu gruplara süzülmüş hâlidir. İdempotenttir: normalize edilmiş
 * girdiye ikinci geçiş `changed: []` döner.
 */
export function planCategoryNormalization(
  assignments: CategoryAssignment[],
  depthOf: (id: string) => number,
  nameOf: (id: string) => string,
): { changed: CategoryAssignment[] } {
  const counts = new Map<string, number>();
  for (const a of assignments) counts.set(a.itemId, (counts.get(a.itemId) ?? 0) + 1);
  const multi = new Set([...counts.entries()].filter(([, n]) => n > 1).map(([id]) => id));
  const picked = pickDeepestCategory(assignments, depthOf, nameOf);
  return { changed: picked.filter((p) => multi.has(p.itemId)) };
}

/**
 * Kategorinin kökten tam yolu: `Yemek › Tatlı › Sütlü Tatlı` (DESIGN · künye
 * tam yol yazar). Döngü kurmuş bozuk veride `seen` ile sonlanır; bilinmeyen
 * id boş dize döner.
 */
export function categoryPathOf(categories: CategoryLike[], id: string): string {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const names: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && byId.has(cur) && !seen.has(cur)) {
    seen.add(cur);
    names.push(byId.get(cur)!.name);
    cur = byId.get(cur)!.parent_id;
  }
  return names.reverse().join(' › ');
}
