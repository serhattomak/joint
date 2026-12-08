import { DatabaseSync } from 'node:sqlite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, type MigrationExecutor } from './migrations';
import { DELETE_CHAT_MESSAGE_SQL, DELETE_CHAT_MESSAGES_AFTER_SQL } from './chat-sql';

/*
 * Sohbet mesajı silme SQL'i GERÇEK SQLite üzerinde (bkz. trash-sql.test.ts):
 * mesaj ve FTS satırı birlikte gider. `created_at` eşitliğinde sıra `rowid` ile
 * kesinleşir; aksi hâlde aynı milisaniyede yazılan ikinci mesaj "sonra"daki
 * silmeden kaçardı.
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

const seed = (): void => {
  db.exec(
    'DELETE FROM ai_chat_messages_fts; DELETE FROM ai_chat_messages; DELETE FROM ai_chat_sessions;',
  );
  db.exec(
    "INSERT INTO ai_chat_sessions (id, title, pinned, created_at, updated_at) VALUES ('s1', 'Sohbet', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
  );
  const ins = db.prepare(
    'INSERT INTO ai_chat_messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  // Aynı created_at: silme sırası rowid ile belirlenmeli.
  ins.run('m1', 's1', 'user', 'ilk mesaj', '2026-01-01T00:00:00.000Z');
  ins.run('m2', 's1', 'assistant', 'ikinci mesaj', '2026-01-01T00:00:00.000Z');
  const fts = db.prepare(
    'INSERT INTO ai_chat_messages_fts (message_id, session_id, content) VALUES (?, ?, ?)',
  );
  fts.run('m1', 's1', 'ilk mesaj');
  fts.run('m2', 's1', 'ikinci mesaj');
};

/** node:sqlite `prepare()` tek deyim derler; üretim metni tek çağrıda koşar. */
const execStatements = (sql: string, params: Record<string, string>): void => {
  for (const stmt of sql.split(';')) {
    const trimmed = stmt.trim();
    if (trimmed) db.prepare(trimmed).run(params);
  }
};

const messageIds = (): string[] =>
  (db.prepare('SELECT id FROM ai_chat_messages ORDER BY rowid').all() as { id: string }[]).map(
    (r) => r.id,
  );

const ftsMessageIds = (): string[] =>
  (
    db.prepare('SELECT message_id FROM ai_chat_messages_fts ORDER BY rowid').all() as {
      message_id: string;
    }[]
  ).map((r) => r.message_id);

describe('sohbet mesajı silme SQL', () => {
  beforeEach(seed);

  it('deleteChatMessage yalnız o mesajı ve FTS satırını siler', () => {
    execStatements(DELETE_CHAT_MESSAGE_SQL, { $1: 'm1' });

    expect(messageIds()).toEqual(['m2']);
    expect(ftsMessageIds()).toEqual(['m2']);
  });

  it('deleteChatMessagesAfter, eşit created_at olsa da sonraki mesajları siler', () => {
    execStatements(DELETE_CHAT_MESSAGES_AFTER_SQL, { $1: 's1', $2: 'm1' });

    expect(messageIds()).toEqual(['m1']);
    expect(ftsMessageIds()).toEqual(['m1']);
  });

  it('başka oturumun mesajına dokunmaz', () => {
    db.exec(
      "INSERT INTO ai_chat_sessions (id, title, pinned, created_at, updated_at) VALUES ('s2', 'Diğer', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
    );
    db.exec(
      "INSERT INTO ai_chat_messages (id, session_id, role, content, created_at) VALUES ('m3', 's2', 'user', 'başka', '2026-01-01T00:00:00.000Z')",
    );

    execStatements(DELETE_CHAT_MESSAGES_AFTER_SQL, { $1: 's1', $2: 'm1' });

    expect(messageIds()).toEqual(['m1', 'm3']);
  });
});
