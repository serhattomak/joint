# Telefon erişimi (v1)

Aynı ağdaki telefonun, PC'de çalışan JointVault'a dosya göndermesini ve PC'deki
indirmeleri görmesini sağlar. Sunucu yeni değildir: mevcut axum köprüsü
(`127.0.0.1:48120`) genişletilir; ikinci bir port açılmaz.

> **HTTPS yok (v1).** Trafik düz HTTP'dir. Yalnız güvendiğiniz ağlarda açın.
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

- Eşleşme kodu QR'den ya da elle girilir; cihaz adı sorulur.
- **Gönder › Bağlantı:** link yapıştırılır, formatlar otomatik gelir. Varsayılan
  "En iyi kalite (otomatik)". Düz dosya linkinde format kavramı yoktur.
- **Gönder › Dosya:** çoklu seçim, sıralı yükleme, dosya başına yüzde ve iptal.
- **Transferler:** PC'deki tüm indirmeler, 2 sn'de bir tazelenir; tamamlanan dosya
  "Telefona indir" ile alınır.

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
