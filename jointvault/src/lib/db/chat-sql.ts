/*
 * Sohbet mesajı silme SQL'inin saf kaynağı.
 *
 * chat.ts Tauri SQL eklentisine bağlı olduğundan Node'da import edilemez;
 * `chat-sql.test.ts` bu metinleri gerçek SQLite üzerinde birebir koşar.
 * FTS satırı mesajla birlikte gider; tetikleyici yoktur (şema: göç 5).
 */

/** Tek mesajı ve FTS satırını siler. */
export const DELETE_CHAT_MESSAGE_SQL =
  'DELETE FROM ai_chat_messages_fts WHERE message_id = $1; ' +
  'DELETE FROM ai_chat_messages WHERE id = $1;';

/**
 * Verilen mesajdan SONRAKİ tüm mesajları ve FTS satırlarını siler.
 *
 * Sıra `listChatMessages` ile aynıdır (`created_at`, sonra `rowid`): aynı
 * milisaniyede yazılmış iki mesajda "sonra" rowid ile kesinleşir. `$2` yoksa
 * alt sorgular NULL döner ve hiçbir satır silinmez.
 */
export const DELETE_CHAT_MESSAGES_AFTER_SQL = `
DELETE FROM ai_chat_messages_fts WHERE message_id IN (
  SELECT id FROM ai_chat_messages
  WHERE session_id = $1
    AND (
      created_at > (SELECT created_at FROM ai_chat_messages WHERE id = $2)
      OR (
        created_at = (SELECT created_at FROM ai_chat_messages WHERE id = $2)
        AND rowid > (SELECT rowid FROM ai_chat_messages WHERE id = $2)
      )
    )
);
DELETE FROM ai_chat_messages
WHERE session_id = $1
  AND (
    created_at > (SELECT created_at FROM ai_chat_messages WHERE id = $2)
    OR (
      created_at = (SELECT created_at FROM ai_chat_messages WHERE id = $2)
      AND rowid > (SELECT rowid FROM ai_chat_messages WHERE id = $2)
    )
  );`;
