# JointVault tarayıcı eklentisi

Beş iş yapar:

1. X yer işaretlerini, Instagram kaydedilenleri ve YouTube oynatma listelerini uygulamanın
   localhost köprüsüne (`127.0.0.1:48120`) aktarır.
2. **Tarayıcı indirmelerini devralır** (IDM'in "download takeover"ı): başlatılan indirmeyi
   uygulamaya verir, uygulama kabul ederse tarayıcı indirmesini iptal eder.
3. **Sayfadaki kaynakları koklar**: yanıt başlıklarından medya/arşiv kaynaklarını bulur;
   araç çubuğunda sayaç rozeti, sayfanın üstünde yüzen panel, popup'ta tam liste.
4. **Sağ tık menüsü** sunar: bağlantı, fotoğraf, medya, seçili bağlantı, sayfa içeriği
   (kalite seç / sormadan) ve sayfadaki tüm kaynakları devralma — her öğe ayrı açılıp
   kapatılabilir.
5. Uygulama kapalıyken toplananları **kuyruğa alır**; araç çubuğu rozeti bekleyen sayıyı
   gösterir, uygulama açılınca tek partide aktarılır.

Eşleşme anahtarı uygulamada **Ayarlar → Eklenti**'de üretilir ve eklentinin **Ayarlar**
sayfasına yapıştırılır. Popup yalnız durum ve hızlı eylemleri taşır; tüm ayarlar
`options.html` içindedir.

## İzin modeli

Kurulumda yalnız zorunlu çekirdek istenir:

| Zorunlu | Neden |
|---|---|
| `activeTab`, `scripting` | Yalnız kullanıcının açtığı sekmede toplama ve panel. |
| `storage`, `alarms` | Yerel tercihler, kuyruk ve kuyruk aktarımı. |
| `http://127.0.0.1:48120/*` | Yerel JointVault köprüsü. Uzak sunucu yoktur. |

Geniş erişim gerektiren özellikler **opsiyoneldir** ve yalnız Ayarlar'daki anahtarları
açılınca, Türkçe gerekçesiyle `chrome.permissions.request` ile istenir:

| Özellik | İstenen izinler | Not |
|---|---|---|
| Tüm sitelerde devral | `downloads`, `cookies`, `*://*/*` | Tek açık anahtar; gerekçe kartın içinde yazılı. |
| Sayfa kaynağı koklama | `webRequest`, `*://*/*` | Yalnız yanıt başlıkları okunur. |
| Sağ tık menüleri | `contextMenus`, platform host'ları | X/Instagram/YouTube için dar desenler. |
| Çerezleri aktar | `cookies`, platform host'ları | Popup düğmesi ilk kullanımda ister. |

İzin verilmezse özellik **sessizce yarı çalışmaz**: popup ve Ayarlar "İzin gerekli"
durumunu söyler. Güncelleme sonrası bir kerelik bildirim (`extPermissionsNotice`)
gösterilir. İzin verilince arka plan API'leri `jv-permissions-changed` mesajı ve
`chrome.permissions.onAdded` ile bağlanır; servis çalışanı yeniden başlarsa modül
açılışı tekrar bağlar.

## Dosyalar

| Dosya | Rol |
|---|---|
| `manifest.json` | MV3 bildirimi; zorunlu + opsiyonel izinler, `options_ui`, WAR fontları |
| `permissions.js` | İzin tanımlarının tek kaynağı (`FEATURE_PERMISSIONS`, `requestFeature`) |
| `background.js` | Aktarıcı + devralma + koklama + menüler + rozet + izin kablolama |
| `outbox.js` | Giden kutusu (saf katman) + `canonicalizeUrl` (uygulama portu) |
| `popup.html` / `popup.js` | Durum, hızlı eylemler, kaynak listesi; ayar formu yok |
| `options.html` / `options.js` | Bağlantı, devralma, menüler, koklama ve izin kartları |
| `ui.css` | Popup + options ortak token ve bileşen katmanı (`src/index.css` portu) |
| `panel.js` | Sayfaya **enjekte edilen** yüzen kaynak paneli (Shadow DOM) |
| `fonts/` | Inter + JetBrains Mono; popup, options ve panel çevrimdışı aynı yüz |
| `scrape.js` | Genel adaptör (X + otomatik sayfa kaydırma) |
| `scrape-youtube.js` | YouTube oynatma listesi adaptörü |
| `scrape-instagram.js` | Instagram kaydedilenler adaptörü |
| `*.test.mjs` | Vitest sözleşmeleri (`npm run test` içinde koşar) |

## Seçenekler sayfası

`options.html` `chrome.action` → dişli düğmesi veya `chrome://extensions` → Ayrıntılar
ile açılır. Bölümler:

- **Bağlantı & eşleşme:** `endpoint`, `token`. Eski popup anahtarları aynen korunur.
- **Tarayıcıdan devral:** `capture.enabled` + `capture.extensions`.
- **Sağ tık menüleri:** `menus.enabled` + yedi öğe.
- **Sayfa kaynağı koklama:** `sniff.enabled`.
- **Hakkında:** sürüm ve verilen opsiyonel izinlerin özeti.

Kapatmak izni geri almaz; Chrome'un izin ayarlarından ayrıca kaldırılabilir. Bu bilinçli:
izinler paylaşıldığı için bir özelliği kapatmak diğerini bozmamalı.

## İndirme devralma

`chrome.downloads.onCreated` ile başlatılan indirme, uzantısı kullanıcı listesindeyse
`POST /download`'a verilir. Gönderilen: `url` · `Referer` · **o adresin çerezleri** · UA.
Çerez olmadan oturum gerektiren sunucular 403 döner; IDM de bu yüzden çerezleri taşır.

**Sıra bağlayıcıdır: önce uygulamaya sorulur, sonra iptal edilir.** Uygulama kapalıysa ya da
`401` dönerse tarayıcı indirmesine **hiç dokunulmaz** — dosya kaybolmaz, yalnız
hızlandırılmaz. Tersi sıra, uygulama kapalıyken indirmeyi kaybederdi.

`/download` ve `POST /collect` (`mode: download`) başarılı olduğunda uygulama **penceresini
öne getirir** (`tray::raise_main_window`): iş uygulamada koşuyor, görünmesi gerekir.
Ayarlar → İndirme → *"Tarayıcıdan indirince pencere öne gelsin"* anahtarıyla kapatılır.

- **Uzantı listesi:** options'tan düzenlenir; **boş bırakılırsa varsayılan liste** kullanılır
  (varsayılanlar tek yerde, `background.js`'tedir — options onları tekrar etmez).
- **Sağ tık menüsü:** bağlantı/görsel/video üzerinde "JointVault ile indir" (iptal edilecek
  bir indirme yoktur; yalnızca kuyruğa girer).
- **İzin:** devralma anahtarı açılınca `downloads` + `cookies` + `*://*/*` istenir;
  verilmeden dinleyici bağlanmaz.

## Sağ tık menüsü

Her öğe options'tan ayrı açılıp kapatılır (`chrome.storage.local.menus`); kapatılan öğe
menüde **hiç kurulmaz**. Varsayılanlar tek yerde (`background.js` → `DEFAULT_MENUS`).
Ana anahtar `menus.enabled`'dır; `contextMenus` izni olmadan `rebuildMenus` API'ye dokunmaz.

| Öğe | Göründüğü yer | Gittiği hat |
|---|---|---|
| `jv-link` | Bağlantı | `/download` → çok kanallı motor |
| `jv-image` | Fotoğraf | `/download` |
| `jv-media` | Video · ses | `/download` |
| `jv-selection` | Seçili metin | `/download` (bağlantı değilse uygulama reddeder) |
| `jv-page-ask` | Sayfa — **yalnız X/YouTube/Instagram** | `/collect` (`mode: download`) → "Önizle ve onayla" diyaloğu |
| `jv-page-silent` | Sayfa — yalnız aynı siteler | `/collect` (`mode: download, silent: true`) → diyalogsuz, uygulamanın **varsayılan kalitesiyle** |
| `jv-batch` | Sayfa — **yalnız koklanan kaynak varsa** | her kaynak için `/download` |

- **Yalnız `page-ask`/`page-silent` için geçerli olan sayfada kurulur**: koşullu öğeler
  menüye `tabs.onUpdated` / `onActivated` / koklama değişiminde yeniden kurulur
  (`removeAll` + `create`) — desteklenmeyen sayfada **ölü menü öğesi durmaz**.
- **Başlık sırası**: JointVault önekli adlar; menü dili uygulamanın tek sözlüğüdür.
- **`silent` yolu** uygulamada `XSyncReviewDialog` içinde tek bir yürütme fonksiyonundan
  (`runRows`) geçer; diyaloglu ve diyalogsuz yollar **aynı işi** koşar, ayrışmaz.

## Kaynak koklama ve yüzen panel

`chrome.webRequest.onHeadersReceived` ile **yanıt başlıkları** okunur. Ölçütler tek yerde
(`background.js`):

- Yalnız medya/arşiv/belge/program tipleri; `application/octet-stream` ancak uzantısı
  tanınıyorsa kabul edilir (tek başına kanıt değildir).
- **512 KB eşiği**: boyut biliniyorsa altındakiler listelenmez (ikon, parça, önizleme).
- **HLS/DASH dışlanır** (`video/mp2t`, `*.m3u8`, `*.ts`, `*.m4s`, `*.mpd`): akış tek bir
  "video" değil, yüzlerce küçük parçadır. JointVault'un akış indirmesi yok — gürültü hiç
  üretilmez.
- Boyut bilinmiyorsa yalnız `video/*` · `audio/*` kabul edilir.

Sonuçlar **sekme başına** `chrome.storage.session`'da tutulur (URL ile tekilleştirilir, 50 ile
sınırlı), sekme kapanınca/adres değişince temizlenir. Görünürlük üç yerde:

1. **Rozet:** araç çubuğu ikonunda sayı; bekleyen kuyruk varsa önce o gösterilir.
2. **Yüzen panel** (`panel.js`): ilk kaynakta sayfaya enjekte edilir. Kapatılırsa o sekme için
   bir daha açılmaz; kaynak bulunamayan sayfaya hiç enjekte edilmez.
3. **Popup listesi:** tüm kaynaklar, "Devral" ve "Tümünü Devral".

`panel.js` **enjekte edilir** (`chrome.scripting.executeScript({files})`): modül değildir,
`import`/`export` kullanamaz. Her şey Shadow DOM'un içindedir ve `:host { all: initial }` ile
sayfadan miras alınan özellikler sıfırlanır — sayfanın CSS'i paneli bozamaz. Fontlar
`web_accessible_resources` ile açılır; açılan tek kaynak sınıfı budur (`fonts/*.woff2`,
`use_dynamic_url`).

## Kuyruk (outbox) ve rozet

"Topla" isteği uygulamaya **ulaşamazsa** (uygulama kapalı) parti
`chrome.storage.local`'daki kuyruğa yazılır; uygulama açılınca aktarılır.

- **Aktarım tetikleyicileri:** ~1 dk'lık `chrome.alarms` alarmı · tarayıcı açılışı
  (`runtime.onStartup`) · popup açılışı · başarılı bir gönderim sonrası. Hepsi kuyruğu
  **tek partide** POST eder → uygulamada tek "Önizle ve onayla" diyaloğu açılır.
- **Rozet:** `chrome.action.setBadgeText` bekleyen sayıyı yazar (999+ kısaltılır);
  açılışta, kuyruk değişiminde ve aktarım sonrasında güncellenir, 0'da temizlenir.
  `setTitle` "N kayıt aktarım bekliyor" der. Sekme kaynak rozeti kuyruk boşken görünür;
  kuyruk varken rozet önce aktarımı söyler.
- **Tekilleştirme:** iki katmanlı. Kuyrukta `canonicalizeUrl` ile (aynı gönderi iki kez
  girmez); uygulamada `XSyncReviewDialog` zaten kayıtlı olanı `KAYITLI/ÇİFT` diye atlar —
  bu yüzden tekrar gönderim güvenlidir.
- **Yalnızca "Topla" kuyruğa girer.** Tekil "Arşive İndir" uygulama kapalıysa bugünkü
  hatayı verir (kuyrukta iki farklı mod karışınca uygulama diyaloğu birbirini ezerdi).
- **Hata durumunda kuyruk silinmez:** ağ yok → yerinde kalır; `401` → çipte bekleyen
  sayısı ve "Eşleşme anahtarı geçersiz" uyarısı görünür.
- **Tavan:** 20.000 kayıt. Aşılırsa en eski kayıtlar düşürülür ve durumda belirtilir.
- **Sınır:** `chrome.alarms` tarayıcı kapalıyken çalışmaz; aktarım en geç tarayıcı açıkken
  bir dakika içinde olur.

## Paketleme ve mağaza

```powershell
cd jointvault
npm run verify:extension
npm run package:extension
```

`verify:extension` manifest/izin modelini ve JS sözdizimini doğrular; `package:extension`
aynı kapıyı geçtikten sonra yalnız çalışma zamanı dosyalarını
`dev/out/jointvault-collector-<sürüm>.zip` olarak paketler. Test/doküman dosyaları
ZIP'e girmez. Mağaza metni, izin gerekçeleri, ekran görüntüsü listesi ve adımlar:
`docs/eklenti-yayin.md`; gizlilik politikası: `docs/eklenti-gizlilik.md`.

## Görsel dil

`ui.css` uygulamanın token katmanını taşır: değerler `jointvault/src/index.css`
(`@theme` + `.dark`) ile birebir aynı rol adlarıdır ve `prefers-color-scheme` ile
gece/gündüz döner. Kural kaynağı `DESIGN.md`'dir (tek aksan systemBlue, kart = opak
`settings-card`, emoji/glif yok, lucide ikon). Popup ve options aynı dosyayı kullanır;
`src/index.css` değişirse buradaki token bloğu da güncellenir.

## `scrape-*.js` çalışma modeli (lint muafiyetinin gerekçesi)

Bu betikler sayfaya **enjekte edilir** (`chrome.scripting.executeScript`, `files: [...]`).
Betiğin tamamlanma değeri bir Promise'dir ve `executeScript` onu bekler — yani dosyanın
son ifadesi olan IIFE'nin dönüş değeri **anlam taşır**.

Bu yüzden `.oxlintrc.json` içinde `typescript/no-floating-promises` kuralı `extension/**`
için **kapatılmıştır**: lint'in önerdiği `void` öneki tamamlanma değerini `undefined`'a
çevirir ve beklenen Promise'i koparır. Kural burada yanlış öneri veriyor — kapatma
bilinçlidir, ihmal değil.

`popup.js`, `options.js` ve `background.js` normal eklenti sayfalarıdır (enjekte
edilmez); orada kural geçerlidir.

## Firefox

Bu fazda Firefox hedefi yoktur; karar ve gerekçe `docs/eklenti-yayin.md` içindedir.
Chrome/Edge yayınından sonra ayrı manifest ve AMO paketiyle değerlendirilir.
