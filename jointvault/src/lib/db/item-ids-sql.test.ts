import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import { buildItemConditions, listItemIdsSql, planIdChunks } from './items-sql';

/*
 * "Tüm filtrelenmiş sonucu seç" sorgusu GERÇEK SQLite üzerinde.
 *
 * 1000+ kayıt bütçesi: kimlikler sınırsız dönebilir (satır nesneleri ASLA);
 * liste `listItemsPage` ile aynı süzme üretimini paylaşır (buildItemConditions).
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

/** 120 kayıt: 100 youtube (biri çöpte), 20 diğer; + büyük ölçek seti. */
const seed = (): void => {
  db.exec('DELETE FROM items');
  for (let i = 0; i < 100; i++) {
    const deleted = i === 0 ? '2026-02-01T00:00:00.000Z' : null;
    db.prepare(
      'INSERT INTO items (id, url, title, platform, search_text, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(`y${i}`, `https://y/${i}`, `Y${i}`, 'youtube', `video ${i}`, '2026-01-01', '2026-01-01', deleted);
  }
  for (let i = 0; i < 20; i++) {
    insItem.run(`o${i}`, `https://o/${i}`, `O${i}`, 'x', `diger ${i}`, '2026-01-01', '2026-01-01');
  }
};

const listIds = (filters: Parameters<typeof buildItemConditions>[0]): string[] => {
  const { sql, params } = listItemIdsSql(filters, null);
  const rows = db.prepare(sql).all(...(params as (string | number)[])) as { id: string }[];
  return rows.map((r) => r.id);
};

describe('planIdChunks — toplu IN yollarının değişken bütçesi', () => {
  /* Repo sözleşmesi: SQLite bağlı değişken sınırı 999'dur (bkz. importVault,
     saveItemChunks). "Tüm filtrelenmiş sonucu seç" 1000+ kimlikle bu yolları
     besler; her parça sınıra sığmalı. */
  it('400 sınıra göre parçalar; hiçbir parça sınırı aşmaz, sıra korunur', () => {
    expect(planIdChunks([])).toEqual([]);
    expect(planIdChunks(['a'])).toEqual([['a']]);
    const ids400 = Array.from({ length: 400 }, (_, i) => `i${i}`);
    expect(planIdChunks(ids400)).toEqual([ids400]);
    expect(planIdChunks([...ids400, 'x'])).toEqual([ids400, ['x']]);
    const ids1300 = Array.from({ length: 1300 }, (_, i) => `i${i}`);
    const chunks = planIdChunks(ids1300);
    expect(chunks).toHaveLength(4); // 400 + 400 + 400 + 100
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(400);
    expect(chunks.flat()).toEqual(ids1300);
  });
});

describe('listItemIds SQL — tüm filtrelenmiş sonuç', () => {
  beforeEach(seed);

  it('filtreye uyan tüm kimlikleri sayfa sınırı olmadan döndürür', () => {
    // 100 youtube kaydından 1'i çöpte: 99 kimlik, LIMIT yok.
    const ids = listIds({ platform: 'youtube' });
    expect(ids).toHaveLength(99);
    expect(ids).not.toContain('y0');
    expect(ids).toContain('y99');
  });

  it('süzme yoksa silinmemiş her kaydın kimliğini döndürür', () => {
    expect(listIds({})).toHaveLength(119);
  });

  it('1000+ kayıtta 2 saniyenin altında çalışır (bütçe kapısı)', () => {
    for (let i = 0; i < 1200; i++) {
      insItem.run(
        `big${i}`,
        `https://big/${i}`,
        `B${i}`,
        'youtube',
        `buyuk ${i}`,
        '2026-01-02',
        '2026-01-02',
      );
    }
    const started = performance.now();
    const ids = listIds({ platform: 'youtube' });
    const elapsed = performance.now() - started;
    // Kapı: 2 sn (plan hedefi). Ölçüm rapora yazılır; IPC eklenince birkaç ms daha olur.
    console.info(`[bench] listItemIds — 1299 kimlik: ${elapsed.toFixed(1)} ms`);
    expect(ids).toHaveLength(1299); // 99 + 1200
    expect(elapsed).toBeLessThan(2000);
  });
});
