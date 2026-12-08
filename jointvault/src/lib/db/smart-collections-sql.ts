/*
 * Akıllı koleksiyon SQL'i (göç 16). Saf modül: testler bu metinleri gerçek
 * SQLite üzerinde birebir çalıştırır; client yalnız bağlar.
 */

export const LIST_SMART_COLLECTIONS_SQL =
  'SELECT * FROM smart_collections ORDER BY created_at DESC';

export const INSERT_SMART_COLLECTION_SQL =
  'INSERT INTO smart_collections (id, name, filter_json, created_at, updated_at) VALUES ($1, $2, $3, $4, $5)';

export const RENAME_SMART_COLLECTION_SQL =
  'UPDATE smart_collections SET name = $1, updated_at = $2 WHERE id = $3';

export const DELETE_SMART_COLLECTION_SQL = 'DELETE FROM smart_collections WHERE id = $1';
