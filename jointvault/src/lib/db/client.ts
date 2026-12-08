import Database from '@tauri-apps/plugin-sql';
import type { Category, Collection, ConversionJobRow, HybridSearchResult, Item, ItemArticle, ItemChunkRow, SmartCollection, Tag } from './types';
import { base64ToVector, cosineSimilarity, type ItemChunk } from '../chunker';
import { createRetryCache } from '../retry-cache';
import { runAtomic } from './atomic';
import { planCategoryNormalization, type CategoryAssignment } from '../category-depth';
import { depthOf as depthOfTree } from '../taxonomy-tree';
import { historyKindFilter, parseJobSettings, parseJobStringArray } from '../media-jobs';
import {
  EMPTY_TRASH_SQL,
  PURGE_ITEM_SQL,
  SEARCH_ITEMS_SQL,
  SOFT_DELETE_ITEM_SQL,
  TRASH_COUNT_SQL,
  TRASH_PAGE_SQL,
  VAULT_STATS_ADDED_DAYS_SQL,
  VAULT_STATS_CATEGORIES_SQL,
  VAULT_STATS_COLLECTIONS_SQL,
  VAULT_STATS_DOWNLOADED_DAYS_SQL,
  VAULT_STATS_PLATFORMS_SQL,
  VAULT_STATS_TAGS_SQL,
  VAULT_STATS_TOTALS_SQL,
  assignCategoryItemsSql,
  buildItemConditions,
  buildNotebookFilter,
  clearCategoryItemsSql,
  listItemIdsSql,
  normalizeItemSql,
  planIdChunks,
  restoreItemsSql,
  softDeleteItemsSql,
  type ItemFilters,
  type ItemSort,
} from './items-sql';
// ItemFilters/ItemSort saf SQL katmanına taşındı (items-sql.ts); tüketici
// arayüzü değişmez — client buradan yeniden dışa aktarır.
export type { ItemFilters, ItemSort };
import { createBackupWith, runDailyBackupIfDue } from './backup';
import { MIGRATIONS, runMigrations, type MigrationExecutor } from './migrations';
import { buildMergeBlob } from './merge-sql';
import { LIST_COLLECTIONS_SQL, moveCollectionPositionSql } from './collection-sql';
import {
  DELETE_SMART_COLLECTION_SQL,
  INSERT_SMART_COLLECTION_SQL,
  LIST_SMART_COLLECTIONS_SQL,
  RENAME_SMART_COLLECTION_SQL,
} from './smart-collections-sql';
import { moveCollectionPositions, type CollectionDirection } from '../collection-order';
import { parseSmartFilter, serializeSmartFilter } from '../smart-filter';
import { statsCutoffIso, type DayCount } from '../stats-series';
import { getVectorIndex, invalidateVectorIndex } from '../vector-cache';
import { MAX_DEPTH, validateCategoryCreate, validateCategoryMove } from '../taxonomy-tree';
import { escapeLike, normalizeSearchText } from '../search-text';

/*
 * Veritabanı yolu.
 *
 * `VITE_JV_DB` yalnızca bir TEST DİKİŞİDİR: bozuk/eksik bir arşivle açılışın
 * davranışını (hata ekranı + "yeniden dene") gerçek arşive DOKUNMADAN
 * sınamak için. Tanımlı değilse üretim yolu kullanılır.
 */
const dbPathOverride: unknown = import.meta.env.VITE_JV_DB;
const DB_PATH =
  typeof dbPathOverride === 'string' && dbPathOverride.trim().length > 0
    ? dbPathOverride
    : 'sqlite:jointvault.db';

// SQLite returns favorite as 0/1; map to boolean at the boundary.
type ItemRow = Omit<Item, 'favorite'> & { favorite: number };
const toItem = (r: ItemRow): Item => ({ ...r, favorite: r.favorite === 1 });

const now = (): string => new Date().toISOString();

/** meta chunk'lar (başlık/etiket/kategori taşır) hafifçe öne alınır. */
const META_BOOST = 0.002;

/** İndekslenen metni değişen öğeler için tazelik olayı yayar (webview dışında no-op). */
function emitItemIndexDirty(id: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('vault-item-index-dirty', { detail: { id } }));
}

export function getDb(): Promise<Database> {
  return dbCache.get();
}

/* Başarısız başlatma önbelleğe ALINMAZ (bkz. retry-cache): aksi hâlde tek bir
   geçici hata oturumun tamamını kilitler ve "yeniden dene" yolu kalmazdı. */
const dbCache = createRetryCache(initDb);

/** Başarısız başlatmayı unutturur; "yeniden dene" bunu çağırır. */
export function resetDb(): void {
  dbCache.reset();
}

/**
 * Açılış yedeği (günde en fazla bir kez) + kırpma.
 * Bağlantı burada sağlanır, böylece backup modülü client'a bağımlı olmaz.
 */
export async function runDailyBackup(): Promise<string | null> {
  return runDailyBackupIfDue(await getDb());
}

/** Son başarıyla açılan bağlantı: `closeDb` yalnızca gerçekten açılmış olanı kapatır. */
let liveDb: Database | null = null;

async function initDb(): Promise<Database> {
  const db = await Database.load(DB_PATH);

  await runMigrations(migrationExecutor(db), MIGRATIONS, async (pending) => {
    /* Göç geri alınamaz: yedek ZORUNLU. Taze arşivde (items tablosu yok)
       kaybedilecek bir şey olmadığı için yedek atlanır. */
    if (!(await hasExistingVault(db))) return;
    await createBackupWith(db);
    console.info(`[db] göç öncesi yedek alındı (${pending.length} göç bekliyordu)`);
  });

  /* `search_text` göçle NULL gelen eski satırlar için tek seferlik doldurma.
     Yazma yolları yeni değeri zaten üretir; burada kalan boşluk kapatılır. */
  await backfillSearchText(db);

  /* Tek kategori sözleşmesi: eski çoklu atamalar açılışta en derin kategoriye
     indirgenir (idempotent; ikinci açılışta değişecek şey kalmaz). Hata
     uygulamayı düşürmez — işlem bir sonraki açılışta yeniden denenir ve
     başarısız blok hiçbir kayda dokunmamış olur. */
  await normalizeItemCategoriesDb(db).catch((error) => {
    console.warn('[db] kategori normalizasyonu başarısız (sonraki açılışta yeniden denenecek)', error);
  });

  liveDb = db;
  return db;
}

async function backfillSearchText(db: Database): Promise<void> {
  const rows = await db.select<
    { id: string; url: string; title: string | null; note: string | null }[]
  >('SELECT id, url, title, note FROM items WHERE search_text IS NULL');
  if (rows.length === 0) return;
  const statements = rows
    .map((_, i) => `UPDATE items SET search_text = $${i * 2 + 1} WHERE id = $${i * 2 + 2};`)
    .join(' ');
  const params = rows.flatMap((r) => [normalizeSearchText(r.url, r.title, r.note), r.id]);
  await runAtomic(db, statements, params);
}

const hasExistingVault = async (db: Database): Promise<boolean> => {
  const rows = await db.select<{ name: string }[]>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'items'",
  );
  return rows.length > 0;
};

/**
 * Bağlantı havuzunu kapatır ve önbelleği sıfırlar.
 * Yedekten geri dönme ve sıfırlama, canlı dosyanın üzerine yazmadan ÖNCE bunu
 * çağırmalıdır: açık bir SQLite dosyası kilitlidir (Windows'ta üzerine yazma
 * başarısız olur).
 */
export async function closeDb(): Promise<void> {
  const db = liveDb;
  liveDb = null;
  dbCache.reset();
  if (db) await db.close().catch(() => undefined);
}

/* Göç çalıştırıcısı: SQL'i plugin'e devreder, sürümü `PRAGMA user_version`'da tutar.
   `beforeApply` kancası boş bırakıldı; göç öncesi zorunlu yedek oraya bağlanacak. */
function migrationExecutor(db: Database): MigrationExecutor {
  return {
    currentVersion: async () => {
      const rows = await db.select<{ user_version: number }[]>('PRAGMA user_version');
      return rows[0]?.user_version ?? 0;
    },
    execute: async (sql) => {
      await db.execute(sql);
    },
    setVersion: async (version) => {
      await db.execute(`PRAGMA user_version = ${version}`);
    },
  };
}

// --- items ---

export interface NewItem {
  url: string;
  title?: string | null;
  note?: string | null;
  platform?: string;
  thumbnail?: string | null;
  collection_id?: string | null;
  user_id?: string | null;
}

export async function createItem(input: NewItem): Promise<Item> {
  const db = await getDb();
  const item: ItemRow = {
    id: crypto.randomUUID(),
    url: input.url,
    title: input.title ?? null,
    note: input.note ?? null,
    platform: input.platform ?? 'other',
    thumbnail: input.thumbnail ?? null,
    favorite: 0,
    collection_id: input.collection_id ?? null,
    user_id: input.user_id ?? null,
    // ponytail: DB defaults cover these (INSERT omits them); literal needs them for the ItemRow type.
    local_path: null,
    download_status: 'none',
    download_error: null,
    converted_path: null,
    deleted_at: null,
    created_at: now(),
    updated_at: now(),
  };
  await db.execute(
    `INSERT INTO items (id, url, title, note, platform, thumbnail, search_text, favorite, collection_id, user_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      item.id,
      item.url,
      item.title,
      item.note,
      item.platform,
      item.thumbnail,
      normalizeSearchText(item.url, item.title, item.note),
      item.favorite,
      item.collection_id,
      item.user_id,
      item.created_at,
      item.updated_at,
    ],
  );
  return toItem(item);
}

export async function listItems(): Promise<Item[]> {
  const db = await getDb();
  // Silinmiş kayıt (çöp) normal listeye sızamaz; gören yalnız çöp sayfasıdır.
  const rows = await db.select<ItemRow[]>(
    'SELECT * FROM items WHERE deleted_at IS NULL ORDER BY created_at DESC',
  );
  return rows.map(toItem);
}

/**
 * Tekilleştirme için yalnızca kimlik + URL + başlık. Tam satır çekmek
 * gereksiz: 2000 kayıtta `listItems()` tüm not/kapak/yol alanlarını taşır.
 */
export async function listItemUrls(): Promise<{ id: string; url: string; title: string | null }[]> {
  const db = await getDb();
  // Tekilleştirme çöpü yok sayar: çöpteki URL yeniden kaydedilebilir.
  return db.select<{ id: string; url: string; title: string | null }[]>(
    'SELECT id, url, title FROM items WHERE deleted_at IS NULL',
  );
}

/** Yerelleştirilmemiş (uzak) kapağı olan kayıtlar. */
export async function listItemsWithRemoteThumbnail(
  limit = 100,
): Promise<{ id: string; thumbnail: string }[]> {
  const db = await getDb();
  return db.select<{ id: string; thumbnail: string }[]>(
    `SELECT id, thumbnail FROM items
     WHERE deleted_at IS NULL AND (thumbnail LIKE 'http://%' OR thumbnail LIKE 'https://%')
     LIMIT ?`,
    [limit],
  );
}

/**
 * Yalnızca seçili kimliklerin satırları (toplu işlemler tam tabloyu çekmesin).
 * `includeDeleted` yalnızca çöp sayfası gibi açıkça isteyen iç çağrıda açılır.
 * "Tüm sonuç" seçimi 1000+ kimlik getirebilir: sorgular 999 değişken sınırı
 * için parçalanır, sonuç birleştirilir.
 */
export async function listItemsByIds(ids: string[], includeDeleted = false): Promise<Item[]> {
  if (ids.length === 0) return [];
  const db = await getDb();
  const rows: ItemRow[] = [];
  for (const slice of planIdChunks(ids)) {
    const inClause = slice.map((_, i) => `$${i + 1}`).join(', ');
    rows.push(
      ...(await db.select<ItemRow[]>(
        `SELECT * FROM items WHERE id IN (${inClause})${includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
        slice,
      )),
    );
  }
  return rows.map(toItem);
}

export async function getItem(id: string): Promise<Item | null> {
  const db = await getDb();
  const rows = await db.select<ItemRow[]>('SELECT * FROM items WHERE id = $1', [id]);
  return rows[0] ? toItem(rows[0]) : null;
}

export type ItemPatch = Partial<
  Pick<Item, 'url' | 'title' | 'note' | 'platform' | 'thumbnail' | 'collection_id' | 'local_path' | 'download_status' | 'download_error' | 'converted_path'>
>;

export async function updateItem(id: string, patch: ItemPatch): Promise<Item> {
  const db = await getDb();
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  const sets = [...entries.map(([k], i) => `${k} = $${i + 1}`), `updated_at = $${entries.length + 1}`];
  await db.execute(`UPDATE items SET ${sets.join(', ')} WHERE id = $${entries.length + 2}`, [
    ...entries.map(([, v]) => v),
    now(),
    id,
  ]);
  const [row] = await db.select<ItemRow[]>('SELECT * FROM items WHERE id = $1', [id]);

  // İndekslenen metin (başlık/not/platform/url) değiştiyse arama tazelensin.
  if (entries.some(([k]) => k === 'title' || k === 'note' || k === 'platform' || k === 'url')) {
    await db.execute('UPDATE items SET search_text = $1 WHERE id = $2', [
      normalizeSearchText(row.url, row.title, row.note),
      id,
    ]);
    emitItemIndexDirty(id);
  }

  return toItem(row);
}

/**
 * Silme artık geri alınabilir: kayıt satırı düşmez, çöpe taşır (deleted_at).
 * Kalıcı silme yalnızca çöpten yapılır (`purgeItem`/`emptyTrash`). İkinci çağrı
 * hatasızdır; ilk silinme zamanı korunur (SQL'in `AND deleted_at IS NULL'ı).
 */
export async function removeItem(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(SOFT_DELETE_ITEM_SQL, [now(), id]);
}

/** Toplu silme: parça parça UPDATE ile çöpe taşır; chunk'lar 999 sınırının altında, indeks geçerli kalır. */
export async function removeItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const at = now();
  for (const slice of planIdChunks(ids)) {
    await db.execute(softDeleteItemsSql(slice.length), [at, ...slice]);
  }
}

// --- çöp kutusu (yumuşak silme) ---

/** Çöp sayfası: yalnız silinmişler, en yeni silinen önce. */
export async function listTrashPage(limit: number, offset: number): Promise<{ rows: Item[]; total: number }> {
  const db = await getDb();
  const rows = await db.select<ItemRow[]>(TRASH_PAGE_SQL, [limit, offset]);
  const [total] = await db.select<{ count: number }[]>(TRASH_COUNT_SQL);
  return { rows: rows.map(toItem), total: total?.count ?? 0 };
}

/** Çöpten arşive geri getirir; ikinci kez çağrılırsa zarar vermez. */
export async function restoreItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await getDb();
  const at = now();
  // "Tüm sonuç" seçiminin geri alması 1000+ kimlik olabilir: parçalı.
  for (const slice of planIdChunks(ids)) {
    await db.execute(restoreItemsSql(slice.length), [at, ...slice]);
  }
}

/**
 * Çöpü tamamen boşaltır. FTS gölge tablosu FK CASCADE görmez; SQL içinde önce
 * o temizlenir. Eski sert silme yolunun kapanmayan deliği (FTS kalıntısı)
 * kalıcı silmede burada KAPATILIR.
 */
export async function emptyTrash(): Promise<void> {
  const db = await getDb();
  await db.execute(EMPTY_TRASH_SQL);
  invalidateVectorIndex();
}

/** Tek kaydı çöpten kalıcı siler; arşivdeki (silinmemiş) kayda dokunmaz. */
export async function purgeItem(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(PURGE_ITEM_SQL, [id]);
  invalidateVectorIndex();
}

export async function toggleFavorite(id: string): Promise<Item> {
  const db = await getDb();
  await db.execute('UPDATE items SET favorite = 1 - favorite, updated_at = $1 WHERE id = $2', [now(), id]);
  const [row] = await db.select<ItemRow[]>('SELECT * FROM items WHERE id = $1', [id]);
  return toItem(row);
}

export async function searchItems(q: string, limit = 50): Promise<Item[]> {
  const term = normalizeSearchText(q);
  if (!term) return [];
  const db = await getDb();
  const rows = await db.select<ItemRow[]>(SEARCH_ITEMS_SQL, [`%${escapeLike(term)}%`, limit]);
  return rows.map(toItem);
}

/* ItemFilters (süzme girdisi) items-sql.ts'te tanımlı, yukarıda yeniden dışa
   aktarılır. Sıralama beyaz listesi SQL'e yalnızca bu sabitler girer, kullanıcı
   girdisi asla. */
export const ITEM_SORTS: readonly ItemSort[] = ['new', 'old', 'title', 'title-desc'];

const SORT_SQL: Record<ItemSort, string> = {
  new: 'i.created_at DESC',
  old: 'i.created_at ASC',
  title: 'i.title COLLATE NOCASE ASC',
  'title-desc': 'i.title COLLATE NOCASE DESC',
};

// Sayfalı okuma: filtre SQL'de, sayım DISTINCT ile, satır çekimi LIMIT/OFFSET.
// Arama tüm tabloya karşı LIKE ile çalışır; ekrana sadece sayfa gelir.
export async function listItemsPage(
  limit: number,
  offset: number,
  f: ItemFilters = {},
): Promise<{ rows: Item[]; total: number }> {
  const db = await getDb();
  // Kategori ağacı kimlikleri çözülür, sonra ortak süzme üretime girilir:
  // `deleted_at IS NULL` dahil tüm koşullar items-sql.ts'ten gelir.
  const catIds = f.categoryId && f.categoryId !== 'all' ? await resolveCategoryFilterIds(f.categoryId) : null;
  const { conds, params } = buildItemConditions(f, catIds);
  /*
   * Taksonomi katılımı yalnızca gerçekten gerektiğinde yapılır. LEFT JOIN
   * bire-çok olduğu için satırları çoğaltır, DISTINCT de bunları geri toplar;
   * filtresiz görünümde bu tamamen boşuna. Ölçüm (dev/bench-items-query.mjs):
   * katılımsız + indeksli yol LIMIT'i tablo boyutundan bağımsız kılar.
   * Etiket/kategori süzmesinde ise katılım korunur — ölçümde EXISTS'ten hızlı.
   */
  const joinsTaxonomy = Boolean(f.categoryId && f.categoryId !== 'all') || Boolean(f.tagId && f.tagId !== 'all');
  const from = joinsTaxonomy
    ? 'FROM items i LEFT JOIN item_categories ic ON ic.item_id = i.id LEFT JOIN item_tags it ON it.item_id = i.id'
    : 'FROM items i';
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const [countRows] = [
    await db.select<{ n: number }[]>(
      `SELECT COUNT(${joinsTaxonomy ? 'DISTINCT i.id' : '*'}) AS n ${from} ${where}`,
      params,
    ),
  ];
  const total = countRows[0]?.n ?? 0;
  if (total === 0) return { rows: [], total };
  const rows = await db.select<ItemRow[]>(
    `SELECT ${joinsTaxonomy ? 'DISTINCT i.*' : 'i.*'} ${from} ${where} ORDER BY ${SORT_SQL[f.sort ?? 'new']} LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  return { rows: rows.map(toItem), total };
}

/**
 * "Tüm filtrelenmiş sonucu seç" kaynağı: geçerli süzme altındaki TÜM
 * kimlikler — sayfa sınırı yok, satır nesnesi yok. Toplu işlem 1000+ kayıtta
 * tek IPC turuyla çalışsın diye yalnız id kolonu döner.
 */
export async function listItemIds(f: ItemFilters = {}): Promise<string[]> {
  const db = await getDb();
  const catIds =
    f.categoryId && f.categoryId !== 'all' ? await resolveCategoryFilterIds(f.categoryId) : null;
  const { sql, params } = listItemIdsSql(f, catIds);
  const rows = await db.select<{ id: string }[]>(sql, params);
  return rows.map((r) => r.id);
}

// ponytail: thin wrapper over updateItem — translates short keys to columns, refreshes updated_at.
export async function setDownloadState(
  id: string,
  patch: { status: Item['download_status']; local_path?: string | null; error?: string | null },
): Promise<Item> {
  return updateItem(id, {
    download_status: patch.status,
    ...(patch.local_path !== undefined ? { local_path: patch.local_path } : {}),
    ...(patch.error !== undefined ? { download_error: patch.error } : {}),
  });
}

// --- collections ---

export async function createCollection(name: string, user_id: string | null = null): Promise<Collection> {
  const db = await getDb();
  const row: Collection = {
    id: crypto.randomUUID(),
    name,
    description: null,
    cover_item_id: null,
    cover_url: null,
    position: 0,
    user_id,
    created_at: now(),
    updated_at: now(),
  };
  await db.execute('INSERT INTO collections (id, name, user_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)', [
    row.id,
    row.name,
    row.user_id,
    row.created_at,
    row.updated_at,
  ]);
  return row;
}

export async function listCollections(): Promise<Collection[]> {
  const db = await getDb();
  return db.select<Collection[]>(LIST_COLLECTIONS_SQL);
}

/** Kapak/açıklama güncellemesi; yalnız verilen alanlar yazılır. */
export async function updateCollectionDetails(
  id: string,
  patch: {
    name?: string;
    description?: string | null;
    cover_item_id?: string | null;
    cover_url?: string | null;
  },
): Promise<Collection> {
  const db = await getDb();
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (column: string, value: unknown): void => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if (patch.name !== undefined) put('name', patch.name);
  if (patch.description !== undefined) put('description', patch.description);
  if (patch.cover_item_id !== undefined) put('cover_item_id', patch.cover_item_id);
  if (patch.cover_url !== undefined) put('cover_url', patch.cover_url);
  put('updated_at', now());
  params.push(id);
  await db.execute(`UPDATE collections SET ${sets.join(', ')} WHERE id = $${params.length}`, params);
  const [row] = await db.select<Collection[]>('SELECT * FROM collections WHERE id = $1', [id]);
  return row;
}

/** Elle sıra: komşuyla takas, ardından tüm konumlar 0..n-1 olarak yazılır. */
export async function moveCollection(id: string, direction: CollectionDirection): Promise<void> {
  const db = await getDb();
  const cols = await listCollections();
  const next = moveCollectionPositions(cols, id, direction);
  if (!next) return;
  const stamp = now();
  const body = next.map((_, i) => `${moveCollectionPositionSql(i)};`).join(' ');
  const values = next.flatMap((row) => [row.position, stamp, row.id]);
  await runAtomic(db, body, values);
}

export async function getOrCreateCollection(name: string): Promise<Collection> {
  const trimmed = name.trim();
  const existing = (await listCollections()).find((c) => c.name === trimmed);
  return existing ?? createCollection(trimmed);
}

export async function updateCollection(id: string, name: string): Promise<Collection> {
  const db = await getDb();
  await db.execute('UPDATE collections SET name = $1, updated_at = $2 WHERE id = $3', [name, now(), id]);
  const [row] = await db.select<Collection[]>('SELECT * FROM collections WHERE id = $1', [id]);
  return row;
}

export async function removeCollection(id: string): Promise<void> {
  const db = await getDb();
  // Schema has no enforced FK here; null out in code.
  await db.execute('UPDATE items SET collection_id = NULL, updated_at = $1 WHERE collection_id = $2', [now(), id]);
  await db.execute('DELETE FROM collections WHERE id = $1', [id]);
}

// --- akıllı koleksiyonlar (göç 16) ---

export interface SmartCollectionWithFilter extends SmartCollection {
  /** Bozuk kayıtta null: uygulanamaz, yönetimden silinebilir. */
  filter: ItemFilters | null;
}

export async function listSmartCollections(): Promise<SmartCollectionWithFilter[]> {
  const db = await getDb();
  const rows = await db.select<SmartCollection[]>(LIST_SMART_COLLECTIONS_SQL);
  return rows.map((row) => ({ ...row, filter: parseSmartFilter(row.filter_json) }));
}

export async function createSmartCollection(
  name: string,
  filters: ItemFilters,
): Promise<SmartCollection> {
  const db = await getDb();
  const row: SmartCollection = {
    id: crypto.randomUUID(),
    name,
    filter_json: serializeSmartFilter(filters),
    created_at: now(),
    updated_at: now(),
  };
  await db.execute(INSERT_SMART_COLLECTION_SQL, [
    row.id,
    row.name,
    row.filter_json,
    row.created_at,
    row.updated_at,
  ]);
  return row;
}

export async function updateSmartCollectionName(id: string, name: string): Promise<void> {
  const db = await getDb();
  await db.execute(RENAME_SMART_COLLECTION_SQL, [name, now(), id]);
}

export async function removeSmartCollection(id: string): Promise<void> {
  const db = await getDb();
  await db.execute(DELETE_SMART_COLLECTION_SQL, [id]);
}

// --- tags ---

export async function createTag(name: string, user_id: string | null = null): Promise<Tag> {
  const db = await getDb();
  const row: Tag = { id: crypto.randomUUID(), name, user_id, created_at: now(), updated_at: now() };
  await db.execute('INSERT INTO tags (id, name, user_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)', [
    row.id,
    row.name,
    row.user_id,
    row.created_at,
    row.updated_at,
  ]);
  return row;
}

export async function listTags(): Promise<Tag[]> {
  const db = await getDb();
  return db.select<Tag[]>('SELECT * FROM tags ORDER BY name ASC');
}

export async function updateTag(id: string, name: string): Promise<Tag> {
  const db = await getDb();
  await db.execute('UPDATE tags SET name = $1, updated_at = $2 WHERE id = $3', [name, now(), id]);
  const [row] = await db.select<Tag[]>('SELECT * FROM tags WHERE id = $1', [id]);
  return row;
}

export async function removeTag(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM tags WHERE id = $1', [id]);
}

/**
 * `duplicateIds` etiketlerindeki üyeleri `canonicalId`'ye taşır, sonra
 * fazlalıkları siler. FK CASCADE boşalan item_tags satırlarını temizler.
 */
export async function mergeTags(canonicalId: string, duplicateIds: string[]): Promise<void> {
  if (duplicateIds.length === 0) return;
  const db = await getDb();
  const inClause = duplicateIds.map((_, i) => `$${i + 2}`).join(', ');
  await runAtomic(
    db,
    `INSERT OR IGNORE INTO item_tags (item_id, tag_id) SELECT item_id, $1 FROM item_tags WHERE tag_id IN (${inClause}); ` +
      `DELETE FROM tags WHERE id IN (${inClause}); `,
    [canonicalId, ...duplicateIds],
  );
}

/** Bir etikete bağlı öğe id'leri (birleştirme sonrası indeks tazeleme için). */
export async function getItemIdsForTag(tagId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ item_id: string }[]>(
    'SELECT item_id FROM item_tags WHERE tag_id = $1',
    [tagId],
  );
  return rows.map((r) => r.item_id);
}

export async function getOrCreateTag(name: string, user_id: string | null = null): Promise<Tag> {
  const db = await getDb();
  const [existing] = await db.select<Tag[]>('SELECT * FROM tags WHERE name = $1', [name]);
  if (existing) return existing;
  return createTag(name, user_id);
}

// --- item_tags ---

export async function getTagsForItem(item_id: string): Promise<Tag[]> {  const db = await getDb();
  return db.select<Tag[]>('SELECT t.* FROM tags t JOIN item_tags it ON it.tag_id = t.id WHERE it.item_id = $1', [item_id]);
}

// ponytail: tek JOIN ile tüm eşleşmeler — filtre değişiminde N+1 IPC yerine 1 tur.
export async function getAllTagsByItem(itemIds?: string[]): Promise<Record<string, Tag[]>> {
  if (itemIds && itemIds.length === 0) return {};
  const db = await getDb();
  const where =
    itemIds && itemIds.length > 0
      ? ` WHERE it.item_id IN (${itemIds.map((_, i) => `$${i + 1}`).join(', ')})`
      : '';
  const rows = await db.select<(Tag & { item_id: string })[]>(
    `SELECT t.*, it.item_id FROM tags t JOIN item_tags it ON it.tag_id = t.id${where}`,
    itemIds && itemIds.length > 0 ? itemIds : [],
  );
  const map: Record<string, Tag[]> = {};
  for (const r of rows) {
    const { item_id, ...tag } = r;
    (map[item_id] ??= []).push(tag);
  }
  return map;
}

/**
 * Atomik yazma + hata temizliği.
 *
 * Tek çağrılık transaction'da blok yarıda kalırsa ilgili bağlantıda AÇIK bir
 * transaction kalır ve bu tüm veritabanını kilitleyebilir. ÖLÇÜLDÜ: FK ihlali
 * sonrası sonraki yazmalar "database is locked" ile düştü ve her sorgu ~5,5 sn
 * sürdü (kilit beklemesi). Ayrı bir `ROLLBACK` çağrısı o bağlantıyı tutturamaz
 * — havuz onu başka bir bağlantıya gönderir.
 *
 * Kesin çözüm havuzu kapatmaktır: SQLite, bağlantı kapanırken açık transaction'ı
 * geri alır. Bedeli, hatadan sonraki ilk sorgunun bağlantıyı yeniden kurmasıdır
 * — bir hatanın ardından birkaç milisaniye, kilitli bir arşivden iyidir.
 */
async function runAtomicSafe(db: Database, body: string, values: unknown[]): Promise<void> {
  try {
    await runAtomic(db, body, values);
  } catch (error) {
    await closeDb();
    throw error;
  }
}

export async function setTagsForItem(item_id: string, tag_ids: string[]): Promise<void> {
  const db = await getDb();
  const values: unknown[] = [item_id];
  const statements = ['DELETE FROM item_tags WHERE item_id = $1;'];
  if (tag_ids.length > 0) {
    /* Etiket başına ayrı INSERT yerine tek çok-satırlı INSERT: N+1 çağrı yerine 1. */
    const tuples = tag_ids.map((tag_id) => {
      values.push(tag_id);
      return `($1, $${values.length})`;
    });
    statements.push(`INSERT INTO item_tags (item_id, tag_id) VALUES ${tuples.join(', ')};`);
  }
  await runAtomicSafe(db, statements.join(' '), values);
}

/** Toplu etiket ekleme: tek INSERT, satır başına okuma/yazma yok. */
export async function addTagsToItems(itemIds: string[], tagIds: string[]): Promise<void> {
  if (itemIds.length === 0 || tagIds.length === 0) return;
  const db = await getDb();
  /* "Tüm sonuç" seçimi 1000+ kayıt getirir: kimlikler 999 değişken sınırı
     için parçalanır (etiket sayısı az olduğundan parça başına toplam güvenli). */
  for (const itemSlice of planIdChunks(itemIds)) {
    const itemClause = itemSlice.map((_, i) => `$${i + 1}`).join(', ');
    const tagClause = tagIds.map((_, i) => `$${itemSlice.length + i + 1}`).join(', ');
    await db.execute(
      `INSERT OR IGNORE INTO item_tags (item_id, tag_id)
       SELECT i.id, t.id FROM items i, tags t
       WHERE i.id IN (${itemClause}) AND t.id IN (${tagClause})`,
      [...itemSlice, ...tagIds],
    );
  }
}

// --- categories (mirror of tags: broad topics, many-to-many) ---

export async function createCategory(
  name: string,
  user_id: string | null = null,
  parent_id: string | null = null,
): Promise<Category> {
  const db = await getDb();
  /* Yazmadan önce kapı: derinliği aşan bir üstün altına kategori açılamaz. */
  const gate = validateCategoryCreate(await listCategories(), parent_id);
  if (!gate.ok) throw new Error(gate.reason!);
  const row: Category = {
    id: crypto.randomUUID(),
    name,
    parent_id,
    user_id,
    created_at: now(),
    updated_at: now(),
  };
  await db.execute(
    'INSERT INTO categories (id, name, parent_id, user_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [row.id, row.name, row.parent_id, row.user_id, row.created_at, row.updated_at],
  );
  return row;
}

export async function listCategories(): Promise<Category[]> {
  const db = await getDb();
  return db.select<Category[]>('SELECT * FROM categories ORDER BY name ASC');
}

/**
 * Kategori ağacı: kökler ve altları, altlar üstünün altında.
 * `listCategories` her yerde kullanıldığı için **düz** kalmaya devam eder;
 * hiyerarşi yalnızca burada ve filtrede gerekir.
 */
export interface CategoryNode extends Category {
  children: CategoryNode[];
}

export async function listCategoryTree(): Promise<CategoryNode[]> {
  const all = await listCategories();
  const byParent = new Map<string | null, Category[]>();
  for (const c of all) {
    const list = byParent.get(c.parent_id) ?? [];
    list.push(c);
    byParent.set(c.parent_id, list);
  }
  const build = (parent: string | null): CategoryNode[] =>
    (byParent.get(parent) ?? []).map((c) => ({ ...c, children: build(c.id) }));
  return build(null);
}

/**
 * Kategori filtresinin SQL'i; test bu dizgeyi client.ts'ten birebir okur
 * (bkz. category-filter-sql.test.ts), kopya sapmasın diye.
 *
 * `sub` seçilen kategoriyi kök alır ve TÜM torunlarını N seviye toplar.
 * `depth < ${MAX_DEPTH}` savunmacıdır: kapı döngüyü yazarken engeller ama
 * elle yazılmış bozuk veride sorgu kendini sınırlar (aksi halde asılır).
 */
const CATEGORY_FILTER_IDS_SQL = `WITH RECURSIVE sub(id, depth) AS (
  SELECT id, 1 FROM categories WHERE id = $1
  UNION ALL
  SELECT c.id, s.depth + 1 FROM categories c JOIN sub s ON c.parent_id = s.id
  WHERE s.depth < ${MAX_DEPTH}
)
SELECT id FROM sub`;

/**
 * Üst seviye seçildiğinde TÜM torunları kapsanır: verilen id'nin kendisi ve
 * altındaki her seviyenin id'si döner. Filtre zinciri tek yerden buradan
 * geçer (bkz. `listItemsPage`).
 */
export async function resolveCategoryFilterIds(categoryId: string): Promise<string[]> {
  if (categoryId === 'all') return [];
  const db = await getDb();
  const rows = await db.select<{ id: string }[]>(CATEGORY_FILTER_IDS_SQL, [categoryId]);
  // Hiyerarşi öncesi arşivde kökün altı olmayabilir; o durumda seçilen id
  // sorguya hiç girmemesin diye satır bulunamazsa id'yi kendisi döndürürüz.
  return rows.length > 0 ? rows.map((r) => r.id) : [categoryId];
}

export async function updateCategory(id: string, name: string): Promise<Category> {
  const db = await getDb();
  try {
    await db.execute('UPDATE categories SET name = $1, updated_at = $2 WHERE id = $3', [name, now(), id]);
  } catch (error) {
    /* Ad hiyerarşiden bağımsız UNIQUE. Ham SQLite hatası yerine kullanıcının
       anlayacağı cümleyi ver; diğer hatalar aynen yükselir. */
    const message = error instanceof Error ? error.message : String(error);
    if (/UNIQUE constraint failed/i.test(message)) {
      throw new Error('Bu adda bir kategori zaten var.');
    }
    throw error;
  }
  const [row] = await db.select<Category[]>('SELECT * FROM categories WHERE id = $1', [id]);
  return row;
}

/**
 * Kategoriyi yeni bir üste taşır; hiyerarşiyi değiştiren TEK yazma yolu.
 *
 * Kapı geçilmeden UPDATE'e dokunulmaz: reddedilen taşıma veriyi değiştirmez.
 * `parentId` null ise kategori köke taşınır. Reddedilirse kapının Türkçe
 * gerekçesiyle fırlatır.
 */
export async function moveCategory(id: string, parentId: string | null): Promise<void> {
  const db = await getDb();
  const gate = validateCategoryMove(await listCategories(), id, parentId);
  if (!gate.ok) throw new Error(gate.reason!);
  await db.execute('UPDATE categories SET parent_id = $1, updated_at = $2 WHERE id = $3', [
    parentId,
    now(),
    id,
  ]);
}

export async function removeCategory(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM categories WHERE id = $1', [id]);
}

/**
 * Taksonomiyi tümüyle siler (kategori ya da etiket) ve bağlarıyla birlikte.
 *
 * FK CASCADE `item_categories` / `item_tags` satırlarını temizler: kayıtların
 * KENDİSİ silinmez, yalnız taksonomi bağı düşer — istenen davranış tam olarak
 * budur. Hiyerarşide `parent_id ON DELETE SET NULL` olduğundan üst kategoriler
 * de silinir.
 *
 * Etkilenen kayıtların id'leri döner: meta chunk'larında kategori/etiket adı
 * gömülü olduğu için arama indeksi tazelenmelidir.
 */
export async function purgeTaxonomy(
  kind: 'categories' | 'tags',
): Promise<{ removed: number; affectedItemIds: string[] }> {
  const db = await getDb();
  const linkTable = kind === 'categories' ? 'item_categories' : 'item_tags';
  const rootTable = kind === 'categories' ? 'categories' : 'tags';

  const itemIds = await db.select<{ item_id: string }[]>(
    `SELECT DISTINCT item_id FROM ${linkTable}`,
  );

  // Satır sayısını silmeden ÖNCE al: sonra sayacak satır kalmaz.
  const [countRow] = await db.select<{ n: number }[]>(
    `SELECT COUNT(*) AS n FROM ${rootTable}`,
  );

  // Alt kategoriler önce: parent FK'si silinen bir üste işaret edemez.
  if (kind === 'categories') {
    await db.execute('DELETE FROM categories WHERE parent_id IS NOT NULL');
  }
  await db.execute(`DELETE FROM ${rootTable}`);

  return { removed: countRow?.n ?? 0, affectedItemIds: itemIds.map((r) => r.item_id) };
}

/** `mergeTags`'in kategori karşılığı. */
export async function mergeCategories(canonicalId: string, duplicateIds: string[]): Promise<void> {
  if (duplicateIds.length === 0) return;
  const db = await getDb();
  const inClause = duplicateIds.map((_, i) => `$${i + 2}`).join(', ');
  await runAtomic(
    db,
    `INSERT OR IGNORE INTO item_categories (item_id, category_id) SELECT item_id, $1 FROM item_categories WHERE category_id IN (${inClause}); ` +
      `DELETE FROM categories WHERE id IN (${inClause}); `,
    [canonicalId, ...duplicateIds],
  );
}

/** Bir kategoriye bağlı öğe id'leri (birleştirme sonrası indeks tazeleme için). */
export async function getItemIdsForCategory(categoryId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ item_id: string }[]>(
    'SELECT item_id FROM item_categories WHERE category_id = $1',
    [categoryId],
  );
  return rows.map((r) => r.item_id);
}

export async function getOrCreateCategory(
  name: string,
  user_id: string | null = null,
  parent_id: string | null = null,
): Promise<Category> {
  const db = await getDb();
  // Ad benzersiz olduğu için parent ayrımı aramaya gerekmez: aynı ad tek
  // yerde durur. Mevcut satırın parent'ı farklıysa dokunulmaz (veri kaybı yok).
  const [existing] = await db.select<Category[]>('SELECT * FROM categories WHERE name = $1', [name]);
  if (existing) return existing;
  return createCategory(name, user_id, parent_id);
}

export async function getCategoriesForItem(item_id: string): Promise<Category[]> {
  const db = await getDb();
  return db.select<Category[]>(
    'SELECT c.* FROM categories c JOIN item_categories ic ON ic.category_id = c.id WHERE ic.item_id = $1',
    [item_id],
  );
}

// ponytail: tek JOIN ile tüm eşleşmeler — filtre değişiminde N+1 IPC yerine 1 tur.
export async function getAllCategoriesByItem(itemIds?: string[]): Promise<Record<string, Category[]>> {
  if (itemIds && itemIds.length === 0) return {};
  const db = await getDb();
  const where =
    itemIds && itemIds.length > 0
      ? ` WHERE ic.item_id IN (${itemIds.map((_, i) => `$${i + 1}`).join(', ')})`
      : '';
  const rows = await db.select<(Category & { item_id: string })[]>(
    `SELECT c.*, ic.item_id FROM categories c JOIN item_categories ic ON ic.category_id = c.id${where}`,
    itemIds && itemIds.length > 0 ? itemIds : [],
  );
  const map: Record<string, Category[]> = {};
  for (const r of rows) {
    const { item_id, ...cat } = r;
    (map[item_id] ??= []).push(cat);
  }
  return map;
}

export async function setCategoriesForItem(item_id: string, category_ids: string[]): Promise<void> {
  const db = await getDb();
  const values: unknown[] = [item_id];
  const statements = ['DELETE FROM item_categories WHERE item_id = $1;'];
  if (category_ids.length > 0) {
    const tuples = category_ids.map((category_id) => {
      values.push(category_id);
      return `($1, $${values.length})`;
    });
    statements.push(`INSERT INTO item_categories (item_id, category_id) VALUES ${tuples.join(', ')};`);
  }
  await runAtomicSafe(db, statements.join(' '), values);
}

/**
 * TEK KATEGORİ sözleşmesinin yazma yolu (PRODUCT.md): kaydın mevcut ataması
 * silinir, verilen kategori (varsa) tek başına yazılır. `null` atamayı
 * kaldırır. Eski çoklu atamalar bir kez verildiyse en derin kalır; fazlası
 * açılışta `normalizeItemCategories` ile indirgenir.
 */
export async function setCategoryForItem(
  item_id: string,
  category_id: string | null,
): Promise<void> {
  const db = await getDb();
  const values: unknown[] = [item_id];
  const statements = ['DELETE FROM item_categories WHERE item_id = $1;'];
  if (category_id) {
    values.push(category_id);
    statements.push('INSERT INTO item_categories (item_id, category_id) VALUES ($1, $2);');
  }
  await runAtomicSafe(db, statements.join(' '), values);
}

/**
 * `setCategoryForItem`'in toplu karşılığı: tek transaction'da tüm kimliklere
 * AYNI kategoriyi atar (`categoryId` null ise hepsinden kaldırır). "Tüm
 * filtrelenmiş sonucu seç" 1000+ kimlik getirebilir: SQLite değişken sınırı
 * (999) için parçalı çalışır, her parça atomiktir.
 */
export async function setCategoryForItems(
  itemIds: string[],
  categoryId: string | null,
): Promise<void> {
  if (itemIds.length === 0) return;
  const db = await getDb();
  const CHUNK = 400;
  for (let i = 0; i < itemIds.length; i += CHUNK) {
    const slice = itemIds.slice(i, i + CHUNK);
    /* DELETE ve INSERT aynı blob'u paylaşır: $1 kategori, $2.. kimlikler.
       categoryId null ise yalnız silme yarısı koşar. */
    const body = categoryId ? assignCategoryItemsSql(slice.length) : clearCategoryItemsSql(slice.length);
    await runAtomicSafe(db, body, [categoryId, ...slice]);
  }
}

/**
 * Eski çoklu atamaları tek kategoriye indirger: her çoklu grup için en derin
 * kategori kalır (eşit derinlikte ad sırası), diğer atamalar düşer.
 *
 * Düşen atamalar veri kaybıdır ve SESSİZ kalmaz: değişiklik sayısı konsola
 * raporlanır. İdempotenttir (planCategoryNormalization); tek atamalı kayda
 * dokunmaz. `db` parametreli iç biçim initDb'den çağrılır (getDb orada henüz
 * hazır değildir); dışarıdaki sarmalayıcı özgürce kullanılabilir.
 */
async function normalizeItemCategoriesDb(db: Database): Promise<{ changed: number }> {
  const [rows, cats] = await Promise.all([
    db.select<{ item_id: string; category_id: string }[]>(
      'SELECT item_id, category_id FROM item_categories',
    ),
    db.select<Category[]>('SELECT * FROM categories ORDER BY name ASC'),
  ]);
  const nameById = new Map(cats.map((c) => [c.id, c.name]));
  /* DB satırları yılan-dişi; sözleşmenin arayüzü deve-dişi — tek eşleme noktası. */
  const assignments: CategoryAssignment[] = rows.map((r) => ({
    itemId: r.item_id,
    categoryId: r.category_id,
  }));
  const plan = planCategoryNormalization(
    assignments,
    (id) => depthOfTree(cats, id),
    (id) => nameById.get(id) ?? id,
  );
  if (plan.changed.length > 0) {
    const CHUNK = 400;
    for (let i = 0; i < plan.changed.length; i += CHUNK) {
      const slice = plan.changed.slice(i, i + CHUNK);
      const values: unknown[] = [];
      const statements: string[] = [];
      for (const target of slice) {
        values.push(target.itemId, target.categoryId);
        // Yer tutucular döngüde sıralı: $base kimlik, $base+1 kategori.
        statements.push(normalizeItemSql(values.length - 1));
      }
      await runAtomicSafe(db, statements.join(' '), values);
    }
    /* Rapor (R5): initDb React bağlamı dışında; kullanıcı bildirimi yok.
       Atılan atamaların sayısı burada ve faz raporunda görünür kalır. */
    console.info(
      `[db] kategori normalizasyonu: ${plan.changed.length} kayıt tek kategoriye (en derin) indirgendi`,
    );
  }
  return { changed: plan.changed.length };
}

/** Genel kullanım biçimi; initDb doğrudan `normalizeItemCategoriesDb` çağırır. */
export async function normalizeItemCategories(): Promise<{ changed: number }> {
  return normalizeItemCategoriesDb(await getDb());
}

/** Toplu koleksiyon taşıma: tek UPDATE (parça başına; 999 değişken bütçesi). */
export async function setCollectionForItems(
  itemIds: string[],
  collectionId: string | null,
): Promise<void> {
  if (itemIds.length === 0) return;
  const db = await getDb();
  const at = now();
  for (const slice of planIdChunks(itemIds)) {
    const inClause = slice.map((_, i) => `$${i + 3}`).join(', ');
    await db.execute(
      `UPDATE items SET collection_id = $1, updated_at = $2 WHERE id IN (${inClause})`,
      [collectionId, at, ...slice],
    );
  }
}

// --- backup (JSON export/import, merge by id) ---

// item_analysis kasıtlı hariç: `items` ile birlikte yedeklenmez, türev tablolarla tutarlı.
const BACKUP_TABLES = [
  'items',
  'collections',
  'smart_collections',
  'tags',
  'categories',
  'item_tags',
  'item_categories',
] as const;

export interface VaultBackup {
  version: 1;
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

export async function exportVault(): Promise<VaultBackup> {
  const db = await getDb();
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const t of BACKUP_TABLES) {
    tables[t] = await db.select<Record<string, unknown>[]>(`SELECT * FROM ${t}`);
  }
  return { version: 1, exportedAt: new Date().toISOString(), tables };
}

const COL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Yedek tablolarındaki toplam satır: içe aktarmada "kaç eklendi" için. */
const countBackupRows = async (db: Database): Promise<number> => {
  let total = 0;
  for (const table of BACKUP_TABLES) {
    const rows = await db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM ${table}`);
    total += rows[0]?.n ?? 0;
  }
  return total;
};

/* SQLite'ın bağlı değişken sınırına takılmamak için içe aktarma parçalanır.
   Parçalar kendi içinde atomiktir ve `INSERT OR IGNORE` sayesinde yarıda kalan
   bir içe aktarma güvenle tekrar denenebilir. */
const IMPORT_CHUNK_VALUES = 400;

export async function importVault(data: VaultBackup): Promise<{ added: number }> {
  if (!data || data.version !== 1 || typeof data.tables !== 'object') {
    throw new Error('Geçersiz yedek dosyası.');
  }
  const db = await getDb();
  const before = await countBackupRows(db);

  let statements: string[] = [];
  let values: unknown[] = [];

  const flush = async (): Promise<void> => {
    if (statements.length === 0) return;
    await runAtomicSafe(db, statements.join(' '), values);
    statements = [];
    values = [];
  };

  for (const table of BACKUP_TABLES) {
    const rows = data.tables[table];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const cols = Object.keys(row).filter((c) => COL_RE.test(c));
      if (cols.length === 0) continue;
      if (values.length + cols.length > IMPORT_CHUNK_VALUES) await flush();
      const placeholders = cols
        .map((col) => {
          values.push(row[col]);
          return `$${values.length}`;
        })
        .join(', ');
      statements.push(`INSERT OR IGNORE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders});`);
    }
  }
  await flush();

  return { added: (await countBackupRows(db)) - before };
}

// --- item_chunks & hybrid semantic search ---

export async function saveItemChunks(itemId: string, chunks: ItemChunk[]): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM item_chunks WHERE item_id = $1', [itemId]);
  try {
    await db.execute('DELETE FROM item_chunks_fts WHERE item_id = $1', [itemId]);
  } catch {
    // FTS table might not be initialized yet in edge cases
  }

  if (chunks.length === 0) {
    invalidateVectorIndex();
    return;
  }

  // Id'leri BİR KEZ sabitle: item_chunks ve FTS aynı id ile eşleşmeli.
  const rows = chunks.map((chunk) => ({ ...chunk, id: chunk.id || crypto.randomUUID() }));

  // item_chunks: toplu çok-satırlı INSERT (8 kolon × 100 = 800 parametre < 999).
  const CHUNK_BATCH = 100;
  for (let i = 0; i < rows.length; i += CHUNK_BATCH) {
    const values: unknown[] = [];
    const tupleSql = rows
      .slice(i, i + CHUNK_BATCH)
      .map((chunk) => {
        const base = values.length;
        values.push(
          chunk.id,
          itemId,
          chunk.chunkType,
          chunk.chunkText,
          chunk.startSeconds ?? null,
          chunk.endSeconds ?? null,
          chunk.embedding ?? null,
          chunk.createdAt ?? now(),
        );
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
      })
      .join(', ');
    await db.execute(
      `INSERT INTO item_chunks (id, item_id, chunk_type, chunk_text, start_seconds, end_seconds, embedding, created_at) VALUES ${tupleSql}`,
      values,
    );
  }

  // item_chunks_fts: toplu (3 kolon × 200 = 600 parametre).
  const FTS_BATCH = 200;
  try {
    for (let i = 0; i < rows.length; i += FTS_BATCH) {
      const values: unknown[] = [];
      const tupleSql = rows
        .slice(i, i + FTS_BATCH)
        .map((chunk) => {
          const base = values.length;
          values.push(chunk.id, itemId, chunk.chunkText);
          return `($${base + 1}, $${base + 2}, $${base + 3})`;
        })
        .join(', ');
      await db.execute(
        `INSERT INTO item_chunks_fts (chunk_id, item_id, chunk_text) VALUES ${tupleSql}`,
        values,
      );
    }
  } catch {
    // ignore FTS insert errors if virtual table is unavailable
  }

  invalidateVectorIndex();
}

export async function deleteItemChunks(itemId: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM item_chunks WHERE item_id = $1', [itemId]);
  try {
    await db.execute('DELETE FROM item_chunks_fts WHERE item_id = $1', [itemId]);
  } catch {
    // ignore
  }
  invalidateVectorIndex();
}

export async function getChunksByItem(itemId: string): Promise<ItemChunkRow[]> {
  const db = await getDb();
  return db.select<ItemChunkRow[]>(
    'SELECT * FROM item_chunks WHERE item_id = $1 ORDER BY COALESCE(start_seconds, 0) ASC',
    [itemId],
  );
}

export async function getChunksMissingEmbeddings(limit = 100): Promise<ItemChunkRow[]> {
  const db = await getDb();
  return db.select<ItemChunkRow[]>(
    'SELECT * FROM item_chunks WHERE embedding IS NULL OR embedding = "" LIMIT $1',
    [limit],
  );
}

export async function updateChunkEmbedding(id: string, embeddingBase64: string): Promise<void> {
  const db = await getDb();
  await db.execute('UPDATE item_chunks SET embedding = $1 WHERE id = $2', [embeddingBase64, id]);
  invalidateVectorIndex();
}

/**
 * Embedding'leri TOPLU yazar (satır başına ayrı IPC yerine parti).
 * Yeniden indeksleme/eksik tamamlama bu yolu kullanır.
 */
export async function setChunkEmbeddingsBatch(
  rows: { id: string; embedding: string }[],
): Promise<void> {
  if (rows.length === 0) return;
  const db = await getDb();
  const BATCH = 200;
  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    const body = slice
      .map((_, j) => `UPDATE item_chunks SET embedding = $${j * 2 + 1} WHERE id = $${j * 2 + 2};`)
      .join(' ');
    const values = slice.flatMap((r) => [r.embedding, r.id]);
    await runAtomic(db, body, values);
  }
  invalidateVectorIndex();
}

export async function getAllChunksWithEmbeddings(): Promise<ItemChunkRow[]> {
  const db = await getDb();
  return db.select<ItemChunkRow[]>(
    'SELECT * FROM item_chunks WHERE embedding IS NOT NULL AND embedding != ""',
  );
}

/**
 * Reciprocal Rank Fusion (RRF) ile hibrit arama.
 * FTS5 tam metin eşleşmesi ve BGE-M3 kosinüs benzerliğini harmanlar.
 */
export async function searchHybridChunks(
  query: string,
  queryEmbedding: number[] | Float32Array | null,
  limit = 20,
  offset = 0,
): Promise<HybridSearchResult[]> {
  const db = await getDb();
  const ftsScores = new Map<string, number>();
  const vectorScores = new Map<string, { score: number; chunk?: ItemChunkRow }>();

  // FTS5 unicode61 Türkçe harfleri tutarsız katlıyor (`ŞARKI` ↔ `sarki` çalışır,
  // `şarkı` çalışmaz). Sorgu, indekslenen metinle aynı normalizasyondan geçer.
  const cleanQuery = normalizeSearchText(query).replace(/['"*^]/g, ' ');
  if (cleanQuery) {
    try {
      const tokens = cleanQuery.split(/\s+/).filter(Boolean);
      if (tokens.length > 0) {
        const ftsQuery = tokens.map((t) => `"${t}"*`).join(' OR ');
        const rows = await db.select<{ chunk_id: string }[]>(
          `SELECT chunk_id FROM item_chunks_fts WHERE item_chunks_fts MATCH $1 LIMIT 50`,
          [ftsQuery],
        );
        rows.forEach((r, idx) => {
          ftsScores.set(r.chunk_id, idx + 1);
        });
      }
    } catch {
      try {
        const rows = await db.select<{ id: string }[]>(
          `SELECT id FROM item_chunks WHERE chunk_text LIKE $1 LIMIT 50`,
          [`%${cleanQuery}%`],
        );
        rows.forEach((r, idx) => {
          ftsScores.set(r.id, idx + 1);
        });
      } catch {
        // ignore
      }
    }
  }

  if (queryEmbedding && queryEmbedding.length > 0) {
    const queryVec =
      queryEmbedding instanceof Float32Array ? queryEmbedding : new Float32Array(queryEmbedding);

    // Önbellekten: base64'ü SORGU BAŞINA değil, bir kez çöz.
    const lookup = await getVectorIndex(() => getAllChunksWithEmbeddings());
    if (lookup.kind === 'index') {
      const { ids, vectors } = lookup.index;
      const scored = vectors.map((vec, i) => ({
        id: ids[i],
        sim: cosineSimilarity(queryVec, vec),
      }));
      scored.sort((a, b) => b.sim - a.sim);
      for (const s of scored.slice(0, 50)) vectorScores.set(s.id, { score: s.sim });
    } else {
      // ponytail: tavan aşıldı — yükleyicinin döndürdüğü satırlarla akışkan yol
      // (ikinci kez tarama YOK).
      const scored = lookup.rows.map((c) => {
        let sim = 0;
        if (c.embedding) {
          try {
            sim = cosineSimilarity(queryVec, base64ToVector(c.embedding));
          } catch {
            sim = 0;
          }
        }
        return { chunk: c, sim };
      });
      scored.sort((a, b) => b.sim - a.sim);
      for (const s of scored.slice(0, 50)) {
        vectorScores.set(s.chunk.id, { score: s.sim, chunk: s.chunk });
      }
    }
  }

  const k = 60;
  const chunkMap = new Map<string, { chunk?: ItemChunkRow; rrf: number; source: 'fts' | 'vector' | 'both' }>();

  for (const [id, rank] of ftsScores.entries()) {
    const entry = chunkMap.get(id) ?? { rrf: 0, source: 'fts' };
    entry.rrf += 1 / (k + rank);
    entry.source = 'fts';
    chunkMap.set(id, entry);
  }

  let vecRank = 1;
  for (const [id, data] of vectorScores.entries()) {
    const entry = chunkMap.get(id);
    if (entry) {
      entry.rrf += 1 / (k + vecRank);
      entry.source = 'both';
      entry.chunk = data.chunk;
    } else {
      chunkMap.set(id, {
        chunk: data.chunk,
        rrf: 1 / (k + vecRank),
        source: 'vector',
      });
    }
    vecRank++;
  }

  const missingIds = Array.from(chunkMap.keys()).filter((id) => !chunkMap.get(id)?.chunk);
  if (missingIds.length > 0) {
    const inClause = missingIds.map((_, i) => `$${i + 1}`).join(', ');
    const fetched = await db.select<ItemChunkRow[]>(
      `SELECT * FROM item_chunks WHERE id IN (${inClause})`,
      missingIds,
    );
    for (const ch of fetched) {
      const entry = chunkMap.get(ch.id);
      if (entry) entry.chunk = ch;
    }
  }

  /* `chunk` alanı isteğe bağlıdır. flatMap ile süzmek TS'in daraltma yapmasını
     sağlar; aksi hâlde `!` ile susturmak gerekirdi. */
  const ranked = Array.from(chunkMap.values())
    .flatMap((entry) => (entry.chunk ? [{ ...entry, chunk: entry.chunk }] : []))
    .map((entry) => ({
      ...entry,
      finalScore: entry.rrf + (entry.chunk.chunk_type === 'meta' ? META_BOOST : 0),
    }))
    .sort((a, b) => b.finalScore - a.finalScore);

  // Aynı öğeden en fazla 2 chunk: referanslar çeşitlensin, tek öğe doldurmasın.
  const perItem = new Map<string, number>();
  const scored = ranked
    .filter((entry) => {
      const n = perItem.get(entry.chunk.item_id) ?? 0;
      if (n >= 2) return false;
      perItem.set(entry.chunk.item_id, n + 1);
      return true;
    })
    .slice(offset, offset + limit);

  const itemIds = Array.from(new Set(scored.map((entry) => entry.chunk.item_id)));
  if (itemIds.length === 0) return [];

  const inItemsClause = itemIds.map((_, i) => `$${i + 1}`).join(', ');
  const itemRows = await db.select<ItemRow[]>(
    // Silinmiş kaydın chunk'ı eşleşse bile satır burada düşer: anlamsal arama
    // çöpten dönüş yapmaz.
    `SELECT * FROM items WHERE deleted_at IS NULL AND id IN (${inItemsClause})`,
    itemIds,
  );
  const itemMap = new Map<string, Item>();
  for (const ir of itemRows) {
    itemMap.set(ir.id, toItem(ir));
  }

  const results: HybridSearchResult[] = [];
  for (const entry of scored) {
    const ch = entry.chunk;
    const it = itemMap.get(ch.item_id);
    if (it) {
      results.push({
        chunk: ch,
        item: it,
        score: entry.rrf,
        matchSource: entry.source,
      });
    }
  }

  return results;
}

/**
 * Sayfalı hibrit arama. `hasMore` fazladan bir satır isteyerek ölçülür;
 * böylece ItemGrid "1/1" yalanı söylemez ve ikinci sayfa açılabilir.
 */
export async function searchHybridChunksPage(
  query: string,
  queryEmbedding: number[] | Float32Array | null,
  limit: number,
  offset: number,
): Promise<{ rows: HybridSearchResult[]; hasMore: boolean }> {
  const probe = await searchHybridChunks(query, queryEmbedding, limit + 1, offset);
  return { rows: probe.slice(0, limit), hasMore: probe.length > limit };
}

// --- Taksonomi & Koleksiyon Özetleri (CollectionsView için) ---

export interface CollectionWithCount extends Collection {
  count: number;
  previewThumbnails: string[];
  /** `cover_item_id` çözümü; kayıt çöpteyse/silinmişse null. */
  coverThumbnail: string | null;
}

export interface CategoryWithCount extends Category {
  count: number;
}

export interface TagWithCount extends Tag {
  count: number;
}

export async function listCollectionsWithCounts(): Promise<CollectionWithCount[]> {
  const db = await getDb();
  const cols = await listCollections();
  const counts = await db.select<{ collection_id: string; count: number }[]>(
    'SELECT collection_id, COUNT(*) as count FROM items WHERE collection_id IS NOT NULL AND deleted_at IS NULL GROUP BY collection_id',
  );
  const previews = await db.select<{ collection_id: string; thumbnail: string }[]>(
    'SELECT collection_id, thumbnail FROM items WHERE collection_id IS NOT NULL AND deleted_at IS NULL AND thumbnail IS NOT NULL AND thumbnail != "" ORDER BY created_at DESC',
  );
  const covers = await db.select<{ id: string; thumbnail: string | null }[]>(
    `SELECT c.id AS id, i.thumbnail AS thumbnail
     FROM collections c
     LEFT JOIN items i ON i.id = c.cover_item_id AND i.deleted_at IS NULL`,
  );

  const countMap = new Map<string, number>();
  for (const c of counts) countMap.set(c.collection_id, c.count);

  const coverMap = new Map<string, string | null>();
  for (const c of covers) coverMap.set(c.id, c.thumbnail);

  const previewMap = new Map<string, string[]>();
  for (const p of previews) {
    const list = previewMap.get(p.collection_id) ?? [];
    if (list.length < 4) {
      list.push(p.thumbnail);
      previewMap.set(p.collection_id, list);
    }
  }

  return cols.map((col) => ({
    ...col,
    count: countMap.get(col.id) ?? 0,
    previewThumbnails: previewMap.get(col.id) ?? [],
    coverThumbnail: coverMap.get(col.id) ?? null,
  }));
}

export async function listCategoriesWithCounts(): Promise<CategoryWithCount[]> {
  const db = await getDb();
  const cats = await listCategories();
  // Sayım bağ üzerinden değil KAYIT üzerinden: çöpteki kaydın bağlantısı
  // sayıma sızamaz.
  const counts = await db.select<{ category_id: string; count: number }[]>(
    `SELECT ic.category_id, COUNT(*) as count FROM item_categories ic
     JOIN items i ON i.id = ic.item_id AND i.deleted_at IS NULL
     GROUP BY ic.category_id`,
  );
  const countMap = new Map<string, number>();
  for (const c of counts) countMap.set(c.category_id, c.count);

  return cats.map((cat) => ({
    ...cat,
    count: countMap.get(cat.id) ?? 0,
  }));
}

export async function listTagsWithCounts(): Promise<TagWithCount[]> {
  const db = await getDb();
  const tags = await listTags();
  const counts = await db.select<{ tag_id: string; count: number }[]>(
    `SELECT it.tag_id, COUNT(*) as count FROM item_tags it
     JOIN items i ON i.id = it.item_id AND i.deleted_at IS NULL
     GROUP BY it.tag_id`,
  );
  const countMap = new Map<string, number>();
  for (const c of counts) countMap.set(c.tag_id, c.count);

  return tags.map((t) => ({
    ...t,
    count: countMap.get(t.id) ?? 0,
  }));
}

export interface VaultStats {
  total: number;
  favorites: number;
  downloaded: number;
  inFlight: number;
  paused: number;
  failed: number;
  tagCount: number;
  platforms: { name: string; value: number }[];
  collections: { name: string; value: number }[];
  categories: { name: string; value: number }[];
  tags: { name: string; value: number }[];
  /** Son 8 haftanın gün kovaları; haftalara `weeklySeries` çevirir. */
  addedDays: DayCount[];
  downloadedDays: DayCount[];
}

/**
 * İstatistik ekranı için SQL tarafında toplanmış sayılar.
 * Tüm arşivi JS'e çekip tekrar tekrar `filter` etmek yerine tek tur sorgu.
 */
export async function getVaultStats(): Promise<VaultStats> {
  const db = await getDb();
  // Tüm alt sorgular (toplamlar + dağılımlar) silinmişi düşürür; SQL tek
  // kaynağı items-sql.ts (trash-sql.test.ts birebir çalıştırır).
  const [totals] = await db.select<
    {
      total: number;
      favorites: number;
      downloaded: number;
      in_flight: number;
      paused: number;
      failed: number;
      tag_count: number;
    }[]
  >(VAULT_STATS_TOTALS_SQL);
  const cutoff = statsCutoffIso(new Date());
  const [platforms, collections, categories, tags, addedDays, downloadedDays] = await Promise.all([
    db.select<{ name: string; value: number }[]>(VAULT_STATS_PLATFORMS_SQL),
    db.select<{ name: string; value: number }[]>(VAULT_STATS_COLLECTIONS_SQL),
    db.select<{ name: string; value: number }[]>(VAULT_STATS_CATEGORIES_SQL),
    db.select<{ name: string; value: number }[]>(VAULT_STATS_TAGS_SQL),
    db.select<DayCount[]>(VAULT_STATS_ADDED_DAYS_SQL, [cutoff]),
    db.select<DayCount[]>(VAULT_STATS_DOWNLOADED_DAYS_SQL, [cutoff]),
  ]);

  return {
    total: totals?.total ?? 0,
    favorites: totals?.favorites ?? 0,
    downloaded: totals?.downloaded ?? 0,
    inFlight: totals?.in_flight ?? 0,
    paused: totals?.paused ?? 0,
    failed: totals?.failed ?? 0,
    tagCount: totals?.tag_count ?? 0,
    platforms,
    collections,
    categories,
    tags,
    addedDays,
    downloadedDays,
  };
}

// --- IDM Turbo Download Jobs ---

export type DownloadStatus = 'active' | 'queued' | 'paused' | 'completed' | 'error';
export type DownloadCategory = 'video' | 'audio' | 'archive' | 'document' | 'program' | 'other';

export interface DownloadJob {
  id: string;
  url: string;
  filename: string;
  destination_path: string;
  file_size: number;
  downloaded_size: number;
  status: DownloadStatus;
  category: DownloadCategory;
  threads: number;
  speed_bps: number;
  eta_secs: number;
  error_message: string | null;
  /** Göç 11: telefon kaynaklı satırlarda `telefon:<cihaz adı>`, masaüstünde null. */
  source?: string | null;
  created_at: string;
  updated_at: string;
}

export interface NewDownloadJob {
  id?: string;
  url: string;
  filename: string;
  destination_path: string;
  file_size?: number;
  threads?: number;
  category?: DownloadCategory;
  status?: DownloadStatus;
}

export function detectCategoryFromFilename(name: string): DownloadCategory {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v', '3gp'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma'].includes(ext)) return 'audio';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'dmg'].includes(ext)) return 'archive';
  if (['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub'].includes(ext)) return 'document';
  if (['exe', 'msi', 'apk', 'deb', 'rpm', 'appimage'].includes(ext)) return 'program';
  return 'other';
}

export async function createDownloadJob(input: NewDownloadJob): Promise<DownloadJob> {
  const db = await getDb();
  const id = input.id ?? crypto.randomUUID();
  const category = input.category ?? detectCategoryFromFilename(input.filename);
  const row: DownloadJob = {
    id,
    url: input.url,
    filename: input.filename,
    destination_path: input.destination_path,
    file_size: input.file_size ?? 0,
    downloaded_size: 0,
    status: input.status ?? 'active',
    category,
    threads: input.threads ?? 8,
    speed_bps: 0,
    eta_secs: 0,
    error_message: null,
    created_at: now(),
    updated_at: now(),
  };

  await db.execute(
    `INSERT INTO downloads (id, url, filename, destination_path, file_size, downloaded_size, status, category, threads, speed_bps, eta_secs, error_message, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      row.id,
      row.url,
      row.filename,
      row.destination_path,
      row.file_size,
      row.downloaded_size,
      row.status,
      row.category,
      row.threads,
      row.speed_bps,
      row.eta_secs,
      row.error_message,
      row.created_at,
      row.updated_at,
    ],
  );
  return row;
}

export async function listDownloadJobs(statusFilter?: DownloadStatus): Promise<DownloadJob[]> {
  const db = await getDb();
  if (statusFilter) {
    return db.select<DownloadJob[]>('SELECT * FROM downloads WHERE status = $1 ORDER BY created_at DESC', [statusFilter]);
  }
  return db.select<DownloadJob[]>('SELECT * FROM downloads ORDER BY created_at DESC');
}

/** Şerit için yalnızca süren/kuyruktaki işler: tamamlanmış geçmişi çekme. */
export async function listOpenDownloadJobs(): Promise<DownloadJob[]> {
  const db = await getDb();
  return db.select<DownloadJob[]>(
    "SELECT * FROM downloads WHERE status IN ('active','queued') ORDER BY created_at DESC",
  );
}

export async function getDownloadJob(id: string): Promise<DownloadJob | null> {
  const db = await getDb();
  const rows = await db.select<DownloadJob[]>('SELECT * FROM downloads WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function updateDownloadJob(id: string, patch: Partial<DownloadJob>): Promise<void> {
  const db = await getDb();
  const sets: string[] = ['updated_at = $1'];
  const values: unknown[] = [now()];
  let idx = 2;

  if (patch.filename !== undefined) { sets.push(`filename = $${idx++}`); values.push(patch.filename); }
  if (patch.destination_path !== undefined) { sets.push(`destination_path = $${idx++}`); values.push(patch.destination_path); }
  if (patch.file_size !== undefined) { sets.push(`file_size = $${idx++}`); values.push(patch.file_size); }
  if (patch.downloaded_size !== undefined) { sets.push(`downloaded_size = $${idx++}`); values.push(patch.downloaded_size); }
  if (patch.status !== undefined) { sets.push(`status = $${idx++}`); values.push(patch.status); }
  if (patch.category !== undefined) { sets.push(`category = $${idx++}`); values.push(patch.category); }
  if (patch.threads !== undefined) { sets.push(`threads = $${idx++}`); values.push(patch.threads); }
  if (patch.speed_bps !== undefined) { sets.push(`speed_bps = $${idx++}`); values.push(patch.speed_bps); }
  if (patch.eta_secs !== undefined) { sets.push(`eta_secs = $${idx++}`); values.push(patch.eta_secs); }
  if (patch.error_message !== undefined) { sets.push(`error_message = $${idx++}`); values.push(patch.error_message); }

  values.push(id);
  await db.execute(`UPDATE downloads SET ${sets.join(', ')} WHERE id = $${idx}`, values);
}

export async function removeDownloadJob(id: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM downloads WHERE id = $1', [id]);
}

export async function clearCompletedDownloads(): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM downloads WHERE status = $1', ['completed']);
}

export async function getArticleForItem(itemId: string): Promise<ItemArticle | null> {
  const db = await getDb();
  const rows = await db.select<ItemArticle[]>('SELECT * FROM item_articles WHERE item_id = $1', [itemId]);
  return rows[0] ?? null;
}

export async function saveArticleForItem(article: ItemArticle): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO item_articles (
      item_id, title, content_text, content_markdown, author, published_at,
      reading_time_mins, lead_image, images_json, videos_json, site_name, scraped_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    ON CONFLICT(item_id) DO UPDATE SET
      title = excluded.title,
      content_text = excluded.content_text,
      content_markdown = excluded.content_markdown,
      author = excluded.author,
      published_at = excluded.published_at,
      reading_time_mins = excluded.reading_time_mins,
      lead_image = excluded.lead_image,
      images_json = excluded.images_json,
      videos_json = excluded.videos_json,
      site_name = excluded.site_name,
      scraped_at = excluded.scraped_at`,
    [
      article.item_id,
      article.title,
      article.content_text,
      article.content_markdown,
      article.author,
      article.published_at,
      article.reading_time_mins,
      article.lead_image,
      article.images_json,
      article.videos_json,
      article.site_name,
      article.scraped_at || now(),
    ],
  );
}

export async function deleteArticleForItem(itemId: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM item_articles WHERE item_id = $1', [itemId]);
}

export async function listItemsWithoutArticle(): Promise<Item[]> {
  const db = await getDb();
  const rows = await db.select<ItemRow[]>(
    `SELECT i.* FROM items i
     LEFT JOIN item_articles a ON i.id = a.item_id
     WHERE a.item_id IS NULL AND i.deleted_at IS NULL
     ORDER BY i.created_at DESC`,
  );
  return rows.map(toItem);
}

export async function hasArticleForItem(itemId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(
    'SELECT COUNT(*) as count FROM item_articles WHERE item_id = $1',
    [itemId],
  );
  return (rows[0]?.count ?? 0) > 0;
}

export async function getArticleItemIds(itemIds?: string[]): Promise<Set<string>> {
  const db = await getDb();
  if (itemIds && itemIds.length === 0) return new Set();
  const query =
    itemIds && itemIds.length > 0
      ? `SELECT item_id FROM item_articles WHERE item_id IN (${itemIds.map((_, i) => `$${i + 1}`).join(', ')})`
      : 'SELECT item_id FROM item_articles';
  const rows = await db.select<{ item_id: string }[]>(query, itemIds && itemIds.length > 0 ? itemIds : []);
  return new Set(rows.map((r) => r.item_id));
}

/** Şerit için yalnızca sayaç: tüm satırları çekmek gereksiz. */
export async function countDownloadedStatuses(): Promise<{ active: number; queued: number }> {
  const db = await getDb();
  const rows = await db.select<{ status: string; n: number }[]>(
    "SELECT download_status AS status, COUNT(*) AS n FROM items WHERE download_status IN ('active','queued') AND deleted_at IS NULL GROUP BY download_status",
  );
  const out = { active: 0, queued: 0 };
  for (const r of rows) {
    if (r.status === 'active') out.active = r.n;
    else if (r.status === 'queued') out.queued = r.n;
  }
  return out;
}

export async function listDownloadedItems(): Promise<Item[]> {
  const db = await getDb();
  const rows = await db.select<ItemRow[]>(
    // Hatalı ve duraklatılmış işler de listede kalır: İndirme Yöneticisi'nin
    // Hata/Duraklatıldı şeritleri onları göstermeden yeniden denemek/devam
    // ettirmek mümkün olmazdı (yanlışlıkla düşen satır = kaybolan iş).
    `SELECT * FROM items
     WHERE deleted_at IS NULL AND (download_status IN ('done', 'active', 'queued', 'paused', 'error') OR local_path IS NOT NULL)
     ORDER BY updated_at DESC`,
  );
  return rows.map(toItem);
}

/** Kayıt künyesi için yazarlar (tek sorgu; N+1 değil). */
export async function listArticleAuthors(): Promise<Record<string, string>> {
  const db = await getDb();
  const rows = await db.select<{ item_id: string; author: string | null }[]>(
    'SELECT item_id, author FROM item_articles WHERE author IS NOT NULL',
  );
  const out: Record<string, string> = {};
  for (const r of rows) if (r.author) out[r.item_id] = r.author;
  return out;
}

// --- defter (notebook): kategori sayfalarına okunabilir derlem ---

export interface NotebookSummary {
  category_id: string;
  summary: string;
  model: string | null;
  generated_at: string;
}

export interface NotebookItemRow extends Item {
  content_text: string | null;
  content_markdown: string | null;
  images_json: string | null;
  videos_json: string | null;
  author: string | null;
  published_at: string | null;
}

export async function getCategorySummary(categoryId: string): Promise<NotebookSummary | null> {
  const db = await getDb();
  const rows = await db.select<NotebookSummary[]>(
    'SELECT category_id, summary, model, generated_at FROM notebook_summaries WHERE category_id = $1',
    [categoryId],
  );
  return rows[0] ?? null;
}

export async function saveCategorySummary(
  categoryId: string,
  summary: string,
  model: string | null,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO notebook_summaries (category_id, summary, model, generated_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT(category_id) DO UPDATE SET
       summary = excluded.summary,
       model = excluded.model,
       generated_at = excluded.generated_at`,
    [categoryId, summary, model, now()],
  );
}

/** Kategorize edilmemiş kayıtlar — defterin "Sınıflandırılmamış" sayfası kaynağı. */
export async function listItemsMissingCategory(): Promise<Item[]> {
  const db = await getDb();
  const rows = await db.select<ItemRow[]>(
    `SELECT i.* FROM items i
     WHERE i.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM item_categories ic WHERE ic.item_id = i.id)
     ORDER BY i.created_at DESC`,
  );
  return rows.map(toItem);
}

/**
 * Defter sayfa kayıtları: item alanları + makale içeriği tek sorguda
 * (sayfa başına 48 satır; N+1 okuma yerine JOIN). `q` boş değilse Türkçe
 * katlamalı arama SQL'de yapılır — sayfa süzülür, toplam da süzülmüş sayıdır.
 */
export async function listNotebookItems(
  categoryId: string | null,
  limit = 48,
  offset = 0,
  sort: 'new' | 'old' = 'new',
  q = '',
): Promise<{ rows: NotebookItemRow[]; total: number }> {
  const db = await getDb();
  const dir = sort === 'old' ? 'ASC' : 'DESC';
  // Arşivleme mantığı `listItemsPage` ile aynı: üst seçildiğinde altları da.
  const catIds = categoryId === null ? null : await resolveCategoryFilterIds(categoryId);
  const { conds, params } = buildNotebookFilter(categoryId, catIds, q);
  const filter = `WHERE ${conds.join(' AND ')}`;
  const totals = await db.select<{ count: number }[]>(
    `SELECT COUNT(*) as count FROM items i ${filter}`,
    params,
  );
  // LIMIT/OFFSET yer tutucuları BAĞLANAN parametre sayısından türetilir:
  // kategori süzmesi `EXISTS (… IN ($1..$N))`, arama da 1 yer tutucu tüketir;
  // indeksi sabit yazmak N>=2'de kategori UUID'sini (TEXT) LIMIT'e bağlar ve
  // SQLITE_MISMATCH (kod 20) verir. Yalnız alt kategorisi olan bir kategori
  // seçilince tetiklenir; N=1'de sabit indeks tesadüfen doğrudur.
  const base = params.length + 1;
  const rows = await db.select<
    (ItemRow & {
      content_text: string | null;
      content_markdown: string | null;
      images_json: string | null;
      videos_json: string | null;
      author: string | null;
      published_at: string | null;
    })[]
  >(
    `SELECT i.*, a.content_text, a.content_markdown, a.images_json, a.videos_json, a.author, a.published_at
     FROM items i
     LEFT JOIN item_articles a ON a.item_id = i.id
     ${filter}
     ORDER BY i.created_at ${dir}
     LIMIT $${base} OFFSET $${base + 1}`,
    [...params, limit, offset],
  );
  return { rows: rows.map(toNotebookRow), total: totals[0]?.count ?? 0 };
}

const toNotebookRow = (
  r: ItemRow & {
    content_text: string | null;
    content_markdown: string | null;
    images_json: string | null;
    videos_json: string | null;
    author: string | null;
    published_at: string | null;
  },
): NotebookItemRow => ({
  ...toItem(r),
  content_text: r.content_text,
  content_markdown: r.content_markdown,
  images_json: r.images_json,
  videos_json: r.videos_json,
  author: r.author,
  published_at: r.published_at,
});

/**
 * Birleştirme: tek transaction (runAtomicSafe) — junction union, scalar patch,
 * article taşıma/kaldırma, fts temizliği ve artık silme. Kapı: K organizasyon.
 */
export async function mergeItems(
  targetId: string,
  victimIds: string[],
  patch: {
    note: string;
    favorite: boolean;
    title: string | null;
    thumbnail: string | null;
    created_at: string;
  },
): Promise<void> {
  if (victimIds.length === 0) return;
  const db = await getDb();
  /* Tek parametreli blob gövde: values cümle başına sırayla bağlanır
     (plugin-sql ölçülmüş davranış) ve her cümle aynı blob'u görür. */
  const { body, values } = buildMergeBlob(
    {
      target: targetId,
      note: patch.note,
      favorite: patch.favorite,
      title: patch.title,
      thumbnail: patch.thumbnail,
      created_at: patch.created_at,
      updated_at: now(),
    },
    victimIds,
  );
  await runAtomicSafe(db, body, values);
  invalidateVectorIndex();
}

// --- Dönüşüm geçmişi (migration 10) -----------------------------------------

export interface NewConversionJob {
  id: string;
  inputPath: string;
  outputPaths: string[];
  target: string;
  sourceKind: string;
  status: 'done' | 'error' | 'cancelled';
  error?: string | null;
  sizeBytes?: number | null;
  /** İş türü; verilmezse eski çağıranlar için dönüştürme sayılır. */
  kind?: string;
  /** Çok girdili işlerde tam kaynak listesi. */
  inputs?: string[];
  settings?: Record<string, unknown>;
  durationMs?: number | null;
}

type ConversionJobDbRow = Omit<ConversionJobRow, 'output_paths' | 'inputs' | 'settings'> & {
  output_paths_json: string;
  inputs_json: string;
  settings_json: string;
};

export async function recordConversionJob(job: NewConversionJob): Promise<void> {
  const db = await getDb();
  const timestamp = now();
  const inputs =
    job.inputs?.filter((path) => path.trim().length > 0) ??
    (job.inputPath.trim() ? [job.inputPath] : []);
  await db.execute(
    `INSERT OR REPLACE INTO conversion_jobs
      (id, input_path, output_paths_json, target, source_kind, status, error_message, size_bytes,
       created_at, finished_at, job_kind, inputs_json, settings_json, duration_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      job.id,
      job.inputPath,
      JSON.stringify(job.outputPaths),
      job.target,
      job.sourceKind,
      job.status,
      job.error ?? null,
      job.sizeBytes ?? null,
      timestamp,
      timestamp,
      job.kind ?? 'convert',
      JSON.stringify(inputs),
      JSON.stringify(job.settings ?? {}),
      job.durationMs ?? null,
    ],
  );
}

export async function listConversionHistory(
  limit = 50,
  kinds?: string[],
): Promise<ConversionJobRow[]> {
  const db = await getDb();
  const filter = historyKindFilter(kinds, 2);
  const rows = await db.select<ConversionJobDbRow[]>(
    `SELECT id, input_path, output_paths_json, target, source_kind, status,
            error_message, size_bytes, created_at, finished_at,
            job_kind, inputs_json, settings_json, duration_ms
       FROM conversion_jobs${filter.clause}
      ORDER BY created_at DESC
      LIMIT $1`,
    [Math.max(1, Math.min(200, Math.floor(limit))), ...filter.params],
  );
  return rows.map((row) => {
    const output_paths = parseJobStringArray(row.output_paths_json);
    const inputs = parseJobStringArray(row.inputs_json);
    return {
      ...row,
      output_paths,
      inputs: inputs.length > 0 ? inputs : row.input_path ? [row.input_path] : [],
      settings: parseJobSettings(row.settings_json),
    };
  });
}

export async function clearConversionHistory(kinds?: string[]): Promise<void> {
  const db = await getDb();
  const filter = historyKindFilter(kinds, 1);
  await db.execute(`DELETE FROM conversion_jobs${filter.clause}`, filter.params);
}
