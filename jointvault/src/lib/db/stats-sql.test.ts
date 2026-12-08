import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import {
  VAULT_STATS_ADDED_DAYS_SQL,
  VAULT_STATS_DOWNLOADED_DAYS_SQL,
  VAULT_STATS_TOTALS_SQL,
} from './items-sql';

/*
 * İstatistik SQL'i GERÇEK SQLite üzerinde: silinmiş kayıt hiçbir sayıya
 * girmez, indirme sağlığı `paused` sayar, gün serileri yalnız aralığı verir.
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
  db.exec('DELETE FROM item_chunks_fts; DELETE FROM item_categories; DELETE FROM categories; DELETE FROM item_tags; DELETE FROM tags; DELETE FROM collections; DELETE FROM items;');
  const ins = db.prepare(
    'INSERT INTO items (id, url, platform, download_status, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  ins.run('i1', 'https://a', 'youtube', 'done', '2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z', null);
  ins.run('i2', 'https://b', 'x', 'paused', '2026-11-20T10:00:00.000Z', '2026-11-21T10:00:00.000Z', null);
  ins.run('i3', 'https://c', 'other', 'error', '2026-11-01T10:00:00.000Z', '2026-11-02T10:00:00.000Z', null);
  ins.run('i4', 'https://d', 'youtube', 'done', '2026-12-03T10:00:00.000Z', '2026-12-03T10:00:00.000Z', '2026-12-04T10:00:00.000Z');
});

describe('istatistik SQL', () => {
  it('toplam paused sayar, silinmişi dışlar', () => {
    const totals = db.prepare(VAULT_STATS_TOTALS_SQL).get() as {
      total: number;
      paused: number;
      downloaded: number;
      failed: number;
    };
    expect(totals.total).toBe(3);
    expect(totals.paused).toBe(1);
    expect(totals.downloaded).toBe(1);
    expect(totals.failed).toBe(1);
  });

  it('eklenen gün serisi silinmişi ve kesim öncesini dışlar', () => {
    const rows = db.prepare(VAULT_STATS_ADDED_DAYS_SQL).all({
      $1: '2026-11-15T00:00:00.000Z',
    }) as { day: string; value: number }[];
    expect(rows.sort((a, b) => (a.day < b.day ? -1 : 1))).toEqual([
      { day: '2026-11-20', value: 1 },
      { day: '2026-12-01', value: 1 },
    ]);
  });

  it('indirilen gün serisi yalnız tamamlanmış, silinmemiş kayıtları sayar', () => {
    const rows = db.prepare(VAULT_STATS_DOWNLOADED_DAYS_SQL).all({
      $1: '2026-11-15T00:00:00.000Z',
    }) as { day: string; value: number }[];
    expect(rows).toEqual([{ day: '2026-12-02', value: 1 }]);
  });
});
