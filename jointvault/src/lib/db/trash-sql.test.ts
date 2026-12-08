import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import {
  EMPTY_TRASH_SQL,
  PURGE_ITEM_SQL,
  SEARCH_ITEMS_SQL,
  SOFT_DELETE_ITEM_SQL,
  TRASH_COUNT_SQL,
  TRASH_PAGE_SQL,
  VAULT_STATS_CATEGORIES_SQL,
  VAULT_STATS_COLLECTIONS_SQL,
  VAULT_STATS_PLATFORMS_SQL,
  VAULT_STATS_TAGS_SQL,
  VAULT_STATS_TOTALS_SQL,
  buildItemConditions,
  restoreItemsSql,
  softDeleteItemsSql,
} from './items-sql';

/*
 * Çöp kutusu SQL'i GERÇEK SQLite üzerinde (bkz. category-filter-sql.test.ts).
 *
 * client.ts Tauri eklentisine bağlı olduğundan Node'da import edilemez; sorgu
 * metinlerinin tek kaynağı saf `items-sql.ts` modülüdür. Bu test o metinleri
 * birebir çalıştırır: "silinmiş kayıt normal sorguya sızar" hatası burada
 * patlamalı, kullanıcı arşivinde değil.
 */

const executor = (db: DatabaseSync): MigrationExecutor => ({
  currentVersion: async () => {
    const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    return row?.user_version ?? 0;
  },
  execute: async (sql) => {
    db.exec(sql);
  },
  setVersion: async (version) => {
    db.exec(`PRAGMA user_version = ${version}`);
  },
});

let db: DatabaseSync;
beforeAll(async () => {
  db = new DatabaseSync(':memory:');
  await runMigrations(executor(db));
});

/** i1 (arşivde, favori), i3 (arşivde, youtube), i2+i4 (çöpte, i4 daha yeni). */
const seed = (): void => {
  db.exec('DELETE FROM item_chunks_fts; DELETE FROM item_categories; DELETE FROM categories; DELETE FROM item_tags; DELETE FROM tags; DELETE FROM collections; DELETE FROM items;');
  const ins = db.prepare(
    'INSERT INTO items (id, url, title, platform, search_text, favorite, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  ins.run('i1', 'https://a', 'Pizza tarifi', 'x', 'pizza tarifi', 1, '2026-01-01', '2026-01-01', null);
  ins.run('i3', 'https://c', 'Yeni kayıt', 'youtube', 'yeni kayit', 0, '2026-01-03', '2026-01-03', null);
  ins.run('i2', 'https://b', 'Eski kayıt', 'youtube', 'eski kayit', 0, '2026-01-02', '2026-01-02', '2026-02-01T10:00:00.000Z');
  ins.run('i4', 'https://d', 'Daha yeni çöp', 'x', 'daha yeni cop', 0, '2026-01-04', '2026-01-04', '2026-03-01T10:00:00.000Z');
  // Yalnız çöpteki kayda bağlı taksonomi: dağılım sayımları onu DÜŞÜRMELİ.
  db.exec("INSERT INTO tags (id, name) VALUES ('t1','SadeceCop')");
  db.exec("INSERT INTO item_tags (item_id, tag_id) VALUES ('i2','t1')");
  db.exec("INSERT INTO categories (id, name) VALUES ('c1','SadeceCopKategori')");
  db.exec("INSERT INTO item_categories (item_id, category_id) VALUES ('i2','c1')");
  db.exec("INSERT INTO item_chunks_fts (chunk_id, item_id, chunk_text) VALUES ('k1','i2','eski metin')");
};

const idsViaConditions = (filters: Parameters<typeof buildItemConditions>[0]): string[] => {
  const { conds, params } = buildItemConditions(filters, null);
  const rows = db
    .prepare(`SELECT i.id FROM items i WHERE ${conds.join(' AND ')}`)
    .all(...(params as (string | number)[])) as { id: string }[];
  return rows.map((r) => r.id).sort();
};

/**
 * node:sqlite `prepare()` tek deyim derler; çok deyimli üretim SQL'ini
 * deyim deyim koşarız. Üretim tarafında tauri eklentisi aynı metni tek
 * çağrıda çalıştırır (bkz. atomic.ts'teki ölçüm: BEGIN; ...; COMMIT;).
 */
const execStatements = (sql: string, params: Record<string, string>): void => {
  for (const stmt of sql.split(';')) {
    const trimmed = stmt.trim();
    if (trimmed) db.prepare(trimmed).run(params);
  }
};

describe('çöp SQL — normal okuma yolları silinmişi görmez', () => {
  beforeEach(seed);

  it('liste süzmesi (buildItemConditions) silinmişi dışlar', () => {
    expect(idsViaConditions({})).toEqual(['i1', 'i3']);
  });

  it('platform filtresi, eşleşen silinmiş kaydı yine dışlar', () => {
    // i2 youtube'dur ama çöptedir: filtre yalnız i3'ü görmeli.
    expect(idsViaConditions({ platform: 'youtube' })).toEqual(['i3']);
  });

  it('arama (SEARCH_ITEMS_SQL) silinmişi döndürmez', () => {
    const rows = db.prepare(SEARCH_ITEMS_SQL).all({ $1: '%kayit%', $2: 10 }) as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual(['i3']);
  });

  it('istatistik toplamı (VAULT_STATS_TOTALS_SQL) silinmişi saymaz', () => {
    const totals = db.prepare(VAULT_STATS_TOTALS_SQL).get() as { total: number; favorites: number };
    expect(totals.total).toBe(2);
    expect(totals.favorites).toBe(1);
  });

  it('koleksiyon/kategori/etiket dağılımları silinmişi saymaz', () => {
    expect(db.prepare(VAULT_STATS_COLLECTIONS_SQL).all()).toEqual([]);
    expect(db.prepare(VAULT_STATS_CATEGORIES_SQL).all()).toEqual([]);
    expect(db.prepare(VAULT_STATS_TAGS_SQL).all()).toEqual([]);
    const platforms = db.prepare(VAULT_STATS_PLATFORMS_SQL).all() as { name: string; value: number }[];
    expect(platforms.find((p) => p.name === 'youtube')?.value).toBe(1);
  });
});

describe('çöp SQL — yumuşak silme (removeItem/removeItems)', () => {
  beforeEach(seed);

  it('softDeleteItemsSql satırı silmez, deleted_at yazar', () => {
    db.prepare(softDeleteItemsSql(1)).run({ $1: '2026-05-01', $2: 'i1' });

    // Satır fiziksel olarak duruyor (çöpe taşındı, silinmedi):
    const row = db.prepare('SELECT COUNT(*) AS n FROM items WHERE id = ?').get('i1') as { n: number };
    expect(row.n).toBe(1);
    // Normal liste artık görmüyor; çöp sayfası görüyor:
    expect(idsViaConditions({})).toEqual(['i3']);
    expect((db.prepare(TRASH_COUNT_SQL).get() as { count: number }).count).toBe(3);
  });

  it('ikinci silme çağrısı hatasızdır ve İLK deleted_at değerini korur', () => {
    db.prepare(SOFT_DELETE_ITEM_SQL).run({ $1: '2026-05-01', $2: 'i1' });
    db.prepare(SOFT_DELETE_ITEM_SQL).run({ $1: '2026-06-01', $2: 'i1' });

    const row = db.prepare('SELECT deleted_at FROM items WHERE id = ?').get('i1') as {
      deleted_at: string;
    };
    expect(row.deleted_at).toBe('2026-05-01');
  });

  it('purgeItem yalnız ÇÖPTEKİ kaydı kalıcı silebilir', () => {
    // i1 arşivde: kalıcı silme reddedilmeli (güvenlik guard'ı).
    execStatements(PURGE_ITEM_SQL, { $1: 'i1' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM items WHERE id = ?').get('i1') as { n: number }).n).toBe(1);

    // i2 çöpte: kalıcı silme çalışır, FTS kalıntısı da temizlenir.
    execStatements(PURGE_ITEM_SQL, { $1: 'i2' });
    expect((db.prepare('SELECT COUNT(*) AS n FROM items WHERE id = ?').get('i2') as { n: number }).n).toBe(0);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM item_chunks_fts WHERE item_id = ?').get('i2') as { n: number }).n,
    ).toBe(0);
  });
});

describe('çöp SQL — çöp sayfası', () => {
  beforeEach(seed);

  it('TRASH_PAGE_SQL yalnız silinmişi, en yeni önce döndürür', () => {
    const rows = db.prepare(TRASH_PAGE_SQL).all({ $1: 100, $2: 0 }) as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual(['i4', 'i2']);
    const count = db.prepare(TRASH_COUNT_SQL).get() as { count: number };
    expect(count.count).toBe(2);
  });

  it('restoreItemsSql kaydı arşive geri getirir', () => {
    db.prepare(restoreItemsSql(1)).run({ $1: '2026-04-01', $2: 'i2' });
    expect(idsViaConditions({})).toEqual(['i1', 'i2', 'i3']);
    const trash = db.prepare(TRASH_COUNT_SQL).get() as { count: number };
    expect(trash.count).toBe(1);
  });

  it('EMPTY_TRASH_SQL çöptekini ve FTS satırını fiziksel siler, arşivdekine dokunmaz', () => {
    db.exec(EMPTY_TRASH_SQL);
    expect((db.prepare('SELECT COUNT(*) AS n FROM items').get() as { n: number }).n).toBe(2);
    expect((db.prepare(TRASH_COUNT_SQL).get() as { count: number }).count).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM item_chunks_fts').get() as { n: number }).n).toBe(0);
    expect(idsViaConditions({})).toEqual(['i1', 'i3']);
  });
});
