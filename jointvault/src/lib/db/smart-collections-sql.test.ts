import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import { LIST_COLLECTIONS_SQL, moveCollectionPositionSql } from './collection-sql';
import {
  DELETE_SMART_COLLECTION_SQL,
  INSERT_SMART_COLLECTION_SQL,
  LIST_SMART_COLLECTIONS_SQL,
  RENAME_SMART_COLLECTION_SQL,
} from './smart-collections-sql';

/*
 * Koleksiyon sırası ve akıllı koleksiyon CRUD'u GERÇEK SQLite üzerinde.
 * Bozuk filter_json satırı listeden düşmez; çözme kararı saf `smart-filter`
 * katmanınındır, SQL onu olduğu gibi taşır.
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

beforeEach(() => {
  db.exec('DELETE FROM smart_collections; DELETE FROM collections; DELETE FROM items;');
});

const insertCollection = (id: string, position: number, createdAt: string): void => {
  db.prepare(
    'INSERT INTO collections (id, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, id, position, createdAt, createdAt);
};

describe('koleksiyon sırası SQL', () => {
  it('position artan, eşitlikte en yeni önce listeler', () => {
    insertCollection('c1', 0, '2026-01-01');
    insertCollection('c2', 0, '2026-03-01');
    insertCollection('c3', 1, '2026-02-01');

    const rows = db.prepare(LIST_COLLECTIONS_SQL).all() as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual(['c2', 'c1', 'c3']);
  });

  it('taşıma tek satırın position ve updated_at değerini yazar', () => {
    insertCollection('c1', 0, '2026-01-01');
    db.prepare(moveCollectionPositionSql(0)).run({ $1: 2, $2: '2026-05-01', $3: 'c1' });
    const row = db.prepare('SELECT position, updated_at FROM collections WHERE id = ?').get('c1');
    expect(row).toEqual({ position: 2, updated_at: '2026-05-01' });
  });

  it('kapak kaydı silinince cover_item_id NULL olur (ON DELETE SET NULL)', () => {
    db.exec(
      "INSERT INTO items (id, url, platform, created_at, updated_at) VALUES ('i1','https://a','x','2026-01-01','2026-01-01')",
    );
    db.prepare(
      "INSERT INTO collections (id, name, cover_item_id, position, created_at, updated_at) VALUES ('c1','Kapak','i1',0,'2026-01-01','2026-01-01')",
    ).run();

    db.exec("DELETE FROM items WHERE id = 'i1'");

    const row = db.prepare('SELECT cover_item_id FROM collections WHERE id = ?').get('c1');
    expect(row).toEqual({ cover_item_id: null });
  });
});

describe('akıllı koleksiyon SQL', () => {
  const insert = (id: string, filterJson: string, createdAt: string): void => {
    db.prepare(INSERT_SMART_COLLECTION_SQL).run({
      $1: id,
      $2: id,
      $3: filterJson,
      $4: createdAt,
      $5: createdAt,
    });
  };

  it('ekler ve en yeni önce listeler', () => {
    insert('s-old', '{"version":1,"filters":{"sort":"new"}}', '2026-01-01');
    insert('s-new', '{"version":1,"filters":{"platform":"x","sort":"old"}}', '2026-02-01');

    const rows = db.prepare(LIST_SMART_COLLECTIONS_SQL).all() as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual(['s-new', 's-old']);
  });

  it('bozuk filter_json satırı listede kalır (çözme ayrı katman)', () => {
    insert('s-bad', '{bozuk', '2026-01-01');
    const rows = db.prepare(LIST_SMART_COLLECTIONS_SQL).all() as { filter_json: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.filter_json).toBe('{bozuk');
  });

  it('rename ve delete çalışır', () => {
    insert('s1', '{"version":1,"filters":{"sort":"new"}}', '2026-01-01');
    db.prepare(RENAME_SMART_COLLECTION_SQL).run({ $1: 'Yeni ad', $2: '2026-03-01', $3: 's1' });
    const renamed = db.prepare('SELECT name FROM smart_collections WHERE id = ?').get('s1');
    expect(renamed).toEqual({ name: 'Yeni ad' });

    db.prepare(DELETE_SMART_COLLECTION_SQL).run({ $1: 's1' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM smart_collections').get()).toEqual({ n: 0 });
  });
});
