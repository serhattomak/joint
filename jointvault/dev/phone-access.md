# Telefon erişimi (v1)

Aynı ağdaki telefonun, PC'de çalışan JointVault'a dosya göndermesini ve PC'deki
indirmeleri görmesini sağlar. Sunucu yeni değildir: mevcut axum köprüsü
(`127.0.0.1:48120`) genişletilir; ikinci bir port açılmaz.

> **HTTPS yok (v1).** Trafik düz HTTP'dir. Yalnız güvendiğiniz ağlarda açın.
> **v3 kararı:** Telefon erişimi bilinçli olarak HTTP'de kalır; HTTPS/PWA kapsam
> dışıdır (bkz. "v3 kararları").
> Arayüz bunu her zaman yazar: "Güvenilmeyen ağlarda kullanmayın".

## Açma / kapama

- Varsayılan **kapalı**. Kapalıyken köprü yalnız `127.0.0.1:48120` dinler;
  telefondan erişilemez.
- Açıkken köprü `0.0.0.0:48120` dinler (LAN). Açma/kapama **çalışma anında**
  etkilidir: dinleyici kibarca kapanır, yeni adresten yeniden açılır. Uygulama
  yeniden başlatılmaz.
- İlk açılışta Windows Güvenlik Duvarı sorabilir; özel ağda izin verin.
- Ayar dosyası: `<app config>/phone_access.json` → `{"enabled": true|false}`.
  (Windows'ta `%APPDATA%\com.joint.vault\`.)

## Masaüstü arayüzü için Tauri komutları

| Komut | Döner |
|---|---|
| `phone_access_status()` | `{ enabled, lanUrl?, deviceCount }` |
| `phone_access_set_enabled(enabled)` | aynı yapı (ayar yazılır, dinleyici değişir) |
| `phone_access_pair_info()` | `{ url, code, expiresAt, qrSvg }` — erişim kapalıysa Türkçe hata |
| `phone_access_devices()` | `[{ id, name, createdAt, lastSeenAt }]` (epoch ms) |
| `phone_access_revoke(deviceId)` | `()` — token hemen geçersizleşir |

`phone_access_pair_info` çağrıldığında geçerli bir kod varsa **aynısını** döner
(QR ekranda sabit kalır), yoksa yeni kod üretir. Kod **2 dakika** geçerlidir ve
**tek kullanımdır**. 10 hatalı denemeden sonra kod yanar.

## Masaüstü arayüzü

- **Ayarlar → Telefon erişimi:** varsayılan kapalı anahtar; açıkken QR, eşleşme
  adresi, 8 haneli kod ve 2 dakikalık geri sayım. Süre dolunca "Yeni kod".
  Cihaz listesi ad + son görülme gösterir; "İptal" onay ister.
- **İndirme Yöneticisi:** telefon kaynaklı satırlar `downloads.source` (göç 11)
  üzerinden "Telefon · <cihaz adı>" etiketiyle görünür.
- **Pencere:** telefon erişimi açıkken pencere [X] ile kapatılsa bile uygulama
  tepside çalışmaya devam eder (kapatma tercihi `quit` olsa da). Erişim kapalıyken
  mevcut kapatma tercihi aynen geçerlidir.
- Düz HTTP uyarısı bölümde her zaman görünür.

## Telefon sayfası

`http://<lan-ip>:48120/` (ve eşleşme için `/pair#<kod>`) gömülü tek sayfadır
(`src-tauri/src/phone_page.html`, `include_str!`). PWA/service worker yoktur.
Sayfa Türkçedir, sistem temasını izler, 360px'ten itibaren mobil önceliklidir,
dokunma hedefleri ≥44px'tir.

- Eşleşme kodu QR'den ya da elle girilir; cihaz adı sorulur. `/pair#<kod>`
  adresinde eşleşme kendiliğinden başlar; hash yoksa form gösterilir.
- Üç sekme: **Gönder · Kütüphane · Transferler**. Cihaz token'ı yokken sekmeler kilitlidir.
  (v4'te dördüncü sekme **Gelen** eklendi; bkz. "v4 sözleşmesi".)
- **Gönder › Bağlantı:** link yapıştırılır, formatlar otomatik gelir. Varsayılan
  "En iyi kalite (otomatik)". Düz dosya linkinde format kavramı yoktur.
- **Gönder › Dosya:** çoklu seçim, sıralı yükleme, dosya başına yüzde ve iptal.
  Yükleme parçalıdır; kopmada HEAD ile kaldığı yerden sürer. Koleksiyon seçimi
  arşiv kaydına işlenir.
- **Kütüphane:** arama, tür/kategori/koleksiyon filtreleri, kapak ızgarası,
  sonsuz kaydırma. Detayda video/ses oynatıcı (Range) ve görsel görüntüleyici vardır;
  "Telefona indir" akışı başlatır.
- **Transferler:** Tümü / Süren / Tamamlanan filtresi; tamamlanan dosya "Telefona
  indir" ile alınır.
- PC'ye ulaşılamazsa üstte bant çıkar ve durum 5 saniyede bir yeniden denenir;
  çevrimdışıyken ağ eylemleri pasiftir.

Cihaz token'ı telefonun `localStorage`'ında tutulur. PC'den cihaz iptal edilirse
sonraki istek 401 alır ve sayfa "yeniden eşleştirin" der.

## HTTP uçları

Tüm `/phone/*` uçları (eşleşme hariç) `Authorization: Bearer <cihaz token>`
ister. Host kapısı: `Host` ya loopback ya da (erişim açıkken) bu makinenin LAN
IP'si olmalı — DNS-rebinding koruması budur. Telefon sayfası çağrılarında
`Origin` varsa same-origin olmalıdır.

| Uç | Gövde / sorgu | Döner |
|---|---|---|
| `GET /`, `GET /pair` | — | gömülü mobil sayfa |
| `POST /phone/pair` | `{code, deviceName}` | `{token, deviceId, deviceName}` |
| `GET /phone/state` | — | `{enabled, version, deviceName}` |
| `POST /phone/upload` | multipart, alan adı `file` (çoklu) | `[{id, filename, size, status, error?}]` |
| `POST /phone/url` | `{url, formatId?}` | `{jobId}` (202) |
| `GET /phone/formats?url=…` | — | `[{id, label, filesize}]`; düz dosyada `[]` |
| `GET /phone/transfers` | — | `[{id, title, status, progress?, size?, completedAt?, fileId?}]` |
| `GET /phone/file/:id` | `Range` destekli | dosya akışı (200/206) |

`formatId`: `auto` · `audio` · `360`/`480`/`720`/`1080`/`1440`/`2160`.
`formatId` **yoksa** link düz dosya sayılır ve turbo motora gider; varsa mevcut
yt-dlp kuyruğu kullanılır. Format listesi yalnız HTML sayfa linklerinde dolar
(Content-Type `text/html`); doğrudan dosya linki `[]` döner.

## Token kapsamı

- Eklentinin köprü token'ı (`bridge_token`) **yalnız** eklenti rotalarına
  (`/collect`, `/download`, `/formats`, `/cookies`) girer.
- Cihaz token'ı **yalnız** `/phone/*` rotalarına girer.
- İki yön de 401'dir; testler bunu çiviler (`phone::tests`).

Cihaz token'ları düz metin saklanmaz: `phone_devices.json` içinde yalnız
`sha256` özeti bulunur. Token 128 bit rastgele hex'tir.

## Yükleme davranışı

- Hedef: `<indirme klasörü>/Telefon/`. Yol `paths.rs` izinli kök kapısından geçer.
  Link indirmeleri de (düz dosya ve medya) aynı klasöre iner; PC içi indirmeler
  kökte kalır.
- Gövde belleğe alınmaz; parça parça (`stream-to-disk`) yazılır. Önce
  `<ad>.jv-part` dosyası oluşturulur, bitince asıl ada taşınır; yarıda kalan
  yükleme parça dosyasını bırakmaz.
- Ad çakışmasında **üzerine yazmaz**: `ad (2).uzantı`, `ad (3).uzantı`…
  (masaüstünün `unique_path` kuralıyla aynı çekirdek).
- Bitişte `downloads` tablosuna kaynak `telefon:<cihaz adı>` ile satır düşer.
  Bu, `downloads` tablosuna eklenen tek `source TEXT NULL` kolonudur (göç 11).
- Disk doluysa hata Türkçedir: "Diskte yeterli yer yok. Yer açıp yeniden deneyin."

## Link gönderimi

- Yeni indirme motoru yoktur: düz dosya `turbo_start_download`'a, medya
  `download_media` (yt-dlp) kuyruğuna gider.
- Bilinen medya siteleri (YouTube, Instagram, TikTok, X vb.) ve HTML yanıtı
  veren linkler içerik türüne bakılmadan yt-dlp'ye gider; sayfa HTML'i hiçbir
  koşulda dosya olarak kaydedilmez.
- Telefon kaynaklı transferde ana pencere öne gelir (`tray::raise_main_window`).
- İlerleme `turbo-download-progress` / `download-progress` olaylarından okunur ve
  telefonun gördüğü satır canlı tutulur; bitişte `downloads` satırı güncellenir.

## Bilinen sınırlar (v1)

- HTTPS/TLS yok; kimlik doğrulama düz metin Bearer'dır (LAN içinde).
- Yükleme devam ettirme (resume) yok; kopan yükleme baştan başlar.
- WebSocket yok; telefon 2 sn'de bir yoklar.
- "Telefona indir" dosyayı belleğe alıp blob olarak indirir; çok büyük dosyalarda
  telefon tarayıcısının belleğini zorlar.
- Medya linklerinde yt-dlp'nin birleştirme adımı ffmpeg ister (PC'de kurulu
  değilse satır hata verir: `BILESEN_EKSIK`).
- LAN IP tespiti IPv4 varsayılan rotadan yapılır; çok arayüzlü/özel ağlarda
  yanlış arayüz seçilebilir. `0.0.0.0` dinlendiği için erişim yine çalışır,
  yalnız QR'daki adres yanlış olabilir.
- Mobil sayfa sistem yazı tipini kullanır (masaüstünün gömülü Inter'i ayrı
  servis edilmedi; asset hattı kurulmadı).
- Masaüstü arayüzü (Ayarlar bölümü, cihaz listesi, indirme kaynak etiketi)
  ayrı iş olarak eklendi; Tauri komutları yukarıdaki gibidir.
- Arşiv geri yükleme/sıfırlama sonrası telefon sunucusunun veritabanı havuzu eski
  dosyayı tutabilir; telefon transferleri tuhaf davranırsa uygulamayı yeniden
  başlatın.

## Doğrulama

```
cargo test --lib            # birim testleri (kod, kapsam, ad çakışması, Host)
npm run check               # typecheck + lint + test
npm run verify:phone        # uygulama CDP ile açıkken uçtan uca sonda
npm run verify:phone-ui     # Ayarlar/QR/cihaz/indirme etiketi arayüz sondası
```

`verify:phone`, köprüyü ve uygulamayı ayakta varsayar (diğer sondalar gibi
`JV_CDP`, varsayılan `http://127.0.0.1:9222`). Erişimi açar, eşleşir, dosya
yükler, çakışmayı, transfer listesini, Range indirmeyi, yerel fixture ile düz
dosya linkini ve cihaz iptalini ölçer; sonunda ayarları ve test dosyalarını geri
alır.

## v2 backend (kütüphane + kararlı adres + resume)

v1 sözleşmesi yukarıda aynen geçerlidir; aşağıdakiler eklenmiştir.

### Kararlı adres (mDNS)

- Telefon erişimi açıkken LAN'da **`jointvault.local`** yayınlanır (mdns-sd;
  ikinci port yok, aynı `48120`).
- Host kapısı `jointvault.local:48120`'yi **yalnız erişim açıkken** kabul eder;
  yabancı adlar reddedilir (DNS-rebinding koruması korunur).
- `phone_access_pair_info().url` yayın açıksa mDNS adını, kurulamadıysa LAN IP'sini
  kullanır. QR biçimi değişmez: `http://<adres>:48120/pair#<8 hane>`.
- `phone_access_status()` ek alanları: `mdnsHost` (yayın açıksa ad) ve
  `mdnsError` (yayın kurulamadıysa Türkçe neden). `phone_access_pair_info()`
  ek olarak `mdns: bool` döner.

### Yeni Tauri komutları

| Komut | Döner |
|---|---|
| `phone_access_pair_status()` | `{codeActive, expiresAt?, lastPairedDevice?}` — kod üretmez; masaüstü canlı tazeler |
| `phone_access_rename_device(deviceId, name)` | `{id, name, createdAt, lastSeenAt}` |

Eşleşme tüketilince (kod kullanılınca) `codeActive` false'a düşer.

### Kütüphane uçları (cihaz token'ı)

| Uç | Sorgu | Döner |
|---|---|---|
| `GET /phone/taxonomy` | — | `{categories:[{id,name,parentId,count}], collections:[{id,name,count}]}`; sayılar alt ağacı kapsar |
| `GET /phone/library` | `q`, `type`, `categoryId`, `collectionId`, `offset`, `limit` | yerel dosyası olan kayıtlar: `[{id,title,kind,size,duration,thumbUrl,streamUrl,createdAt}]` |
| `GET /phone/library/:id` | — | detay: mevcut alanlar + `kind,size,extension,fileName,localPath,source,categories,thumbUrl,streamUrl` |
| `GET /phone/thumb/:id` | — | küçük görsel; yoksa ffmpeg ile üretilir ve `<app data>/phone_thumbs/<sha256(id)>.jpg` önbelleğine yazılır; video için üretilemezse 404 (görselde orijinal servis edilir) |
| `GET /phone/media/:id` | `Range` | video/ses/görsel akışı (200/206), dosya belleğe alınmaz |

`thumb`, `media` ve `file` uçları, tarayıcı medya öğelerinin istek başlığına Bearer
ekleyememesi yüzünden **`?token=<cihaz token>`** sorgusunu da kabul eder (yalnız GET;
başlık varsa o kazanır). Host ve Origin kapıları değişmez.

`type`: `video` · `audio` · `image` · `other` (dosya uzantısından). `limit`
varsayılan 48, en fazla 100. Kategori filtresi alt ağacı kapsar. `q` başlık,
URL, not, kaynak ve platform üzerinde Türkçe katlamalı arar.

### Parçalı (resume) yükleme

| Uç | Gövde / sorgu | Döner |
|---|---|---|
| `POST /phone/upload/init` | `{filename, size, collectionId?}` | `{uploadId}` (201 değil, 200) |
| `PUT /phone/upload/:uploadId?offset=N` | parça gövdesi (en fazla 8 MB) | `{received}` |
| `HEAD /phone/upload/:uploadId` | — | `{received,size}` + `x-upload-received` / `x-upload-size` başlıkları |
| `POST /phone/upload/:uploadId/complete` | — | `{id, itemId}` |

- Offset sıralı olmalı: `offset != received` → **409** (`{error, received}`).
- Toplam boyut 32 GB'ı, tek parça 8 MB'ı aşamaz; disk alanı önceden kontrol edilir.
- Dosya `<ad>.jv-part` altında birikir; complete'te asıl ada taşınır. Ad çakışması
  v1 kuralıyla aynıdır (`ad (2).uzantı`).
- Oturumlar bellekte; 24 saat dokunulmayan parçalar silinir. Uygulama açılışında
  `Telefon/` altında 24 saatten eski artık `.jv-part` dosyaları temizlenir
  (oturumlar kalıcı değil; süren bir yükleme kesilmez).
- Eski `POST /phone/upload` (multipart) aynen çalışır; iki yol da aynı arşiv
  kaydını üretir. Multipart'ta opsiyonel `collectionId` metin alanı dosyalardan
  **önce** gelmelidir.

### Arşiv kaydı

Yükleme tamamlanınca `items` tablosuna kayıt düşer:

- `url = telefon://dosya/<içerik sha256>`, `local_path = dosya yolu`,
  `download_status = 'done'`, `platform = 'other'`, `source = 'telefon:<cihaz adı>'`,
  `title` = uzantısız dosya adı, `search_text` = Türkçe katlamalı arama metni.
- Aynı içerik ikinci kez yüklenirse **yeni kayıt açılmaz**; var olan `itemId`
  döner (fiziksel dosya yine yazılır, ad çakışması kuralı korunur).
- `collectionId` geçerliyse (`collections` tablosunda varsa) kayıt koleksiyona bağlanır.
- Video/görsel için küçük görsel arka planda üretilir (madde 3'teki önbellek).
- `downloads` satırı v1'deki gibi `source = telefon:<cihaz>` ile ayrıca düşer;
  İndirme Yöneticisi davranışı değişmez. PC içi indirmelerde hiçbir davranış değişmez.

### Şema

- Göç **12**: `items.source TEXT NULL`. Yeni arşivlerde `schema.sql` de taşır.
  Başka tablo/kolon değişikliği yok.

### Bilinen sınırlar (v2)

> Aşağıdaki ilk üç madde **v3'te kapandı**: süre önbelleği, eşzamanlı
> tekilleştirme ve LAN IP seçimi (bkz. "v3 sözleşmesi").

- `duration` şimdilik `null`: süre ölçümü her liste isteğinde ffprobe çalıştırmayı
  gerektirir; ölçüm önbelleği olmadan yapılmadı. **(v3'te kapandı.)**
- Kütüphane yalnız **yerel dosyası olan** kayıtları listeler (indirilmemiş linkler
  akışa uygun değildir). (v3'te de geçerli.)
- Aynı içerik eşzamanlı iki yüklemede tekilleştirme yarışı olabilir (tekil indeks yok).
  **(v3'te kapandı.)**
- İçerik özeti yükleme bitince dosya bir kez okunarak hesaplanır (büyük dosyada
  fazladan bir disk okuması). (v3'te de geçerli.)

## v3 sözleşmesi (telefon istemcisi)

v1/v2 sözleşmesi aynen geçerlidir; aşağıdakiler eklenmiştir.

### "Telefona indir" — doğrudan akış

- Kütüphane detayı `downloadUrl` döner: `/phone/media/<id>?download=1`.
- Bu uç dosyayı **belleğe almadan** `ReaderStream` ile akıtır; başlıklar
  `Content-Disposition: attachment; filename="..."; filename*=UTF-8''...` ve
  `Accept-Ranges: bytes` taşır. `Range` isteği **206** ve `Content-Range` döner.
- Telefon sayfası doğrudan bu adresi açar; `blob`/`createObjectURL` yoktur.
  Transfer satırındaki `/phone/file/<id>` de aynı attachment + Range yolundadır.
- Token `?token=` sorgusundan da kabul edilir (yalnız GET); başlık varsa kazanır.

### Telefondan düzenleme

| Uç | Gövde | Döner |
|---|---|---|
| `POST /phone/library/:id/favorite` | `{favorite?: boolean}` (yoksa toggle) | `{favorite}` |
| `POST /phone/library/:id/tags` | `{name}` | `{tags:[{id,name}]}` |
| `DELETE /phone/library/:id/tags/:tagId` | — | `{tags:[{id,name}]}` |
| `DELETE /phone/library/:id` | — | `{deleted:true}` |

- Favori ve etiket yazımları `deleted_at IS NULL` kaydı hedefler; silinmiş kayıt
  404 döner. Etiket adı kırpılır, boşlukları tekile iner, en fazla 40 karakter;
  aynı ad büyük/küçük harf farkıyla çoğalmaz.
- Silme P0-1 semantiğidir: yalnız `items.deleted_at` yazılır; kalıcı silme yoktur,
  dosya diskte kalır, ikinci silme hatasız. Kayıt kütüphane/detaydan düşer.
- Detay JSON ek alanları: `favorite`, `tags`, `downloadUrl`, `duration`.
  Kütüphane liste öğeleri `favorite` ve `duration` taşır.

### Süre önbelleği

- `items.duration_ms INTEGER NULL` (göç 14). Yükleme bitince video/ses için
  ffprobe bir kez ölçer; sonuç DB'ye yazılır. Kütüphane isteği ffprobe çalıştırmaz.
- Eski yerel kayıtlar için açılışta/açmada/ilk kütüphane isteğinde tek seferlik
  arka plan taraması (`duration_ms IS NULL`, en fazla 200 kayıt) doldurur.
- ffmpeg yoksa veya ölçüm başarısızsa `null` kalır; süre uydurulmaz.
- Telefon sayfası süreyi `m:ss` / `h:mm:ss` biçiminde gösterir; yoksa satır çizilmez.

### Eşzamanlı yüklemede tek kayıt

- `phone_uploads(content_hash TEXT PRIMARY KEY, item_id TEXT NOT NULL)` (göç 15;
  mevcut `telefon://dosya/<hash>` kayıtları backfill edilir).
- `archive_item` `BEGIN IMMEDIATE` transaction'ında önce `phone_uploads` + `items`
  join'ine bakar (`deleted_at IS NULL`); yoksa item'ı ve indeks satırını yazar.
  İki eşzamanlı yükleme sıraya girer; ikisi de aynı `itemId`'yi döndürür.
- Fiziksel dosya yine iki kez yazılır (ad çakışması kuralı korunur); `downloads`
  satırı yükleme başına düşer. Tekilleşen şey `items` arşiv kaydıdır.
- Çöpteki eski satır tekilleştirmeye girmez; yeniden yükleme yeni kayıt açar.

### LAN arayüz seçimi ve elle geçersiz kılma

- Arayüzler `if-addrs` ile numaralanır (mdns-sd'nin zaten kullandığı crate).
  Seçim sırası: `lanIp` → özel varsayılan rota → en iyi özel aday
  (192.168 > 10 > 172.16/12) → varsayılan rota → ilk aday.
- `phone_access.json` içine `{"enabled": true, "lanIp": "192.168.1.50"}` yazılır.
  Geçersiz/loopback/link-local değer yok sayılır; aç/kapat `lanIp`'yi silmez.
- Erişim açıkken Host kapısı **tüm** yerel IPv4 arayüzlerini kabul eder; QR ve
  mDNS seçilen IP'yi kullanır. Yabancı `Host` yine reddedilir (DNS-rebinding).
- Ayar dosyası: `<app config>/phone_access.json` (Windows:
  `%APPDATA%\com.joint.vault\`).

### Şema (v3)

- Göç **14**: `items.duration_ms INTEGER NULL`.
- Göç **15**: `phone_uploads` tablosu + mevcut telefon URL'lerinden backfill.
- Başka tablo/kolon değişikliği yok.

### Bilinen sınırlar (v3)

- HTTPS/TLS ve PWA/service worker yok; trafik düz HTTP, kimlik Bearer (LAN içi).
  **Karar verildi:** HTTP'de kalınır; PWA/HTTPS kapsam dışı (aşağıdaki "v3 kararları").
- WebSocket yok; telefon durumu 3 sn, transferler 2 sn yoklar.
- Silme kaydı çöpe taşır; telefondan kalıcı silme/çöp boşaltma yoktur.
- Etiket ekleme serbest metindir; telefon tarafında etiket önerisi/otomatik
  tamamlama yoktur.
- Süre yalnız ffmpeg varsa ölçülür; ffmpeg yoksa video/ses süresi boş kalır.
- Arşiv geri yükleme/sıfırlama sonrası telefon sunucusunun veritabanı havuzu eski
  dosyayı tutabilir; telefon transferleri tuhaf davranırsa uygulamayı yeniden
  başlatın.

## v3 kararları (HTTPS/PWA ve WebSocket)

### HTTPS/PWA — karar verildi: HTTP'de kalınır

**Karar (2026-12-08):** Telefon erişimi HTTP'de kalır; PWA/HTTPS bilinçli olarak
kapsam dışıdır. HTTPS/PWA uygulaması başlatılmadı ve başlatılmayacak. Kararın
dayanağı spike karşılaştırması:

| Seçenek | Efor | Sürtünme | Güvenlik | Not |
|---|---|---|---|---|
| HTTP'de kal, PWA yok | 0 | Yok | LAN içinde düz metin Bearer; Host/Origin kapıları var | Bugünkü durum. Service worker, ana ekrana ekleme ve çevrimdışı kabuk yok. |
| Kendinden imzalı sertifika + telefona kurulum | Orta-yüksek | Yüksek | Trafik şifreli; kullanıcı CA'yı telefona kurup güvenmeli | iOS'ta profil + "tam güven"; Android 7+ kullanıcı CA'sı bazı uygulamalarda güvenilmez; IP/mDNS adı değişince SAN yenileme. Yeni TLS bağımlılıkları gerekir. |
| Ters proxy / Tailscale | Orta | Orta (her iki cihaza uygulama/hesap) | Uçtan uca şifreli, tanınmış sertifika | `tailscale serve` ile `https://<makine>.<tailnet>.ts.net`; telefona sertifika kurulmaz. İnternet/hesap bağımlılığı; tamamen çevrimdışı LAN'da çalışmaz. Yerel Caddy iç CA'sı yine telefona CA kurulumu ister. |
| Genel alan adı + DNS-01 sertifika | Yüksek | Orta | Tanınmış sertifika | Alan adı, DNS API'si ve internet gerekir; "bulutsuz, hesapsız" vaadiyle çelişir. |

**Karar verildi:** HTTP'de kalınır; PWA/service worker bilinçli olarak kapsam
dışıdır. Gerekçe: tek kullanıcılı güvenilir LAN, mevcut cihaz token'ı +
Host/Origin kapıları ve sıfır kurulum sürtünmesi. Uzaktan erişim veya PWA
gelecekte gerçek bir ihtiyaç olursa yeniden değerlendirilir; o durumda **önce
Tailscale Serve** (tanınmış sertifika, telefona CA kurulmaz); kendinden imzalı
sertifika yalnız çevrimdışı zorunlu senaryoda, kurulum rehberiyle ikinci
seçenektir. Bu fazda HTTPS/PWA kodu yazılmadı.

### WebSocket mi polling mi?

**Karar: polling kalır.** Telefon sayfası durumu 3 sn'de, transfer listesini
2 sn'de yoklar. Gerekçe:

- Tek kullanıcı, birkaç cihaz ve LAN gecikmesi (~1–5 ms); 2 sn'lik küçük JSON
  yoklaması ölçülebilir yük değil.
- Polling çevrimdışı algılama, yeniden bağlanma ve sekme gizlenince durma
  davranışını zaten taşıyor; WebSocket yeniden bağlanma/backoff/heartbeat ve
  axum `ws` özelliği + istemci kodu getirir.
- Sunucu durumu seyrek değişiyor (transfer ilerlemesi, kütüphane düzenlemesi
  kullanıcı tetikli). Anlık çoklu izleyici veya 100 ms altı ilerleme ihtiyacı
  yok.
- Gelecekte gerekirse aynı Bearer/Host/Origin kapıları arkasında SSE veya
  WebSocket eklenir; bugünkü sözleşme değişmez.

## v4 sözleşmesi (telefon aktarımı)

v1/v2/v3 sözleşmesi aynen geçerlidir; aşağıdakiler eklenmiştir.

### Dört sekme

Telefon sayfası **Gönder · Kütüphane · Transferler · Gelen** sekmelerini taşır.
Gelen sekmesi bekleyen kayıt sayısını rozet olarak gösterir. Rozet, sayfa açıkken
mevcut 3 sn'lik `/phone/state` yoklamasına eklenen `/phone/inbox` isteğiyle
canlıdır; sayfa kapalıyken sayı bir sonraki açılışta görünür. HTTP/PWA kararı
değişmez: push/WebSocket yoktur, kopya bunu dürüstçe söyler.

### Klasör görünümü

Kütüphane üstünde **Arşiv · Klasör** segmenti durur. Klasör, `settings::get_download_dir`
kökünün canlı listesidir; alt klasörler breadcrumb + Yukarı ile gezilir.

| Uç | Sorgu | Döner |
|---|---|---|
| `GET /phone/folder` | `path`, `q`, `offset`, `limit` | `{path, parent, entries:[{name, path, isDir, kind, size, modified, streamUrl?, downloadUrl?}]}` |
| `GET /phone/folder/file` | `path`, `download` | dosya akışı (200/206), `Content-Disposition: attachment; filename*=UTF-8''…` |

- `path` **göreli**dir ve `/` ayırıcı kullanır. Mutlak yol, `..`, Windows
  sürücü harfi ve UNC reddedilir (400); canonicalize sonrası hedef kökün altında
  değilse 400/404. Symlink izlenmez: ara bileşen ya da girdi symlink ise
  listelenmez/reddedilir. `paths.rs` izinli kök kapısı ayrıca uygulanır.
- Gizli girdiler (`.` ile başlayanlar) ve `.tools`, `.part`, `.jv-part`, `.tmp`,
  `.download`, `.meta`, `.jvmeta`, `.ytdl` ile bitenler atlanır.
- Arama isimde Türkçe katlamalıdır; sıralama klasörler önce, sonra ada göre.
  `limit` varsayılan 200, en fazla 500. `modified` epoch ms'dir; boyut
  bilinemiyorsa `null`.
- `streamUrl` oynatıcı için inline akıştır; `downloadUrl` attachment verir.
  `?token=` yalnız GET'te kabul edilir; Host/Origin kapıları aynıdır.
- Klasör **salt okunurdur**: silme/adlandırma/yükleme yoktur, DB'ye yazmaz,
  arşiv kaydı açmaz. Aynı dosya Arşiv'de de görünebilir (biri kayıt, diğeri
  dosyadır).

### Gelen (PC → telefon)

Masaüstü kayıt detayında **Telefona gönder** eylemi vardır. Yalnız
`local_path` dolu ve `deleted_at IS NULL` kayıtlar gönderilebilir; telefon
erişimi kapalıysa eylem pasiftir ve Türkçe neden Ayarlar → Telefon erişimi'ne
yönlendirir; dosya diskte yoksa pasif nedeni söyler. Başarı tek `Notice` verir:
"Telefona gönderildi. Telefonda Gelen'de görünecek."

| Uç | Gövde / sorgu | Döner |
|---|---|---|
| `GET /phone/inbox` | — | `[{id, itemId, title, kind, size, duration, downloadUrl, createdAt}]` |
| `POST /phone/inbox/:id/dismiss` | — | `{dismissed:true}`; yoksa 404 |

- Cihaz token'ı, Host ve Origin kapıları aynıdır; yeni auth yoktur.
- Liste `phone_outbox` ile `items` join'idir; yalnız `deleted_at IS NULL` ve
  `local_path` dolu satırlar döner. İndirme mevcut
  `/phone/media/:id?download=1` üzerinden yürür.
- Dosya diskte yoksa satır yine görünür ve bunu söyler; indirme 404/hata verir
  (sessiz yok sayma yok).
- Aynı kayıt için bekleyen tek satır tutulur; yeniden gönderim kopya üretmez.

### Şema (v4)

- Göç **18**: `phone_outbox(id TEXT PRIMARY KEY, item_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime(...)))`; `CREATE TABLE IF NOT EXISTS`.
  Taze arşivde `schema.sql` de taşır. Başka tablo/kolon değişikliği yok.

### iOS ipucu

Yalnız iPhone/iPad `userAgent`'ında, Kütüphane detayında ve Klasör dosya
detayında tek mikro satır çizilir:

- görsel: "Fotoğraflar'a: görsele uzun bas → Fotoğraflara Ekle."
- video: "Fotoğraflar'a: oynat → paylaş → Videoyu Kaydet. İndir → Dosyalar."
- diğer: "Dosyalar → İndirilenler."

"Telefona indir" akışı değişmez (attachment + Range; blob yok); yeni modal/pencere
yoktur. Android ve masaüstünde ipucu çizilmez.

### Bilinen sınırlar (v4)

- iPhone'da Fotoğraflar/Dosyalar davranışı işletim sistemi ve tarayıcıya bağlıdır;
  uygulama yalnız ipucu verir, kaydetme akışını yönetemez. **Kullanıcı
  doğrulaması gerekir.**
- Klasör listing'i senkron `read_dir` ile yapılır; tek kullanıcı ve LAN için
  yeterlidir, çok büyük klasörlerde sayfalama ilk sayfayı bekletir.
- Gelen'de push yoktur; yeni gönderim en geç 3 sn'lik yoklamada görünür.
- Klasörde silme/adlandırma/yükleme ve arşive otomatik içe aktarma kapsam
  dışıdır; kopya/QR/PWA/native app/toplu zip de eklenmez.

