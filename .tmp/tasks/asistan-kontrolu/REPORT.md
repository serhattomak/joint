# P0-2 — Asistan Kontrolü Faz Raporu

Tarih: 2026-12-08
Dal: `master`
Başlangıç: `78dfe37` · Bitiş: bu raporun commit'i
Kapsam: durdur / kısmi yanıtı koru / yeniden üret / mesaj düzenle / sil + P0-1'den devreden
`ai.ts` çoklu kategori minörü.

## 1. Sonuç

Planın altı görevi tamamlandı. Uzun yanıt Rust tarafında `job_id` anahtarlı tek seferlik iptal
bayrağıyla kesiliyor ve o ana kadarki `full_text` dönüyor; TS `AbortSignal` taşıyor; UI akış/query
sırasında `Durdur` gösteriyor, kısmi metni referanslarıyla asistan mesajı olarak kaydediyor. Son
asistan yanıtı yeniden üretilebiliyor; kullanıcı mesajı satır içi düzenlenince o mesaj ve sonraki
tüm mesajlar (FTS dahil) silinip yeni metin gönderiliyor; tek mesaj onaylı siliniyor. AI kapalıyken
yeni kontroller çizilmiyor.

## 2. Uygulama

### Rust
- `ai.rs`: `CHAT_CANCELS` (`Mutex<Option<HashSet<String>>>`), `mark_cancelled` / `take_cancelled`,
  `ai_chat_cancel` komutu.
- `ai_chat_stream`: `CancelFlagGuard` her çıkış yolunda bayrağı temizler; akış döngüsünün başında
  bayrak tüketilirse `ai-chat-cancelled` yayılır ve o ana kadarki `full_text` `Ok` döner.
- `lib.rs`: `ai::ai_chat_cancel` invoke listesine eklendi.
- **Sapma (gerekçeli):** bayrak akış başında temizlenmez. Kullanıcı akış Rust tarafında başlamadan
  `Durdur`a basarsa temizleme iptali yutardı; kimlikler tek kullanımlık UUID olduğu için bayat bayrak
  riski yok. Temizlik `CancelFlagGuard` ile hata/erken dönüş yollarında da garanti.

### TS
- `cancelAiChat(jobId)`; `streamAiChat(..., signal?)`: sinyal zaten iptalse akış hiç başlamaz,
  iptalde `ai_chat_cancel` çağrılır, dinleyici `finally`de sökülür, Rust'ın döndürdüğü kısmi metin
  korunur.
- `AskVaultOptions { jobId?, signal? }`: iki geçişli akışta aynı `jobId`; ilk geçiş sonrası ve
  yapısal sorgu sonrası iptal kontrolü ikinci akışı başlatmaz. İlk geçişte iptal edilirse
  `action:query` bloğu kullanıcı metni olarak dönmez (`cleanContent`).
- `appendChatMessage` isteğe bağlı `id` alır: UI'daki mesaj kimliği DB satırıyla aynı olur; böylece
  aynı oturumda gönderilen mesaj da düzenlenebilir/silinebilir.

### UI
- `AiAssistantView`: `AbortController` ref, `jobId`, `sendQuery` iptal sinyali; iptalde boş olmayan
  metin `appendChatMessage` ile kaydedilir, boşsa mesaj yazılmaz; her iki durumda `Notice`
  "Yanıt durduruldu." der. Gönder düğmesi `busy` iken yerini `Durdur`a bırakır.
- `ChatMessages`: son asistan mesajında `Yeniden üret`; kullanıcı mesajında `Düzenle` / `Sil`.
  Düzenle satır içi `Textarea` + `Kaydet` / `Vazgeç`. Eylemler akış sürerken pasiftir.
- `AiAssistantView` işleyicileri: `handleRegenerate` (yanıtı sil, kullanıcı mesajını yeniden
  gönderme), `handleEditMessage` (önce sonrakileri, sonra mesajı sil, yeni metni gönder),
  `removeMessage` + `ConfirmDialog`.
- AI kapalı dalda `ChatMessages` ve giriş çubuğu çizilmediği için yeni kontrol yok.

### DB
- `chat-sql.ts` (saf): `DELETE_CHAT_MESSAGE_SQL`, `DELETE_CHAT_MESSAGES_AFTER_SQL`.
- `deleteChatMessage(id)`, `deleteChatMessagesAfter(sessionId, messageId)`; ikisi de `runAtomic`
  içinde FTS + mesaj satırını birlikte siler.
- **Sapma (gerekçeli):** plan `deleteChatMessagesAfter(sessionId, createdAt)` diyordu. Aynı
  milisaniyedeki iki mesajda `created_at` eşitliği sırayı belirsizleştirir; imza `messageId` oldu ve
  SQL sırayı `created_at`, eşitlikte `rowid` ile `listChatMessages` sırasına birebir bağlar.
  Düzenleme akışında da önce "sonrası", sonra mesajın kendisi silinir (alt sorgu hedef satırı görsün).

### P0-1'den devreden minör
- `applyCategorization` artık `setCategoriesForItem(merge)` değil `setCategoryForItem` kullanır:
  yeni öneri mevcut atamanın **yerine** geçer (tek kategori sözleşmesi). Toplu `replaceExisting`
  yolundaki gereksiz kategori temizliği kaldırıldı.
- Sohbet `action:tag` promptu `"categories": ["Kategori"]` yerine `"category": "Kategori"` üretir;
  eski kalıcı mesajlar için `categories` alanı okunmaya devam eder.

## 3. Eklenen testler

| Dosya | Kapsam |
|---|---|
| `src-tauri/src/ai.rs` | `cancel_flag_is_one_shot_per_job` (bayrak tüketilir, başka iş etkilenmez) |
| `src/lib/ai.test.ts` | `streamAiChat` abort → `ai_chat_cancel`; önceden iptal sinyalinde akış başlamaz |
| `src/lib/ai-vault-cancel.test.ts` | sorgu sürerken iptal → ikinci akış başlamaz; ilk geçişte iptal → `action:query` metni sızmaz |
| `src/lib/ai-apply.test.ts` | `applyCategorization` tek kategori yazar, çoklu yazma yok |
| `src/lib/ai-chat.test.ts` | tek `category` alanı ayrıştırılır |
| `src/components/AiAssistantView.test.tsx` (yeni) | Durdur görünür + sinyali iptal eder; kısmi yanıt asistan mesajı olarak yazılır; boş yanıtta mesaj yok + Notice; yeniden üret yanıtı siler/kullanıcıyı tekrar eklemez; düzenle önce sonrakileri siler; sil onay ister; AI kapalıyken yeni kontrol yok |
| `src/components/ChatMessages.test.tsx` (yeni) | Yeniden üret yalnız son asistan; Düzenle/Sil kullanıcı mesajında; satır içi Textarea + Kaydet/Vazgeç; akışta düğmeler pasif |
| `src/lib/db/chat-sql.test.ts` (yeni) | tek mesaj + FTS; eşit `created_at` dahil sonrasını silme; başka oturuma dokunmama |

## 4. Kapılar (son ağaç)

| Komut | Sonuç | Çıktı |
|---|---|---|
| `cd jointvault; npm run check` | **0** | 89 test dosyası, **730 test** geçti (typecheck + oxlint + vitest) |
| `cd jointvault; cargo test --manifest-path src-tauri/Cargo.toml` | **0** | **232 test** geçti, 0 başarısız |
| `cd jointvault; npm run build` | **0** | `tsc -b && vite build`, 1.02 sn |

## 5. Elle senaryolar

Gerçek AI motoru/modeli bu ortamda çalıştırılamadı (llama-server + GGUF yok); gerçek akış ve GUI
duman testi yapılmadı. Aşağıdaki satırlar hangi adımın neyle doğrulandığını dürüstçe yazar.

| # | Senaryo | Durum | Kanıt / not |
|---|---|---|---|
| 1 | Uzun yanıt → Durdur → kısmi metin balonda kalır, yeniden açınca görünür | Kısmen | Rust bayrak testi + `streamAiChat` abort testi + AiAssistantView "kısmi yanıt kaydedilir" testi. Gerçek HTTP akışı ve yeniden açılış GUI'de denenmedi; kısmi metin normal mesajla aynı `appendChatMessage`/`listChatMessages` yolunu kullanır. |
| 2 | Yeniden üret → son yanıt değişir, eski yanıt DB'de yok | Kısmen | UI testi `deleteChatMessage('a1')` + yeni yanıtın yazıldığını, kullanıcı mesajının tekrar eklenmediğini doğrular; DB testi satır + FTS silmesini doğrular. Gerçek model yanıtı GUI'de denenmedi. |
| 3 | Kullanıcı mesajını düzenle → sonrakiler silinir, yeni yanıt gelir | Kısmen | UI testi silme sırasını (`after` → mesaj) ve yeni metnin gönderildiğini; DB testi eşit `created_at` dahil truncate'i doğrular. Gerçek GUI akışı denenmedi. |
| 4 | Mesaj sil → yalnız o mesaj gider, FTS'te çıkmaz | Kısmen | UI testi onay diyaloğunu ve doğru kimliği; DB testi mesaj + FTS satırını doğrular. Gerçek DB dosyasında GUI'den denenmedi. |
| 5 | AI kapalıyken yeni düğmeler görünmez | **Evet** | `AiAssistantView.test.tsx` "AI kapalıyken yeni mesaj kontrolleri çizilmez" geçti. |

## 6. Kabul kriterleri (spec §6 P0-2)

- ✅ Uzun yanıt "Durdur" ile durur ve kısmi metin kalır — mekanizma + birim/UI testleri.
- ✅ "Yeniden üret" son asistan yanıtını değiştirir — UI + DB testleri.
- ✅ Kullanıcı mesajı düzenlenince sonrası silinip yeniden gönderilir — UI + DB testleri.
- ✅ `npm run check` + `cargo test` yeşil; ayrıca `npm run build` yeşil.
- ✅ AI kapalıyken ölü kontrol yok; oturum pin/rename/export yolları değişmedi.

## 7. Ertelenenler / doğrulanamayanlar

- **Gerçek AI akışıyla duman testi:** motor/model indirilmeden yapılamaz. Bu makinede yok.
- **GUI'de yeniden açılış:** happy-dom testleri ve DB SQL testleri var; gerçek WebView2 + Tauri
  sürecinde elle denenmedi.
- **Rust akış döngüsünün canlı iptali:** yalnız kayıt/tüketim birimi test edildi; HTTP akışına bağlı
  uçtan uca test sunucu gerektirir.
- Sistem tepsisi/paketleme/mağaza gibi dış adımlar bu fazın kapsamı dışında; önceki fazların
  raporlarında kaldı.

## 8. Program kapanışı

Bu, özellik bütünlüğü programının **son fazıdır**. Master'da kapalı fazlar:

| Faz | Konu |
|---|---|
| P0-1 | Arşiv yaşam döngüsü (çöp/geri al, tümünü seç, tek kategori) |
| P0-2 | **Asistan kontrolü (bu faz)** |
| P0-3 | Defter dışa aktarma |
| P0-4 | İndirme merkezi |
| P1-5 | Kabuk ve dağıtım |
| P1-6 | Medya ve okuma |
| P2-7 | Telefon v3 |
| P2-8 | Eklenti mağaza ve kapsam |
| P2-9 | Keşif ve organizasyon |
| P2-10 | Araçlar ve dönüştürücü |

Kalan dış adımlar: gerçek AI motoru/modeliyle akış iptali ve GUI duman testi; Windows paketleme
(NSIS/MSI) ve SmartScreen/imza kararı; eklenti mağaza yayını gibi dış ortam işleri. Bunlar kod
fazı değil, dağıtım/elle doğrulama adımlarıdır.

## 9. Commit listesi

```
986d19e test(asistan): AI kapaliyken kontrol cizilmez
5415981 feat(asistan): yeniden uret, duzenle, sil
a8ad4a9 feat(asistan): mesaj silme ve truncate
06554d7 feat(asistan): akan yaniti durdur
abbb3f9 feat(ai): iptal sinyali ve tek kategori yazimi
39180e9 feat(ai): sohbet akisi iptal kaydi
```

`docs/superpowers/` `.gitignore` kapsamındadır; plan dosyası commit edilmedi.
