/*
 * Şema göçleri (migrations).
 *
 * Öncesinde yalnızca `CREATE TABLE IF NOT EXISTS` vardı ve yeni kolonlar elle
 * `ALTER TABLE` ile ekleniyordu; "hangi sürümdeyim" diye bir kavram yoktu.
 * Sonuç: bir sonraki kolon eklemesi unutulursa **sessizce** uygulanmazdı —
 * hata da vermezdi.
 *
 * Artık her değişiklik numaralı bir göçtür ve `PRAGMA user_version` hangi
 * göçlerin uygulandığını söyler. Göçler YALNIZCA İLERİ yöndedir; geri dönüş
 * yedekten yapılır.
 *
 * Eski (sürümsüz) veritabanları şemayı zaten taşır: göç 1 idempotenttir,
 * göç 2-3 ise `duplicate column name` hatasını bilerek yok sayar. Böylece
 * mevcut arşivler veri kaybetmeden sürümlenir.
 */
import { describeError } from '../errors';
import schemaSql from './schema.sql?raw';
import { splitSqlStatements } from './sql-split';

export interface Migration {
  version: number;
  description: string;
  /** Sırayla çalıştırılacak ifadeler. */
  statements: string[];
  /** Bu göçte yok sayılabilecek hata deseni (ör. eski arşivde kolon zaten var). */
  ignore?: RegExp;
}

export interface MigrationExecutor {
  currentVersion: () => Promise<number>;
  execute: (sql: string) => Promise<void>;
  setVersion: (version: number) => Promise<void>;
}

export interface MigrationResult {
  from: number;
  to: number;
  applied: number[];
}

export const MIGRATIONS: Migration[] = [
  { version: 1, description: 'temel şema', statements: splitSqlStatements(schemaSql) },
  {
    version: 2,
    description: 'indirme durumu kolonları',
    statements: [
      'ALTER TABLE items ADD COLUMN local_path TEXT',
      "ALTER TABLE items ADD COLUMN download_status TEXT NOT NULL DEFAULT 'none'",
      'ALTER TABLE items ADD COLUMN download_error TEXT',
    ],
    ignore: /duplicate column name/i,
  },
  {
    version: 3,
    description: 'dönüştürülmüş dosya yolu',
    statements: ['ALTER TABLE items ADD COLUMN converted_path TEXT'],
    ignore: /duplicate column name/i,
  },
  {
    version: 4,
    description: 'sık filtrelenen kolonlara indeks',
    statements: [
      'CREATE INDEX IF NOT EXISTS idx_items_updated_at ON items(updated_at)',
      'CREATE INDEX IF NOT EXISTS idx_items_download_status ON items(download_status)',
      'CREATE INDEX IF NOT EXISTS idx_items_favorite ON items(favorite)',
    ],
  },
  {
    version: 5,
    description: 'sohbet oturumları ve mesajları',
    statements: [
      `CREATE TABLE IF NOT EXISTS ai_chat_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
      'CREATE INDEX IF NOT EXISTS idx_ai_chat_sessions_updated ON ai_chat_sessions(pinned DESC, updated_at DESC)',
      `CREATE TABLE IF NOT EXISTS ai_chat_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        references_json TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
      'CREATE INDEX IF NOT EXISTS idx_ai_chat_messages_session ON ai_chat_messages(session_id, created_at)',
      `CREATE VIRTUAL TABLE IF NOT EXISTS ai_chat_messages_fts USING fts5(
        message_id UNINDEXED, session_id UNINDEXED, content, tokenize = 'unicode61'
      )`,
    ],
  },
  {
    version: 6,
    description: 'içerik analizi kayıtları',
    statements: [
      `CREATE TABLE IF NOT EXISTS item_analysis (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL UNIQUE REFERENCES items(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'pending',
        contains_recipe INTEGER,
        confidence REAL,
        language TEXT,
        summary TEXT,
        recipe_json TEXT,
        topics_json TEXT,
        keywords_json TEXT,
        visual_notes_json TEXT,
        transcript_source TEXT,
        transcript_path TEXT,
        model_versions_json TEXT,
        error_message TEXT,
        analyzed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      `CREATE INDEX IF NOT EXISTS idx_item_analysis_status ON item_analysis(status)`,
    ],
  },
  {
    version: 7,
    description: 'defter kategori özetleri',
    statements: [
      `CREATE TABLE IF NOT EXISTS notebook_summaries (
        category_id TEXT PRIMARY KEY REFERENCES categories(id) ON DELETE CASCADE,
        summary TEXT NOT NULL,
        model TEXT,
        generated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
    ],
  },
  {
    version: 8,
    description: 'kategori hiyerarşisi (üst/alt)',
    statements: [
      // Tablo YENİDEN KURULMAZ: `foreign_keys = ON` iken `DROP TABLE categories`
      // `item_categories` ve `notebook_summaries` satırlarını CASCADE ile siler
      // (SQLite: DROP TABLE, örtük DELETE'i FK aksiyonlarını tetikler). Geri
      // alınamaz veri kaybı. Yalnızca kolon eklenir.
      //
      // `name` UNIQUE kalır: aynı ad iki farklı üst altında anlamsız olurdu
      // ("Pizza" hem Yemek hem Test'te) ve kısıt, AI'ın ikisine birden
      // yazmasını da engelliyor.
      'ALTER TABLE categories ADD COLUMN parent_id TEXT REFERENCES categories(id) ON DELETE SET NULL',
      'CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id)',
    ],
    ignore: /duplicate column name/i,
  },
  {
    version: 9,
    description: 'türkçe arama metni',
    statements: ['ALTER TABLE items ADD COLUMN search_text TEXT'],
    ignore: /duplicate column name/i,
  },
  {
    version: 10,
    description: 'dönüşüm geçmişi',
    statements: [
      `CREATE TABLE IF NOT EXISTS conversion_jobs (
        id TEXT PRIMARY KEY,
        input_path TEXT NOT NULL,
        output_paths_json TEXT NOT NULL DEFAULT '[]',
        target TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        error_message TEXT,
        size_bytes INTEGER,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        finished_at TEXT
      )`,
      'CREATE INDEX IF NOT EXISTS idx_conversion_jobs_created ON conversion_jobs(created_at)',
    ],
  },
  {
    version: 11,
    description: 'indirme kaynağı (telefon erişimi)',
    statements: ['ALTER TABLE downloads ADD COLUMN source TEXT'],
    ignore: /duplicate column name/i,
  },
  {
    version: 12,
    description: 'kayıt kaynağı (telefon arşivi)',
    statements: ['ALTER TABLE items ADD COLUMN source TEXT'],
    ignore: /duplicate column name/i,
  },
  {
    version: 13,
    description: 'items.deleted_at (yumuşak silme)',
    // Taze arşivde göç 1 şemayı kolonla kurar; ALTER "duplicate column" görüp
    // yok sayar (R1: migrations.ts mekanizması gereği ignore zorunlu).
    statements: [
      'ALTER TABLE items ADD COLUMN deleted_at TEXT NULL',
      'CREATE INDEX IF NOT EXISTS idx_items_deleted_at ON items(deleted_at)',
    ],
    ignore: /duplicate column name/i,
  },
  {
    version: 14,
    description: 'telefon süre önbelleği',
    // Taze arşivde göç 1 şemayı kolonla kurar; ALTER yok sayılır (R1).
    statements: ['ALTER TABLE items ADD COLUMN duration_ms INTEGER NULL'],
    ignore: /duplicate column name/i,
  },
  {
    version: 15,
    description: 'telefon içerik tekilleştirme indeksi',
    statements: [
      `CREATE TABLE IF NOT EXISTS phone_uploads (
        content_hash TEXT PRIMARY KEY,
        item_id TEXT NOT NULL
      )`,
      `INSERT OR IGNORE INTO phone_uploads (content_hash, item_id)
       SELECT substr(url, 17), id FROM items
       WHERE url LIKE 'telefon://dosya/%' AND deleted_at IS NULL`,
    ],
  },
  {
    version: 16,
    description: 'koleksiyon meta + akıllı koleksiyon',
    // Taze arşivde göç 1 şemayı kolonlarla kurar; ALTER'ler "duplicate
    // column" görüp yok sayılır (R1). Sıra geri doldurması mevcut görünümü
    // korur: en yeni koleksiyon 0, sonrakiler artan.
    statements: [
      // Eksik tablo taşıyan bozuk arşivde göç düşmesin; normal arşivde no-op.
      `CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NULL,
        cover_item_id TEXT NULL REFERENCES items(id) ON DELETE SET NULL,
        cover_url TEXT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        user_id TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      'ALTER TABLE collections ADD COLUMN description TEXT NULL',
      'ALTER TABLE collections ADD COLUMN cover_item_id TEXT NULL REFERENCES items(id) ON DELETE SET NULL',
      'ALTER TABLE collections ADD COLUMN cover_url TEXT NULL',
      'ALTER TABLE collections ADD COLUMN position INTEGER NOT NULL DEFAULT 0',
      `CREATE TABLE IF NOT EXISTS smart_collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        filter_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )`,
      `UPDATE collections SET position = (
        SELECT COUNT(*) FROM collections c2
        WHERE c2.created_at > collections.created_at
           OR (c2.created_at = collections.created_at AND c2.id < collections.id)
      )`,
    ],
    ignore: /duplicate column name/i,
  },
  {
    version: 17,
    description: 'medya iş geçmişi: tür, girdiler, ayarlar, süre',
    // Tek tablo (`conversion_jobs`) medya işi geçmişidir: dönüştürme, PDF araçları
    // ve Araçlar aynı satır dilini paylaşır. İkinci bir tablo/görünüm yok.
    // CREATE IF NOT EXISTS: bozuk/yarım arşivde tablo yoksa göç düşmesin;
    // varsa ALTER'ler kolonları ekler (duplicate hataları yok sayılır).
    statements: [
      `CREATE TABLE IF NOT EXISTS conversion_jobs (
        id TEXT PRIMARY KEY,
        input_path TEXT NOT NULL,
        output_paths_json TEXT NOT NULL DEFAULT '[]',
        target TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        status TEXT NOT NULL,
        error_message TEXT,
        size_bytes INTEGER,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        finished_at TEXT,
        job_kind TEXT NOT NULL DEFAULT 'convert',
        inputs_json TEXT NOT NULL DEFAULT '[]',
        settings_json TEXT NOT NULL DEFAULT '{}',
        duration_ms INTEGER
      )`,
      "ALTER TABLE conversion_jobs ADD COLUMN job_kind TEXT NOT NULL DEFAULT 'convert'",
      "ALTER TABLE conversion_jobs ADD COLUMN inputs_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE conversion_jobs ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}'",
      'ALTER TABLE conversion_jobs ADD COLUMN duration_ms INTEGER NULL',
      'CREATE INDEX IF NOT EXISTS idx_conversion_jobs_kind_created ON conversion_jobs(job_kind, created_at)',
    ],
    ignore: /duplicate column name/i,
  },
  {
    version: 18,
    description: 'telefon gelen kutusu',
    // PC → telefon kutusu: yalnız bekleyen gönderimin kimliği tutulur; kayıt
    // bilgisi items'tan okunur. Taze arşivde göç 1 şemayı kurar, burada no-op.
    statements: [
      `CREATE TABLE IF NOT EXISTS phone_outbox (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )`,
    ],
  },
];

/** Sürümü `current` olan bir arşivden sonra uygulanacak göçleri sırayla döndürür. */
export const planMigrations = (current: number, migrations: Migration[] = MIGRATIONS): Migration[] =>
  migrations.filter((migration) => migration.version > current).sort((a, b) => a.version - b.version);

/**
 * Bekleyen göçleri uygular.
 *
 * `beforeApply` verilirse **ilk göç çalışmadan önce** bir kez çağrılır; yedek
 * alma yeri tam olarak burasıdır (göç geri alınamaz, yedek zorunlu).
 */
export async function runMigrations(
  exec: MigrationExecutor,
  migrations: Migration[] = MIGRATIONS,
  beforeApply?: (pending: Migration[]) => Promise<void>,
): Promise<MigrationResult> {
  const from = await exec.currentVersion();
  const pending = planMigrations(from, migrations);

  if (pending.length > 0 && beforeApply) {
    await beforeApply(pending);
  }

  for (const migration of pending) {
    for (const sql of migration.statements) {
      try {
        await exec.execute(sql);
      } catch (error) {
        if (!migration.ignore?.test(describeError(error))) throw error;
      }
    }
    await exec.setVersion(migration.version);
  }

  return {
    from,
    to: pending.at(-1)?.version ?? from,
    applied: pending.map((migration) => migration.version),
  };
}
