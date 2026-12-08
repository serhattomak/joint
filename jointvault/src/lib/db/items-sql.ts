/*
 * Arşiv kayıt sorgularının saf SQL katmanı.
 *
 * client.ts Tauri SQL eklentisine bağlı olduğundan Node'da import edilemez;
 * testler (trash-sql.test.ts, item-ids-sql.test.ts) sorgu metinlerini BİREBİR
 * çalıştırabilmek için bu modülü doğrudan içe aktarır. Kopya zamanla sapar ve
 * testi yalancı yapar: SQL'in tek kaynağı burası, client.ts yalnız bağlar.
 *
 * Değişmezi: normal kullanıcı yolu silinmişi GÖRMEZ. `deleted_at IS NULL`
 * koşulu bu modülde üretilen her okuma sorgusunda vardır; yalnız `*TRASH*`
 * sorguları tersine bakar.
 */
import { escapeLike, normalizeSearchText } from '../search-text';

/** Arşiv listesinin sıralaması; beyaz listesi client.ts'te (ITEM_SORTS). */
export type ItemSort = 'new' | 'old' | 'title' | 'title-desc';

/** Arşiv listesinin süzme girdisi (client.ts yeniden dışa aktarır). */
export interface ItemFilters {
  query?: string;
  platform?: string; // 'all' or slug
  collectionId?: string; // 'all' or id
  categoryId?: string; // 'all' or id
  tagId?: string; // 'all' or id
  /** Üç durumlu favori filtresi: true = yalnız favoriler, false = yalnız favori olmayanlar. */
  favorite?: boolean;
  /** Üç durumlu yerel filtre: true = yalnız yerel, false = yalnız yerel olmayan. */
  hasLocal?: boolean;
  downloadedOnly?: boolean;
  /** Son N gündür eklenen kayıtlar (created_at >= şimdi - N gün). */
  sinceDays?: number;
  sort?: ItemSort;
}

/** `IN ($start..$start+n-1)` yer tutucu dizisi (plugin-sql $NN biçimi). */
export const inPlaceholders = (n: number, start: number): string =>
  Array.from({ length: n }, (_, i) => `$${start + i}`).join(', ');

/**
 * Toplu IN yollarının parça planlayıcısı: "tüm filtrelenmiş sonucu seç"
 * 1000+ kimlik getirir ve SQLite'un bağlı değişken sınırına (repo sözleşmesi
 * 999, bkz. importVault) tek parça takılır. Her parça ≤400 kimlik; +zaman/
 * +kategori parametresiyle birlikte sınırın yarısında kalınır. Sıra ve
 * bütünlük korunur (chunks.flat() === girdi).
 */
export function planIdChunks<T>(ids: T[], size = 400): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  return chunks;
}

/** Arama: Türkçe katlama yazma anında yapıldığı için sorgu da aynı fonksiyondan geçer. */
export const SEARCH_ITEMS_SQL =
  "SELECT * FROM items WHERE deleted_at IS NULL AND search_text LIKE $1 ESCAPE '\\' ORDER BY created_at DESC LIMIT $2";

export interface ItemConditions {
  conds: string[];
  params: unknown[];
}

/**
 * `listItemIds`'in sorgusu: `listItemsPage` ile AYNI süzme üretimi, ama
 * yalnız kimlik ve LIMITsiz. 1000+ kayıt bütçesi: kimlik listesi belleğe
 * serbest, satır nesneleri asla çekilmez. Taksonomi katılımı sayfa
 * sorgusuyla aynı kuralda (yalnız gerçekten gerekiyorsa).
 */
export function listItemIdsSql(
  f: ItemFilters,
  categoryIds: string[] | null,
): { sql: string; params: unknown[] } {
  const { conds, params } = buildItemConditions(f, categoryIds);
  const joins =
    Boolean(f.categoryId && f.categoryId !== 'all') || Boolean(f.tagId && f.tagId !== 'all');
  const from = joins
    ? 'FROM items i LEFT JOIN item_categories ic ON ic.item_id = i.id LEFT JOIN item_tags it ON it.item_id = i.id'
    : 'FROM items i';
  return {
    sql: `SELECT ${joins ? 'DISTINCT' : ''} i.id ${from} WHERE ${conds.join(' AND ')}`,
    params,
  };
}

/**
 * Defter sayfasının süzmesi: kategori (kendisi + tüm torunları, çözülmüş
 * kimliklerle) ve Türkçe katlamalı arama. `$N` indeksleri kategori
 * kimliklerinden sonra devam eder; LIMIT/OFFSET çağıranda `params.length`ten
 * türetilir (notebook-sql.test.ts bunu gerçek SQLite ile çivler).
 *
 * Kategori süzmesi `EXISTS` ile kurulur, JOIN ile değil: bir kayıt iki
 * kategoriye bağlı kaldığında (birleştirme sonrası oturum içi durum) JOIN
 * satırı çoğaltır, sayımı şişirir ve dışa aktarmaya kopya yazdırır.
 */
export function buildNotebookFilter(
  categoryId: string | null,
  categoryIds: string[] | null,
  query = '',
): { conds: string[]; params: unknown[] } {
  const conds: string[] = ['i.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (categoryId === null) {
    conds.push('NOT EXISTS (SELECT 1 FROM item_categories c WHERE c.item_id = i.id)');
  } else {
    const ids = categoryIds && categoryIds.length > 0 ? categoryIds : [categoryId];
    conds.push(
      `EXISTS (SELECT 1 FROM item_categories ic WHERE ic.item_id = i.id AND ic.category_id IN (${inPlaceholders(ids.length, 1)}))`,
    );
    params.push(...ids);
  }
  const term = query.trim() ? normalizeSearchText(query) : '';
  if (term) {
    conds.push(`i.search_text LIKE $${params.length + 1} ESCAPE '\\'`);
    params.push(`%${escapeLike(term)}%`);
  }
  return { conds, params };
}

/**
 * `listItemsPage` / `listItemIds`'in ortak süzme üretimi.
 *
 * `conds` her zaman `i.deleted_at IS NULL` ile başlar. Kategori kimlikleri
 * (`categoryIds`) `resolveCategoryFilterIds` ile çözülmüş halde verilir; null
 * ise kategori süzmesi yoktur. Taksonomi katılımı (ic/it) gerektiren koşullar
 * çağıran tarafın FROM'unda sağlanır.
 */
export function buildItemConditions(
  f: ItemFilters,
  categoryIds: string[] | null,
): ItemConditions {
  const conds: string[] = ['i.deleted_at IS NULL'];
  const params: unknown[] = [];
  const q = f.query ? normalizeSearchText(f.query) : '';
  if (q) {
    conds.push("i.search_text LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(q)}%`);
  }
  if (f.platform && f.platform !== 'all') {
    conds.push('i.platform = ?');
    params.push(f.platform);
  }
  if (f.collectionId && f.collectionId !== 'all') {
    conds.push('i.collection_id = ?');
    params.push(f.collectionId);
  }
  if (f.categoryId && f.categoryId !== 'all' && categoryIds && categoryIds.length > 0) {
    // Üst seçildiğinde altları da kapsanır: kayıtlar yalnızca child'a
    // yazıldığı için "Yemek" filtresi Pizza+Çorba'yı da toplamalı.
    conds.push(`ic.category_id IN (${categoryIds.map(() => '?').join(',')})`);
    params.push(...categoryIds);
  }
  if (f.tagId && f.tagId !== 'all') {
    conds.push('it.tag_id = ?');
    params.push(f.tagId);
  }
  if (f.favorite === true) conds.push('i.favorite = 1');
  if (f.favorite === false) conds.push('i.favorite = 0');
  if (f.hasLocal === true) conds.push('i.local_path IS NOT NULL');
  if (f.hasLocal === false) conds.push('i.local_path IS NULL');
  if (f.downloadedOnly) conds.push("i.download_status = 'done'");
  if (typeof f.sinceDays === 'number' && f.sinceDays > 0) {
    conds.push('i.created_at >= ?');
    params.push(new Date(Date.now() - f.sinceDays * 86_400_000).toISOString());
  }
  return { conds, params };
}

// --- istatistik (tüm alt sorgular silinmişi düşürür) ---

export const VAULT_STATS_TOTALS_SQL = `SELECT
     COUNT(*) AS total,
     COALESCE(SUM(favorite = 1), 0) AS favorites,
     COALESCE(SUM(download_status = 'done'), 0) AS downloaded,
     COALESCE(SUM(download_status IN ('active','queued')), 0) AS in_flight,
     COALESCE(SUM(download_status = 'paused'), 0) AS paused,
     COALESCE(SUM(download_status = 'error'), 0) AS failed,
     (SELECT COUNT(*) FROM tags) AS tag_count
   FROM items WHERE deleted_at IS NULL`;

/*
 * Son N haftanın gün kovaları. Kesim ISO zaman damgası olarak bağlanır;
 * karşılaştırma metinsel ama ISO/UTC yazıldığı için kronolojiktir.
 */
export const VAULT_STATS_ADDED_DAYS_SQL = `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value
   FROM items WHERE deleted_at IS NULL AND created_at >= $1 GROUP BY day`;

export const VAULT_STATS_DOWNLOADED_DAYS_SQL = `SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS value
   FROM items WHERE deleted_at IS NULL AND download_status = 'done' AND updated_at >= $1 GROUP BY day`;

export const VAULT_STATS_PLATFORMS_SQL =
  'SELECT platform AS name, COUNT(*) AS value FROM items WHERE deleted_at IS NULL GROUP BY platform ORDER BY value DESC';

export const VAULT_STATS_COLLECTIONS_SQL = `SELECT c.name AS name, COUNT(i.id) AS value
   FROM collections c JOIN items i ON i.collection_id = c.id AND i.deleted_at IS NULL
   GROUP BY c.id ORDER BY value DESC LIMIT 8`;

export const VAULT_STATS_CATEGORIES_SQL = `SELECT c.name AS name, COUNT(ic.item_id) AS value
   FROM categories c
   JOIN item_categories ic ON ic.category_id = c.id
   JOIN items i ON i.id = ic.item_id AND i.deleted_at IS NULL
   GROUP BY c.id ORDER BY value DESC LIMIT 8`;

export const VAULT_STATS_TAGS_SQL = `SELECT t.name AS name, COUNT(it.item_id) AS value
   FROM tags t
   JOIN item_tags it ON it.tag_id = t.id
   JOIN items i ON i.id = it.item_id AND i.deleted_at IS NULL
   GROUP BY t.id ORDER BY value DESC LIMIT 8`;

// --- çöp sayfası (yalnız bu sorgular silinmişe bakar) ---

export const TRASH_PAGE_SQL = `SELECT * FROM items WHERE deleted_at IS NOT NULL
   ORDER BY deleted_at DESC, created_at DESC LIMIT $1 OFFSET $2`;

export const TRASH_COUNT_SQL = 'SELECT COUNT(*) AS count FROM items WHERE deleted_at IS NOT NULL';

/** `restoreItems([...n])`: kimlikleri $2'den itibaren bağlar, zaman $1. */
export const restoreItemsSql = (n: number): string =>
  `UPDATE items SET deleted_at = NULL, updated_at = $1 WHERE id IN (${inPlaceholders(n, 2)})`;

/**
 * Çöpü boşaltır: FTS gölge tablosu FK CASCADE görmediği için ÖNCE temizlenir.
 * Arşivdeki (deleted_at NULL) satırlara dokunmaz.
 */
export const EMPTY_TRASH_SQL =
  'DELETE FROM item_chunks_fts WHERE item_id IN (SELECT id FROM items WHERE deleted_at IS NOT NULL); ' +
  'DELETE FROM items WHERE deleted_at IS NOT NULL;';

/** Tek kaydı çöpten kalıcı siler; arşivdeki kayda dokunmaz. */
export const PURGE_ITEM_SQL =
  'DELETE FROM item_chunks_fts WHERE item_id = $1; DELETE FROM items WHERE id = $1 AND deleted_at IS NOT NULL;';

// --- tek kategori yazma yolu ---

/**
 * Toplu kategori atama: n kimliğin mevcut atamaları silinir, $1 kategorisi
 * tek başına yazılır (tek transaction; client 400'lük parçalarla çağırır).
 */
export const assignCategoryItemsSql = (n: number): string => {
  const ph = inPlaceholders(n, 2);
  return `DELETE FROM item_categories WHERE item_id IN (${ph}); ` +
    `INSERT INTO item_categories (item_id, category_id) SELECT id, $1 FROM items WHERE id IN (${ph});`;
};

/** Toplu kategori kaldırma: yalnız silme yarısı. */
export const clearCategoryItemsSql = (n: number): string =>
  `DELETE FROM item_categories WHERE item_id IN (${inPlaceholders(n, 2)});`;

/**
 * Normalizasyonun tek kayıt bloğu: mevcut atamaları sil, hedef kategoriyi tek
 * yaz. Yer tutucular döngüde sıralı bağlanır: `$base` kimlik, `$base+1` kategori.
 */
export const normalizeItemSql = (base: number): string =>
  `DELETE FROM item_categories WHERE item_id = $${base}; ` +
  `INSERT INTO item_categories (item_id, category_id) VALUES ($${base}, $${base + 1});`;

// --- yumuşak silme (removeItem/removeItems) ---

/**
 * Tek kaydı çöpe taşır: satır durur, `deleted_at` dolar. `AND deleted_at IS NULL`
 * ikinci çağrıyı zararsız kılar: ilk silinme ZAMANI korunur (kullanıcı "ne
 * zaman silmiştim" sorusuna doğru yanıt alır) ve çöp sırası kaymaz.
 */
export const SOFT_DELETE_ITEM_SQL =
  'UPDATE items SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL';

/** `removeItems([...n])`: tek UPDATE, kimlikler $2'den itibaren bağlanır, zaman $1. */
export const softDeleteItemsSql = (n: number): string =>
  `UPDATE items SET deleted_at = $1, updated_at = $1 WHERE id IN (${inPlaceholders(n, 2)}) AND deleted_at IS NULL`;
