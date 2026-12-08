# P0-1 — Arşiv Yaşam Döngüsü · Faz Raporu

Tarih: 2026-12-08 · Dal: `master` (ana checkout, push yok) · Aralık: `38515be..HEAD` (7 commit)
Plan: `docs/superpowers/plans/2026-12-08-arsiv-yasam-dongusu.md`
Spec: `docs/superpowers/specs/2026-12-08-ozellik-butunlugu-design.md` §4.1 + §6 P0-1

## 1. Ne yapıldı

1. **Yumuşak silme + göç 13** — `items.deleted_at TEXT NULL` (şema + tip), `idx_items_deleted_at`
   yalnızca göç 13'te (R1b), göç `ignore: /duplicate column name/i` ile (R1).
2. **Sorgu katmanı** — yeni saf SQL modülü `src/lib/db/items-sql.ts` (R2): tüm okuma yolları
   `deleted_at IS NULL` taşır (arama, liste, defter, istatistik, koleksiyon/kategori/etiket
   sayımları, indirme sayımı, anlamsal aramanın kayıt çekimi). Çöp fonksiyonları:
   `listTrashPage`, `restoreItems`, `emptyTrash` (FTS gölge tablosunu da temizler — eski sert
   silmenin kapanmayan deliği), `purgeItem` (yalnız çöpten, guard'lı).
3. **Silme çöpe taşır** — `removeItem`/`removeItems` artık `deleted_at` yazar; ikinci çağrı
   hatasız, ilk silinme zamanını korur. UI'da silme sonrası `Notice` + **Geri al**:
   ItemGrid (tekil), BulkActions (toplu), ItemRecord (tekil; dosya silme işaretliyse action
   YOK, metin "Dosyalar diskten silindi; geri alınamaz.").
4. **Çöp sayfası** — `TrashView` (`PageSurface`, 100'lük sayfalama, iskelet/hata/retry/boş
   durum, satırda Geri al + onaylı Kalıcı sil, başlıkta onaylı Çöpü boşalt). Rota
   `AppRoute:'trash'` + Sidebar ARŞİV grubunda `Trash2` "Çöp" (dar pencere şeridi otomatik).
   Otomatik 30 gün temizliği YOK (karar: veri kaybı riski).
5. **"Tüm filtrelenmiş sonucu seç"** — `listItemIds(f)` (yalnız kimlik, LIMIT yok; filtre
   üretimi `listItemsPage` ile ortak `buildItemConditions`). BulkActions şeridi:
   sayfa onay kutusu + `Tüm N sonucu seç` / `Tüm N seçili · Temizle`. Anlamsal arama
   sonuçlarken düğme gizli (R7). Yazma yolları 999 değişken sınırı için `planIdChunks`
   ile parçalı (I-4).
6. **Tek kategori sözleşmesi** — saf çekirdek `src/lib/category-depth.ts`
   (`pickDeepestCategory`, `planCategoryNormalization`, `categoryPathOf`); yazma yolu
   `setCategoryForItem` + toplu `setCategoryForItems` (tek transaction, 400'lük parça —
   999 değişken sınırı); `normalizeItemCategories` `initDb`'de çağırlı (idempotent, hata
   uygulamayı düşürmez, düşen atamalar `console.info` ile raporlu — R5). UI: ItemRecord ve
   AddItemDialog tek `Select` (tam yol etiketli), BulkActions "Kategori Ata" (değiştirme
   semantiği), AI önerileri tek atamaya düşer. `addCategoriesToItems` silindi (R9);
   `setCategoriesForItem` asistan dosyaları (`lib/ai.ts`) + BulkImportDialog için KALDI.
7. **Taze-baglam inceleme + düzeltme turu** — Critical yok, güvenlik bulgusu yok; 4
   Important (I-1 kaydet kapısı, I-2 telefon sızıntıları, I-3 asistan özet sayıları,
   I-4 değişken bütçesi) RED→GREEN kapatıldı (bkz. §2b).

## 2. Çalıştırılan komutlar ve sonuçları

| Komut (cd jointvault) | Sonuç |
|---|---|
| `npm run test` (başlangıç tabanı) | 48 dosya / 475 test PASS |
| `npx vitest run src/lib/db/schema.test.ts` (kırmızı) | FAIL — 3 test (kolon/indeks/parça sayısı) → sonra PASS |
| `npx vitest run src/lib/db/migrations.test.ts` | PASS 30/30 (yeni: v12 arşive kolon+indeks, taze arşivde ignore+indeks) |
| `npx vitest run src/lib/db/trash-sql.test.ts` | RED (modül yok) → **11/11 PASS** |
| `npx vitest run src/lib/db/item-ids-sql.test.ts` | RED (export yok) → **4/4 PASS** (1200 satır ölçek + planIdChunks bütçe testi dahil) |
| `npx vitest run src/lib/category-depth.test.ts` | RED (modül yok) → **11/11 PASS** |
| `npx vitest run src/components/TrashView.test.tsx` | RED (modül yok) → **2/2 PASS** |
| `npx vitest run src/lib/db/archive-lifecycle.test.ts` | RED (export yok) → **5/5 PASS** |
| `npx vitest run src/lib/record-dirty.test.ts` | RED (modül yok) → **7/7 PASS** (inceleme I-1) |
| `cargo test --manifest-path src-tauri/Cargo.toml archive_item` | RED — `archive_item_ignores_trashed_rows_for_dedup` düştü (I-2) |
| `cargo test --manifest-path src-tauri/Cargo.toml` (düzeltme sonrası) | **PASS — 204 test, 0 başarısız** (I-2 düzeltmesi Rust'a dokunduğu için koşuldu) |
| `npm run check` (typecheck + lint + test) | **PASS — 54 dosya / 518 test, exit 0** (inceleme düzeltmeleri sonrası son koşu) |

> Başlangıç 475 test → kapanış 518 test (+43; hepsi kırmızı görülerek yeşile geçti).
> Rust 204/204 (yeni: 2 test; I-2 senaryosu kırmızı görüldü).

Ölçüm (senaryo 5): `listItemIds` — 1299 kimlik (1200 ek + 99) **0.6 ms** (node:sqlite,
bellek-içi; Tauri IPC eklenince birkaç ms daha). Kapı 2 sn — test içinde çivili
(`item-ids-sql.test.ts`, `< 2000`).

## 2b. Taze-baglam inceleme (faz kapanışı)

executing-plans son adımı olarak CodeReviewer subagent tüm diff'i inceledi
(38515be..HEAD; kendi ifadesiyle nested çalıştırma engelli olduğundan HEAD dosya
durumlarını + repo geneli `FROM items` taramasını okudu). Sonuç: **Critical yok; güvenlik
bulgusu yok; R1–R9 ruling'leri doğru.** 4 Important bulgu — dördü de RED→GREEN düzeltme
turuyla kapatıldı:

- **I-1** ItemRecord'ta Kaydet kapısı kategoriyi görmüyordu (yalnız kategori seçilince
  düğme kapalı, seçim sessizçe kaybolur). Kapı saf `recordDirty`'ye çıkarıldı, 7 testle
  çivilendi (`record-dirty.test.ts`), `initialCategory` zeminiyle bağlandı. Eski kapı
  etiket değişikliğini de görmüyordu (önceden var); etiketler hâlâ kapı dışı — §7b/8.
- **I-2** Telefon erişimi çöpü görüyordu: kütüphane/kategori-koleksiyon sayımları/detay +
  en keskin olarak `archive_item` tekilleştirmesi çöpteki satıra yakalanıp yeniden yüklenen
  dosyayı **yetim** bırakıyordu. 5 sorguya `deleted_at IS NULL`; RED cargo testi
  (`archive_item_ignores_trashed_rows_for_dedup`) düştü, düzeltince `cargo test` **204/204**
  yeşil. Kapsan notu: phone.rs "başka faz" dosyasıdır ama yapılan yalnız P0-1'in semantik
  değişikliğinin yol açtığı sızıntının kök-neden gidermesi (5 SQL koşulu); telefon v3
  özellik işi yapılmadı.
- **I-3** Asistan prompt'una giren kasa özeti (ai-context.ts) çöpü sayıyordu → 4 ham
  sorguya filtre (asistan kontrol akışlarına dokunulmadı; P0-2 kapsamı sürüyor).
- **I-4** "Tüm sonuç" seçimi (N≥1000) IN-listeli toplu yolları tek parça besliyordu; repo
  sözleşmesi 999 değişken (bkz. importVault). `planIdChunks` (≤400, sınır testiyle çivili)
  `removeItems`/`restoreItems` (yeni) ve `setCollectionForItems`/`addTagsToItems`/
  `listItemsByIds` (kabul senaryosundaki "toplu etiket" dahil, seçim >1000'e ulaşınca
  kırılır hale gelen yollar) üzerinden geçirildi. Parçalar arası atomiklik 999 sınırıyla
  fiziksel olarak imkânsız: parça başına atomik; hata çöp üzerinden telafi edilebilir.

7 Minor düzeltme turuna ALINMADI (executing-plans kuralı: minor'lar ledger'da kalır,
sahibi karar verir) — tam listesi §7b'de.

## 3. Eklenen testler ve neyi çiviledikleri

- `schema.test.ts` — items tablosu `deleted_at` kolonunu taşır (taze şema yolu); parça
  sayısı 26 (sessiz bölünme dedektörü).
- `migrations.test.ts` — gerçek v12-era items tablosuna göç 13 kolon+indeksi ekler, veriyi
  korur; taze arşivde ALTER "duplicate column" görmez ve yine indeksi kurar.
- `trash-sql.test.ts` (yeni, 11) — normal okuma yolları silinmişi dışlar (koşullar, arama,
  istatistik toplamı + 4 dağılım); çöp sayfası yalnız silinmişi sıralar; restore;
  emptyTrash fiziksel siler + FTS kalıntısı temizler; **yumuşak silme satırı düşürmez**;
  **ikinci silme ilk `deleted_at`'ı korur**; **purgeItem arşivdeki kaydı silemez**.
- `item-ids-sql.test.ts` (yeni, 4) — filtreli tüm kimlikler sayfa sınırı olmadan;
  süzmesiz 119/119; **1000+ kayıtta 2 sn kapısı**; `planIdChunks` 400 bütçe sınırları.
- `category-depth.test.ts` (yeni, 11) — en derin seçim; **eşit derinlikte kategori ADI
  sırası** (id değil); boş girdi; çoklu kayıt; plan yalnız çokluyu değiştirir; **idempotens
  (ikinci geçiş 0)**; `categoryPathOf` yol/döngü-sonlanma/bilinmeyen-id.
- `TrashView.test.tsx` (yeni, 2) — boş çöp öğretici durum; satır başlık+platform+silinme
  zamanı (data-num) + Geri al + Kalıcı sil. (Repo'da @testing-library yok → saf alt
  bileşenler `renderToStaticMarkup` ile — planın kendi fallback'i, R3.)
- `archive-lifecycle.test.ts` (yeni, 5) — kabul senaryolarının DB ayağı, üretim SQL
  metinleriyle uçtan uca (aşağıda).
- `record-dirty.test.ts` (yeni, 7) — Kaydet kapısı: yalnız-kategori değişikliği kirli
  sayılır (I-1); boşluk kırpma; boş dize/null eşitliği.
- `phone.rs` Rust testi (yeni, 1 + fixture senkron) — çöpteki satır telefon
  tekilleştirmesine girmez; çöp satırı yerinde kalır (I-2).
- `item_analysis.test.ts` — göç listesi 12→13 (knock-on, Task 1 commit'inde).

## 4. Elle senaryolar (plan Task 7 Step 1) — GUI bu ortamda açılamadı

Uygulama penceresi burada açılamadığı için **hiçbir elle adım uydurulmadı**; her senaryonun
veri katmanı aynısı `archive-lifecycle.test.ts` + `trash-sql.test.ts` içinde, ÜRETİM SQL
metinleriyle koşuldu. UI kabuk tarafı (Notice düğmesinin tıklanabilirliği, diyalog açılması,
Select'in görünümü) yalnız typecheck+lint ile doğrulandı — el ile doğrulanamadı.

| Senaryo | Nasıl doğrulandı |
|---|---|
| 1. Kayıt sil → Çöp'te gör → Geri al → arşivde | `archive-lifecycle.test.ts` 1. test: SOFT_DELETE → TRASH_PAGE → restoreItems → liste. **UI zinciri (butonlar) el ile doğrulanamadı.** |
| 2. 20 kayıt seç → sil → "Geri al" → 20'si döner | 2. test: softDeleteItemsSql(20) → restoreItemsSql(20) → 25 kaydın 20'si döner, çöp 0. |
| 3. Filtre (platform) → "Tüm N sonucu seç" → toplu etiket → sayfa dışındakiler de | 3. test: listItemIds(youtube)=13 kimlik → assignCategoryItemsSql(13) → 13/13 atalı, hiçbir kayıtta çift bağ yok. Toplu ETİKET yolu (`addTagsToItems`) semantiği değişmedi; testin doğruladığı kapsam kimlik yayma mekanizması. |
| 4. Eski çoklu kategorili kayıt → tek (en derin) görünür | 4. test: 3 bağlı kayıt → plan → `normalizeItemSql` → yalnız `sutlu` kalır; ikinci geçiş 0 değişir. |
| 5. 1000+ kayıtta "Tüm N sonucu seç" süresi | `item-ids-sql.test.ts`: 1299 kimlik **0.6 ms** (< 2000 ms kapı). |

Ek güvenlik senaryosu: çöpteki kaydın kategori sayımına sızmayışı + kategori silinince
bağın CASCADE ile düşmesi (`archive-lifecycle.test.ts`, Review Focus maddesi).

## 5. Kabul kriterleri (spec §6 P0-1)

- ✅ Silinen kayıt çöpte görünür ve geri döner — test + kod.
- ✅ Toplu silme sonrası "Geri al" — BulkActions `Notice` action; DB ayağı testli.
- ✅ "Tüm N sonucu seç" 1000+ kayıtta çalışır — 1299 kimlik 0.6 ms; yalnız kimlik çekilir;
  yazma yolları 999 sınırına göre parçalı (I-4).
- ✅ Yeni kayıt tek kategori taşır — tek `Select` + `setCategoryForItem`.
- ✅ Eski çoklu kayıtlar en derin kategoriye indirgenir — normalizasyon idempotent, raporlu.
- ✅ `npm run check` yeşil — 54 dosya / 518 test, exit 0.
- ✅ `cargo test` yeşil — 204/204 (inceleme I-2 düzeltmesi Rust'a dokundu; kural gereği
  koşuldu ve RED→GREEN görüldü).

## 6. Ruling'ler (plan↔kod çelişkileri — spec otorite, hepsi ledger'da)

- **R1** Göç 13 `ignore: /duplicate column name/i` eklendi (plan parçasında yoktu; taze
  arşivde göç 1 kolonu kurar, ALTER çökerdi).
- **R1b** `idx_items_deleted_at` schema.sql'e değil YALNIZ göç 13'e girdi — göç 1 eski
  sürümsüz arşivlerde mevcut items tablosuna karşı çalışır; kolonsuz tabloda indeks açmak
  açılışı kırar (repo'nun kendi preAlterDb testi kırmızı yakaladı). Emsal: göç 4'ün
  indeksleri de yalnız göçte. Planın "indeks listesine ekle + parça 27" adımı buna göre
  sabitlendi (parça sayısı 26 kaldı).
- **R2** Testler client.ts'i Node'da import edemediği için (Tauri eklentisi) planın kendi
  alternatifi uygulandı: SQL'in tek kaynağı saf `items-sql.ts`; client bağlar, testler
  birebir koşar.
- **R3** @testing-library repo'da yok → TrashView'in saf alt bileşenleri ayrı export edilip
  `renderToStaticMarkup` ile test edildi (planın "saf liste bileşenine ayır" fallback'i).
- **R4** `pickDeepestCategory` imzasına `nameOf` eklendi — plan imzası eşit derinlikte id
  sırasına düşerdi; onaylı karar + plan Review Focus "önce ada göre" diyor. Ad UNIQUE →
  sıra toplam, deterministik.
- **R5** initDb'de normalizasyon hatası: React Notice bağlamı yok (initDb lib katmanı);
  planın "veya sessiz" izniyle `console.warn`; veri kaybı raporu `console.info` (changed
  sayısı) + bu rapor.
- **R6** Plan `jointvault/DESIGN.md` yazar; sözleşmeler repo kökünde — kök dosyalar düzenlendi.
- **R7** "Tüm N sonucu seç" anlamsal arama sonuçlarken gizli (listItemIds FTS tabanlı,
  kapsam yalan söylemesin); kapsam sayfada kalır.
- **R8** Toolbar'daki taze-kayıt "Geri al" (plan dosya listesinde değil, dokunulmadı) artık
  kaydı çöpe taşır — silme tek sözlükte toplandı; çöp elle boşaltılır.
- **R9** `setCategoriesForItem` asistan kütüphanesi `lib/ai.ts` (bu fazda dokunulmaz) ve
  BulkImportDialog kullandığı için kalır; `addCategoriesToItems` ölü kaldı, silindi.
- **R10 (inceleme kapsan)** phone.rs ve ai-context.ts "başka faz / asistan" sınırının
  DIŞINDA sayılmadı: P0-1'in semantik değişikliği (silinen kayıt görünmez) bu yüzeylerde
  sızıntı bıraktı; kök-neden gidermesi (I-2: 5 SQL koşulu, I-3: 4 SQL koşulu) bu fazın
  kendi işi okundu. Telefon v3 ve asistan kontrol (P0-2) işleri YAPILMADI.

## 7. Ertelenenler ve bilinen açık uçlar

- **Otomatik çöp temizliği (30 gün)** — bilinçli yok (spec §8: veri kaybı riski). Çöp elle boşaltılır.
- **`lib/ai.ts` çoklu kategori yazma yolu** — `setCategoriesForItem(itemId, mergedIds)` çoklu
  yazabilir (asistan dosyası; P0-2'ye bırakıldı). Açılış normalizasyonu bunları bir sonraki
  başlatmada en derine indirir; kalıcı çözüm asistan fazının işi.
- **ItemRecord'dan yeni kategori YAZMA** — tek `Select` mevcut kategorilerden seçer; yeni
  kategori açmak Koleksiyonlar'daki taksonomi CRUD'una (veya AI öneri çipine) kaldı. Planın
  "tek Select" kararıyla birlikte gelen bilinçli kısıt.
- **Anlamsal aramada "tümünü seç"** — kapsam sayfada kalır (R7); hibrit aramanın toplamı
  kesin bilinmediği için dürüst yol bu.
- **Elle UI doğrulaması** — GUI bu ortamda açılamadı; tüm veri davranışı testli, görsel
  kabuk el ile doğrulanamadı (bkz. §4).
- **Kayıtlı filtre / akıllı görünüm, Shift-click aralık seçimi, sıralama genişletmesi** —
  spec'in 4.1 "eksik" listesinde P0-1 kapsamı DIŞINDA bırakıldı (plan 7 görevinde yok).

## 7b. İnceleme minor'ları — bilinen, düzeltilmeyen (sahibi karar verir)

1. `ItemRecord.tsx` `destroy`: `delete_file` başarısız olsa da özet bildirim "Dosyalar
   diskten silindi; geri alınamaz" der — dosyalar durur; kayıt yine Çöp'ten geri alınabilir.
   (Sadece dosya-başı hata bildirimi gerçeği söyler.)
2. Dosyası diskten silinmiş kayıt Çöp'ten geri dönünce bayat `local_path` + YEREL damgası
   taşır; oynatma başarısız olur. (Bildirim dosyanın geri gelmeyeceğini açıkça söylüyor;
   kullanıcı yönlendirilmiş.)
3. `DeleteTransfersDialog.tsx` / `DuplicatesView.tsx` onay metinleri eski "tamamen
   silinir / geri alınamaz" lafını taşır — kayıt artık Çöp'ten geri gelir; metin aşırı-uyarı
   yönünde (güvenli ama tek-sözlük kuralına aykırı).
4. `item_analysis` kuyruğu çöpteki indirilmiş kayıtları taramaya devam eder — israf,
   sonuç kalıcı silmede CASCADE ile zaten düşer.
5. `emptyTrash`/`purgeItem` iki DELETE'i tek çağrıda ama açık BEGIN/COMMIT'siz — crash
   penceresinde FTS temizlenip satır kalırsa geri gelen kaydın anlamsal araması sessiz zayıflar.
6. Normalizasyon raporu "N kayıt" sayar; PRODUCT.md "düşen ATAMALAR" der — laf düzeyinde sapma.
7. `TrashView` son dolu sayfada tek öğe geri alınca kısa bir "Çöp boş" parlaması (stale
   closure + çift yükleme) — kozmetik.
8. Kaydet kapısı etiket değişikliğini görmüyor (P0-1 öncesi davranış; kategori I-1 ile
   kapatıldı, etiket bilinçli olarak dokunulmadı).

Ayrıca incelemenin adil-bulgu notu: `backfillSearchText` (client.ts) 500+ satırlık eski
arşivde 999 sınırına takılabilir — P0-1 öncesi kod, bu fazın diff'i dışında; ticket adayı.

## 8. Commit listesi

```
e6460ad feat(db): items.deleted_at ve goc 13
43d2401 feat(db): cop kutusu sorgulari ve silinmis kayit filtresi
3f11bdd feat(arsiv): silme cope tasir, geri alinabilir
b39268f feat(arsiv): cop sayfasi ve geri alma
2987e00 feat(arsiv): tum filtrelenmis sonuclari sec
7fc2c91 feat(arsiv): tek kategori sozlesmesi ve normalizasyon
f62b9b0 fix(arsiv): kabul incelemesi duzeltmeleri (I-1..I-4)
```

(Türkçe commit mesajları repo geleneğine uygun ASCII-türkçe; plan mesajlarıyla birebir
içerikte. İlk 6 mesaj planın kendi commit adımlarından; 7. commit inceleme düzeltme
turudur.)

## 9. Sözleşme güncellemeleri

- `DESIGN.md` — yeni "Çöp ve geri alma (bağlayıcı)" bölümü; Terimler tablosuna "Çöp";
  "Kategori ve etiket" bölümüne normalizasyon cümlesi (deterministik ad sırası, raporlu).
- `PRODUCT.md` — taksonomi kuralına normalizasyon cümlesi (idempotent, eşit derinlikte ad
  sırası, düşen atamalar raporlanır).

Kural değişiklikleri önce sözleşmeye yazıldı, sonra kod (plan gereği).
