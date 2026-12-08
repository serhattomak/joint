import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import {
  SOFT_DELETE_ITEM_SQL,
  TRASH_PAGE_SQL,
  assignCategoryItemsSql,
  buildItemConditions,
  listItemIdsSql,
  normalizeItemSql,
  restoreItemsSql,
  softDeleteItemsSql,
} from './items-sql';
import { depthOf } from '../taxonomy-tree';
import { categoryPathOf, planCategoryNormalization } from '../category-depth';
import type { Category } from './types';

/*
 * Faz P0-1 kabul senaryoları — GUI burada açılamadığı için her elle senaryo,
 * ÜRETİM SQL metinleriyle (items-sql.ts) gerçek SQLite üzerinde koşulur.
 * Hangi adımın neyle doğrulandığı faz raporunda (REPORT.md) ayrıca yazılıdır.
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
let insItem: ReturnType<DatabaseSync['prepare']>;
beforeAll(async () => {
  db = new DatabaseSync(':memory:');
  await runMigrations(executor(db));
  insItem = db.prepare(
    'INSERT INTO items (id, url, title, platform, search_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
});

/** Karışık platformlu arşiv: youtube ve x kayıtları. */
const seed = (n = 25): void => {
  db.exec('DELETE FROM item_categories; DELETE FROM categories; DELETE FROM items;');
  for (let i = 0; i < n; i++) {
    insItem.run(`i${i}`, `https://x/${i}`, `K${i}`, i % 2 === 0 ? 'youtube' : 'x', `kayit ${i}`, '2026-01-01', '2026-01-01');
  }
};

const archiveIds = (): string[] =>
  (
    db
      .prepare(`SELECT i.id FROM items i WHERE ${buildItemConditions({}, null).conds.join(' AND ')}`)
      .all() as { id: string }[]
  ).map((r) => r.id);

const trashIds = (): string[] =>
  (db.prepare(TRASH_PAGE_SQL).all({ $1: 1000, $2: 0 }) as { id: string }[]).map((r) => r.id);

/**
 * Çok deyimli üretim SQL'i node:sqlite'te deyim deyim koşulur (üretim tarafında
 * tauri eklentisi aynı metni tek çağrıda çalıştırır; bkz. atomic.ts ölçümü).
 * node:sqlite katıdır: deyim, KENDİSİNDE olmayan isimli parametreyi reddeder;
 * her deyime yalnız o deyimin kullandığı $N tuşları bağlanır.
 */
const execStatements = (sql: string, params: Record<string, string | number | null>): void => {
  for (const stmt of sql.split(';')) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    const subset: Record<string, string | number | null> = {};
    for (const key of new Set(trimmed.match(/\$\d+/g) ?? [])) {
      if (key in params) subset[key] = params[key];
    }
    db.prepare(trimmed).run(subset);
  }
};

const bindAll = (sql: (i: number) => string, n: number, first: string, rest: string[]): void => {
  const params: Record<string, string | number | null> = { $1: first };
  rest.forEach((id, i) => {
    params[`$${i + 2}`] = id;
  });
  execStatements(sql(n), params);
};

describe('P0-1 kabul senaryoları (üretim SQL ile uçtan uca)', () => {
  beforeEach(() => seed());

  it('1 · kaydı sil → çöpte görün → geri al → arşivde', () => {
    // Sil (tekil yol, removeItem'in SQL'i):
    db.prepare(SOFT_DELETE_ITEM_SQL).run({ $1: '2026-12-01T10:00:00.000Z', $2: 'i1' });
    expect(archiveIds()).not.toContain('i1');
    expect(trashIds()).toContain('i1');
    // Geri al (restoreItems):
    db.prepare(restoreItemsSql(1)).run({ $1: '2026-12-01T11:00:00.000Z', $2: 'i1' });
    expect(archiveIds()).toContain('i1');
    expect(trashIds()).not.toContain('i1');
  });

  it('2 · 20 kaydı toplu sil → tek geri al → 20’si döner', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `i${i}`);
    bindAll(softDeleteItemsSql, 20, '2026-12-01T10:00:00.000Z', twenty);
    expect(trashIds()).toHaveLength(20);
    bindAll(restoreItemsSql, 20, '2026-12-01T11:00:00.000Z', twenty);
    expect(trashIds()).toHaveLength(0);
    expect(archiveIds()).toHaveLength(25);
  });

  it('3 · platform filtresi + "tüm sonucu seç" + toplu KATEGORİ ATA: sayfa dışındakiler de atanır', () => {
    // Filtrelenmiş tüm sonuç (listItemIds): youtube kayıtları = 13 (i0, i2, …).
    const { sql, params } = listItemIdsSql({ platform: 'youtube' }, null);
    const ids = (db.prepare(sql).all(...(params as (string | number)[])) as { id: string }[]).map(
      (r) => r.id,
    );
    expect(ids).toHaveLength(13);
    expect(ids).not.toContain('i1'); // i1 x platformudur

    db.exec("INSERT INTO categories (id, name) VALUES ('cat-video','Video')");
    // Toplu atama (setCategoryForItems): 13 kimliğin hepsi, tek transaction.
    bindAll(assignCategoryItemsSql, ids.length, 'cat-video', ids);
    const assigned = db
      .prepare(
        "SELECT COUNT(*) AS n FROM item_categories WHERE category_id = 'cat-video'",
      )
      .get() as { n: number };
    expect(assigned.n).toBe(13);
    // Atama TEK: hiçbir kayıtta ikinci bağ yok.
    const multi = db
      .prepare('SELECT COUNT(*) AS n FROM (SELECT item_id FROM item_categories GROUP BY item_id HAVING COUNT(*) > 1)')
      .get() as { n: number };
    expect(multi.n).toBe(0);
  });

  it('4 · eski çoklu kategorili kayıt → normalizasyon → tek (en derin) kategori', () => {
    seed(1);
    db.exec("INSERT INTO categories (id, name, parent_id) VALUES ('yemek','Yemek',NULL)");
    db.exec("INSERT INTO categories (id, name, parent_id) VALUES ('tatli','Tatlı','yemek')")
    db.exec("INSERT INTO categories (id, name, parent_id) VALUES ('sutlu','Sütlü Tatlı','tatli')");
    // Bozuk eski veri: aynı kayıt üç kategoride birden.
    for (const cat of ['yemek', 'tatli', 'sutlu']) {
      db.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)').run('i0', cat);
    }

    // Normalizasyon: plan + üretim SQL bloğu (initDb yolu).
    const cats = db.prepare('SELECT * FROM categories').all() as unknown as Category[];
    const rows = db
      .prepare('SELECT item_id, category_id FROM item_categories')
      .all() as { item_id: string; category_id: string }[];
    const plan = planCategoryNormalization(
      rows.map((r) => ({ itemId: r.item_id, categoryId: r.category_id })),
      (id) => depthOf(cats, id),
      (id) => cats.find((c) => c.id === id)?.name ?? id,
    );
    expect(plan.changed).toEqual([{ itemId: 'i0', categoryId: 'sutlu' }]);

    const values: (string | number | null)[] = [];
    for (const target of plan.changed) {
      values.push(target.itemId, target.categoryId);
      // Yer tutucular sıralı: $1 kimlik, $2 kategori (tek değişen kayıt).
      execStatements(normalizeItemSql(1), { $1: values[0], $2: values[1] });
    }
    const links = db
      .prepare('SELECT category_id FROM item_categories WHERE item_id = ?')
      .all('i0') as { category_id: string }[];
    expect(links).toEqual([{ category_id: 'sutlu' }]);
    expect(categoryPathOf(cats, 'sutlu')).toBe('Yemek › Tatlı › Sütlü Tatlı');

    // İkinci geçiş: değişecek şey kalmaz (idempotent açılış).
    const rows2 = db
      .prepare('SELECT item_id, category_id FROM item_categories')
      .all() as { item_id: string; category_id: string }[];
    const plan2 = planCategoryNormalization(
      rows2.map((r) => ({ itemId: r.item_id, categoryId: r.category_id })),
      (id) => depthOf(cats, id),
      (id) => cats.find((c) => c.id === id)?.name ?? id,
    );
    expect(plan2.changed).toEqual([]);
  });
});

describe('çöp sızıntı guard’ı (Review Focus)', () => {
  beforeEach(() => seed(5));

  it('çöp sayfasındaki kayıt kategori sayımına sızamaz', () => {
    db.exec("INSERT INTO categories (id, name) VALUES ('c1','C')");
    db.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)').run('i0', 'c1');
    db.prepare(SOFT_DELETE_ITEM_SQL).run({ $1: '2026-12-01', $2: 'i0' });

    // Sayım sorgusu (listCategoriesWithCounts): kayıt üzerinden, silinmişi düşürür.
    const counts = db
      .prepare(
        'SELECT ic.category_id, COUNT(*) as count FROM item_categories ic JOIN items i ON i.id = ic.item_id AND i.deleted_at IS NULL GROUP BY ic.category_id',
      )
      .all() as { category_id: string; count: number }[];
    expect(counts).toEqual([]);
    // Kategori silinince çöp kaydın bağı CASCADE ile düşer — kalıcı delik kalmaz.
    db.exec("DELETE FROM categories WHERE id = 'c1'");
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM item_categories').get() as { n: number }).n,
    ).toBe(0);
  });
});
