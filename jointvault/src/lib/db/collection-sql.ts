/*
 * Koleksiyon okuma/sıra SQL'i — client.ts Tauri'ye bağlı olduğundan testler
 * metinleri buradan birebir çalıştırır (items-sql.ts deseni).
 */

/** Görüntü sırası: elle sıra (position), eşitlikte en yeni önce. */
export const LIST_COLLECTIONS_SQL =
  'SELECT * FROM collections ORDER BY position ASC, created_at DESC';

/**
 * Tek satırlık taşıma ifadesi. Çağıran tüm konumları normalize eder ve
 * ifadeleri TEK `execute` turunda birleştirir; $1/$2/$3 her ifadede kayar.
 */
export const moveCollectionPositionSql = (statementIndex: number): string =>
  `UPDATE collections SET position = $${statementIndex * 3 + 1}, updated_at = $${statementIndex * 3 + 2} WHERE id = $${statementIndex * 3 + 3}`;
