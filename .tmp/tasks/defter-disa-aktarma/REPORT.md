# P0-3 — Defter Dışa Aktarma · Faz Raporu

Tarih: 2026-12-08 · Dal: `master` (ana checkout, push yok) · Yürütücü: çocuk oturum
Plan: `docs/superpowers/plans/2026-12-08-defter-disa-aktarma.md` (6 görev)
Spec: `docs/superpowers/specs/2026-12-08-ozellik-butunlugu-design.md` §4.2 + §6 P0-3
Başlangıç: `1af150b` · Bitiş (kod): `f2cdf51` · Rapor commit'i bu dosyayı ekleyen commit.

## 1. Ne yapıldı

1. **Saf dışa aktarma çekirdeği** — `src/lib/notebook-export.ts`:
   `renderNotebookMarkdown`, `renderNotebookHtml`, `slugify`. Markdown'da başlık köşeli
   parantezleri ve `<`/`>`/`&` kaçırılır, satır sonu tek satıra iner; not satır sonları
   korunur. HTML'de tüm kullanıcı metni (başlık, yazar, gövde, not, etiket) `escapeHtml`'den
   geçer. Yalnız `http(s)` URL bağlantı/görsel olur; `javascript:` ve yerel yollar düz metin
   olarak yazılır (yerel görselde yalnız dosya adı — kullanıcı adı sızmaz). HTML A4 +
   `@media print` taşır, serif gövde, çevrimdışı (uzak font yok). `slugify` Türkçe
   karakterleri ASCII'ye indirir (`Yemek › Tatlı` → `yemek-tatli`).
   Dışa aktarma sayfadaki okunabilir defteri taşır: başlık, yazar, gövde metni, not,
   etiketler, görseller, link.
2. **Defter sorgusuna arama** — `listNotebookItems(categoryId, limit, offset, sort, q)`.
   Süzme üretimi saf SQL katmanına alındı: `items-sql.ts` → `buildNotebookFilter`.
   `q` Türkçe katlamadan (`normalizeSearchText`) ve `escapeLike`'dan geçer; `%`/`_`
   joker değildir. LIMIT/OFFSET indeksleri `params.length`ten türer; kategori + q
   birlikte çalışır. Kategori süzmesi `EXISTS` ile kurulur: bir kayıt iki kategoriye
   bağlı kalsa bile satır ve sayım çoğalmaz (birleştirme sonrası oturum içi durum).
3. **Özeti elle düzenleme** — `NotebookView`: `Düzenle` / `Özet yaz` → `Textarea` →
   `Kaydet` / `Vazgeç`. Elle kayıt `saveCategorySummary(id, text, null)` yazar ve
   `Notice` "Özet kaydedildi." der; hata `Notice` "Özet kaydedilemedi." ile görünür.
   AI "Özeti yenile", mevcut özet elle yazılmışsa (`model = null`) önce `ConfirmDialog`
   ister; onay yoksa AI yazmaz. AI kapalıyken elle yazma yine çalışır; özet yoksa
   deterministik sayısal özet gösterilir. `Sınıflandırılmamış` sayfası şema gereği özet
   taşımaz.
4. **Dışa aktarma + yazdırma** — sağ üstte tek `Dışa aktar` menüsü: `Markdown`, `HTML`,
   `Yazdır`. Veri 48'lik sayfa değil, seçili kategori düğümünün tüm alt ağacıdır; tek
   sorgu, 5000 kayıt sınırı, aşılırsa `Notice` "İlk 5000 kayıt dışa aktarıldı." (sayı
   `EXPORT_LIMIT`ten türer). Etkin arama varsa arama süzmesi de uygulanır. Özet ve satırlar
   dışa aktarma anında kaynaktan okunur; kategori değişimiyle sayfa yüklemesi arasındaki
   eski özet dosyaya yazılmaz. Dosya seçimi Rust'tadır (`export_backup`); renderer yol
   görmez. `Yazdır` HTML'i gizli `iframe`'e yazar, yazdırma penceresini açar; 5 sn içinde
   yüklenmezse "Yazdırma engellendi; HTML olarak dışa aktarıp tarayıcıda aç." uyarısı
   verir. PDF ayrı motor değil, tarayıcı yazdırmasından "PDF olarak kaydet"tir.
5. **Defter içi arama kutusu** — sağ üstte `Defterde ara` girdisi + temizle; 250 ms
   debounce, SQL'de `q`. Sonuç yoksa "Bu sayfada kayıt yok." değil **"Bu sayfada
   eşleşen kayıt yok."** ve `Aramayı temizle`. Arama seçim/sıralama değişince korunur,
   sayfa 0'a döner; sıralama/arama yarım özet taslağını çöpe atmaz (editör yalnız
   kategori değişince kapanır).
6. **Sözleşmeler** — root `DESIGN.md`'ye "Defter (bağlayıcı)" bölümü (özet kaynakları ve
   hata bildirimi, sayfa eylemleri, kapsam/5000, arama, kaçış, `Sınıflandırılmamış`
   istisnası); `PRODUCT.md` Operating Context'e defter dışa aktarma/arama gerçeği eklendi.
7. **Taze-bağlam inceleme + düzeltme turu** — Critical yok. 3 Important ve seçilen
   minörler RED→GREEN kapatıldı (bkz. §6b).

## 2. Çalıştırılan komutlar ve sonuçları

| Komut (cd jointvault) | Sonuç |
|---|---|
| `npx vitest run src/lib/notebook-export.test.ts` (kırmızı) | FAIL — `Cannot find module './notebook-export'` (exit 1) |
| `npx vitest run src/lib/notebook-export.test.ts` | **PASS 9/9** (exit 0) |
| `npx vitest run src/lib/db/notebook-sql.test.ts` (kırmızı) | FAIL — `buildNotebookFilter is not a function` (exit 1) |
| `npx vitest run src/lib/db/notebook-sql.test.ts` | **PASS 14/14** (exit 0) |
| `npx vitest run src/components/NotebookView.test.tsx` (kırmızı, görev 3) | FAIL — `düğme yok: Düzenle` (exit 1) |
| `npx vitest run src/components/NotebookView.test.tsx` (görev 3) | **PASS 3/3** (exit 0) |
| `npx vitest run src/components/NotebookView.test.tsx` (kırmızı, görev 4) | FAIL — `düğme yok: Dışa aktar` (exit 1) |
| `npx vitest run src/components/NotebookView.test.tsx` (görev 4) | **PASS 6/6** (exit 0) |
| `npx vitest run src/components/NotebookView.test.tsx` (kırmızı, görev 5) | FAIL — arama girdisi `null` (exit 1) |
| `npx vitest run src/components/NotebookView.test.tsx` (görev 5) | **PASS 7/7** (exit 0) |
| `npx vitest run` (üç dosya, inceleme düzeltmeleri öncesi kırmızı) | FAIL 11 test — gövde metni, Notice, taslak, kaçış, çift satır (exit 1) |
| `npx vitest run` (üç dosya, düzeltme sonrası) | **PASS 33/33** (exit 0) |
| `npx vitest run ... -t "dışa aktarma özeti..."` (I-3 kırmızı kanıtı) | FAIL — dosyada `Taze özet` yok (exit 1), sonra PASS |
| `npm run typecheck` (her görev sonunda) | exit 0 |
| `npm run check` (faz kapısı, düzeltmeler sonrası) | **PASS — 56 dosya / 546 test, exit 0** |
| `npm run build` | **PASS**, `✓ built in 965ms`, exit 0 |
| `cargo test` | **Çalıştırılmadı** — Rust'a dokunulmadı |

Kırmızı→yeşil: her görevde test önce gerçekten kırmızı görüldü, sonra kod yazıldı;
inceleme düzeltmelerinin her biri için de kırmızı kanıtı alındı (I-3 için kod geçici
olarak eski haline alınıp kırmızı görüldü, sonra geri kondu).

## 3. Eklenen testler ve neyi çiviyorlar

`src/lib/notebook-export.test.ts` (9):
- `markdown başlık, özet, kayıt ve linkleri taşır` — başlık, özet, kaçırılmış köşeli
  parantezli link, etiket, yazar ve gövde metni.
- `markdown başlıkta HTML ve satır sonunu etkisizleştirir` — `<b>` kaçırılır, başlıktaki
  satır sonu linki bölmez; gövdedeki `<b>` de kaçırılır.
- `notu satır sonlarıyla korur, görselleri listeler` — çok satırlı not girintili devam,
  başlıksız kayıtta URL başlık, yerel görselde yalnız dosya adı.
- `http(s) olmayan URL bağlantıya çevrilmez` — `javascript:` markdown linki olmaz.
- `özel karakterleri escape eder` — `<script>alert(1)</script>` ham geçmez,
  `&lt;script&gt;`, `&amp;b=2`.
- `yalnız http(s) görselleri gömer, yerel yolu metin yazar` — `<img src="C:` yok,
  dosya adı `x.png` yazılır, yazar/gövde escape edilir.
- `javascript: URL href olarak yazılmaz` — HTML `href` üretilmez.
- `Türkçe karakterleri ASCIIye indirir` / `boşluk ve noktalama yerine tek tire koyar`
  — `slugify`.

`src/lib/db/notebook-sql.test.ts` (14; 9 yeni):
- `kaynak: sorgu q parametresini saf süzme üretecine verir` — client.ts `q = ''`,
  `buildNotebookFilter(` ve `params.length` sözleşmesi.
- `q yalnız eşleşen satırları döndürür`, `Türkçe katlama: PİZZA da pizza ile eşleşir`,
  `kategori filtresi ve q birlikte çalışır`, `q boşken kategori filtresi tek başına
  çalışır`, `LIKE jokerleri kaçırılır: % her satırı eşleşmez`, `boşluktan ibaret q
  filtre uygulamaz` — gerçek `node:sqlite` üzerinde üretim SQL'i ve `$N` aritmetiği.
- `sayım ve satır aynı süzmeden geçer; q sayımı da süzer` — "N kayıt" ve 5000 uyarısının
  kaynağı olan COUNT sorgusu.
- `kategori ağacında çift atama satırı çoğaltmaz` — p1 iki kategoriye bağlıyken sayfa
  tek satır, COUNT 2 döner (EXISTS).

`src/components/NotebookView.test.tsx` (10, happy-dom + createRoot):
- `Düzenle → Textarea → Kaydet, özeti model=null ile kaydeder` — çağrı argümanı
  `('c1', 'Elle yazılan özet.', null)`, `Notice` metni, editörün kapanması.
- `Vazgeç taslağı atar, kaydetmez` — kayıt yok, eski özet duruyor.
- `elle yazılan özetin üstüne AI ancak onayla yazar` — önce onay diyaloğu; `Vazgeç`
  AI'yı çağırmaz, `Yenile` çağırır.
- `özet kaydı başarısızsa Notice ile söyler, taslağı korur` — hata görünür, taslak durur.
- `sıralama değişince yarım özet taslağı korunur` — editör kapanmaz.
- `dışa aktarma özeti sayfa durumundan değil kaynaktan okur` — sayfada "Eski özet"
  görünürken kaynak "Taze özet" dönerse dosyaya taze olan yazılır.
- `Dışa aktar menüsü Markdown, HTML ve Yazdır sunar; Markdown dosyaya yazılır` —
  `export_backup` çağrısı `{ content, suggestedName: 'yemek.md', filterName: 'Markdown',
  extensions: ['md'] }`; kapsam `('c1', 5000, 0, 'new', '')`; dosyada gövde metni ve
  yazar var.
- `HTML dışa aktarır ve yazdırma için gizli iframe kurar` — `<!doctype html>`, srcdoc,
  yazdırmanın dosya seçici açmaması.
- `5000 kayıt sınırı aşılırsa uyarır` — total 6000 → `İlk 5000 kayıt dışa aktarıldı.`
- `q ile SQL arar, eşleşme yoksa ayrı durum gösterir ve arama seçimde korunur` —
  `('c1', 48, 0, 'new', 'pizza')`, "Bu sayfada eşleşen kayıt yok.", `Aramayı temizle`,
  dışa aktarmada da `('c1', 5000, 0, 'new', 'pizza')`.

## 4. Elle senaryolar (Task 6)

| # | Senaryo | Sonuç |
|---|---|---|
| 1 | Kategori → 20 kayıt → Dışa aktar → Markdown | **Kısmen**: OS dosya seçici ve Tauri GUI açılamadı. İçerik üretimi gerçek SQLite + 1200 kayıtla doğrulandı (`C:\Users\Serhat\AppData\Local\Temp\opencode\defter-export-sample.md`): başlık, özet, yazar, gövde metni, linkler, etiketler var. `export_backup` çağrısı bileşen testinde birebir çivili. |
| 2 | HTML dışa aktar → tarayıcıda aç → yazdır → PDF | **PASS (tarayıcı)**: aynı örnek HTML headless Edge'de açıldı — başlık `Yemek › Tarifler › Akşam`, 1200 `<article>`, ilk gövde örneği `Süt kaynatılır… Bu kaydın tam metni 299.`, `@media print` bulundu, 0 JS hatası, 0 diyalog; A4 PDF **1.039.472 bayt** üretildi (`defter-export-sample.pdf`). Tauri içi yazdırma diyaloğu GUI olmadığı için çalıştırılmadı. |
| 3 | Özet yaz → kaydet → kapat/aç → kalıcı | **Kısmen**: GUI yeniden başlatma çalıştırılmadı. Bileşen testi kaydın `(id, metin, null)` ile yapıldığını ve hatanın görünür olduğunu çiviliyor; yazma yolu önceden beri kullanılan `saveCategorySummary` upsert'idir ve değişmedi (AI özetleri de aynı yolu kullanıyor). |
| 4 | Arama "pizza" → yalnız eşleşenler; temizle → tüm sayfa | **PASS**: gerçek SQLite'da 1200 kayıtta `PİZZA` → 600 eşleşme; bileşen testinde q, boş durum ve temizleme çivili. |
| 5 | 1000+ kayıtta dışa aktarma süresi < 5 sn | **PASS**: 1200 kayıt, gövde metni dahil tek sorgu + Markdown + HTML **20 ms** (node:sqlite, bellek-içi), MD 288 KB, HTML 486 KB. Tauri IPC payı birkaç ms. |

Ek güvenlik kanıtı (gerçek tarayıcı, son renderer): `<script>`, `<img onerror>`,
`<iframe srcdoc>`, `javascript:` URL, `<svg onload>`, yazar ve gövdede `<script>` içeren
HTML headless Edge'de açıldı — `window.__xss` `null`, 0 diyalog, `href="javascript:"` ve
`javascript:` görsel yok, yerel yol (`C:\resim`) dosyaya sızmıyor.

## 5. Doğrulanamayanlar (dürüst liste)

- Tauri GUI açılmadı: OS "farklı kaydet" diyaloğu, uygulama içi yazdırma penceresi ve
  özetin uygulama kapanışından sonra kalıcılığı **elle** denenmedi. İlk ikisinin
  renderer tarafı bileşen testinde, içerik üretimi gerçek SQLite + tarayıcıda kanıtlandı;
  üçüncüsü değişmeyen DB upsert yoluna dayanır.
- 5000 satırlık gerçek IPC/memory ölçümü yapılmadı; 1200 kayıtla 20 ms ölçüldü.
- Dar pencere (640–900 px) görsel yerleşimi ölçülmedi; başlık `flex-wrap` ile akar,
  menü/girdi sarmalanır, ama ekran görüntüsü alınmadı.
- `prefers-reduced-motion` bu fazda yeni hareket eklemedi (mevcut geçişler korunur);
  ayrı ölçüm yapılmadı.
- `export_backup`'ın async komut içinde `blocking_save_file()` kullanması: mevcut ve
  bu fazda dokunulmadı; yalnız elle GUI testiyle görülebilir.

## 6. Kararlar / plan sapmaları

1. **`jointvault/DESIGN.md` → root `DESIGN.md`**: AGENTS.md bağlayıcı sözleşmeleri kökte
   konumlandırıyor; plan yolu eskiydi.
2. **SQL testi**: plan `listNotebookItems`ı doğrudan çağırmayı söylüyordu; `client.ts`
   Tauri SQL eklentisine bağlı olduğu için Node'da import edilemiyor. Süzme üretimi
   repodaki mevcut saf SQL katmanına (`items-sql.ts` → `buildNotebookFilter`) alındı;
   test gerçek SQLite'ta aynı `$N` aritmetiğini çalıştırıyor, ayrıca client.ts'in
   üreteci çağırdığını ve `params.length` kullandığını kaynak-metin olarak çiviliyor.
3. **Dışa aktarma ve arama**: etkin (debounce edilmiş) arama dışa aktarmaya da uygulanır;
   arama yokken kapsam seçili kategori ağacının tamamıdır.
4. **Güvenlik sıkılaştırması**: `http(s)` olmayan URL'ler iki biçimde de düz metin;
   Markdown başlığında ve gövdesinde `<`/`>` kaçırılır — planın "escape" kriterinin
   üstünde, `javascript:` href/src üretimini tamamen kapatır.
5. **Yazdırma geri dönüşü**: 5 sn içinde iframe yüklenmezse CSP/engel uyarısı verilir;
   planın "CSP engellerse Notice" kriterini sessiz başarısızlığa bırakmadan karşılar.
6. **Kategori süzmesi JOIN → EXISTS**: bir kayıt iki kategoriye bağlı kaldığında
   (birleştirme sonrası oturum içi durum) satır ve sayım çoğalmasın diye; dışa aktarmaya
   kopya kayıt yazılmaz.
7. **Yerel görsel yolu**: dosya adı yazılır (DESIGN'daki "dosya adı" kuralı); tam yol
   paylaşılan dosyada kullanıcı adını sızdırıyordu.

## 6b. Taze-bağlam inceleme ve düzeltme turu

Bağımsız CodeReviewer `1af150b..8df22d9` paketini ve HEAD kaynaklarını inceledi:
**Critical yok; güvenlik bulgusu yok.** 3 Important — üçü de RED→GREEN kapatıldı:

- **I-1 Dışa aktarma gövde metnini düşürüyordu.** Sayfada görünen `content_text` ve
  `author` dosyaya girmiyordu; "okunabilir defter" yalnız link listesi oluyordu.
  `NotebookExportItem`'a `content`/`author` eklendi, Markdown gövde ve HTML `.content`
  olarak yazılıyor; testte 1200 kayıtlı örnekte gövde satırı doğrulandı.
- **I-2 Özet kaydı hatası görünmüyordu.** `setError` yalnız `loadState === 'error'` iken
  çiziliyordu. Her iki catch artık `Notice` (tone error) basıyor; test taslağın ve
  hatanın görünür kaldığını çiviliyor.
- **I-3 Eski kategori özeti dosyaya yazılabiliyordu.** `collectExport` özeti sayfa
  durumundan okuyordu; kategori değişimi ile yükleme arasında eski metin gidiyordu.
  Özet ve satırlar dışa aktarma anında kaynaktan (`getCategorySummary`) okunuyor; test
  sayfada "Eski", kaynakta "Taze" varken dosyaya "Taze"nin gittiğini çiviliyor
  (düzeltme geçici geri alınarak kırmızı doğrulandı).

Minörlerden seçilenler kapatıldı: Markdown başlığında/gövdesinde HTML kaçışı ve satır
sonu (M-4), sıralama/aramada özet taslağının korunması (M-5), dışa aktarmanın sayfayla
aynı `appliedQuery` süzmesini kullanması (M-6), yerel görselde dosya adı (M-8), 5000
metninin sabitten türetilmesi (M-9), `Sınıflandırılmamış` özet istisnasının DESIGN'a
yazılması (M-10), JOIN kopyalarının EXISTS ile kök-neden giderilmesi (M-11) ve eksik
testler (M-12: limit/offset 0, COUNT, çift atama, Markdown kaçışı, kayıt hatası, taslak,
taze özet). Ertelenen minörler §8'de.

## 7. Commit listesi

| Commit | İçerik |
|---|---|
| `8212a91` | feat(defter): markdown/html dışa aktarma çekirdeği |
| `26dd352` | feat(defter): sayfa içi arama |
| `bae6882` | feat(defter): özeti elle düzenle |
| `2e25437` | feat(defter): markdown/html/yazdır |
| `184334a` | feat(defter): arama kutusu |
| `8df22d9` | fix(defter): aktarma sınır durumları |
| `f2cdf51` | fix(defter): inceleme bulguları (I-1..I-3) |
| bu commit | docs(defter): dışa aktarma fazı raporu |

## 8. Ertelenenler

- **`slugify` uzunluk/Windows ayrılmış ad koruması**: çok uzun kategori yolu veya
  `CON`/`AUX` gibi adlar dosya diyaloğunda reddedilebilir; ad kullanıcı tarafından
  diyalogda değiştirilebilir. Gerekirse `slice(0, 60)` + ayrılmış ad öneki.
- **Tüm arşivin etiketlerini çekme**: `getAllTagsByItem(ids)` 5000 kimlikle 999
  değişken sözleşmesini aşar; parçalı çekim (13 tur) bu ölçekte kazanç sağlamıyor.
- **5000 satırlık gerçek IPC/memory ve Tauri içi yazdırma/dosya diyaloğu**: GUI/ölçüm
  ortamı yok; tarayıcı PDF'i ve birim testleriyle sınırlı kanıt.
- PDF sayfa kapağı/özel düzeni: spec P0-3 kapsamında değil; tarayıcı yazdırması yeterli.
- Yerel görsellerin dosyaya gömülmesi: taşınabilir değil; dosya adı metni bilinçli.
- 5000 üstü kayıtların parçalı/akışlı dışa aktarımı: sınır + uyarı onaylanmış karar;
  ihtiyaç doğarsa ayrı iş.
