# Eklenti paketleme ve mağaza yayını

Bu belge Chrome Web Store ve Microsoft Edge Add-ons yayını için hazırlık rehberidir.
Mağazaya yükleme, geliştirici hesabı ve inceleme gerektiren **dış adımdır**; depo
yalnız paketi ve metinleri üretir.

## Paket

```powershell
cd jointvault
npm run verify:extension
npm run package:extension
```

- `verify:extension`: manifest/izin modelini ve her JS dosyasının sözdizimini doğrular.
- `package:extension`: aynı doğrulamayı koşar, yalnız çalışma zamanı dosyalarını
  staging'e kopyalar ve `jointvault/dev/out/jointvault-collector-<sürüm>.zip` üretir.
- Sürüm `extension/manifest.json`'dan gelir; `package.json` ile eşit değilse komut
  **durur** (`npm run version:set <sürüm>` dördünü birlikte günceller).
- ZIP içeriği allowlist'tir (21 dosya): `manifest.json`, arka plan/outbox/izin
  modülleri, popup, options, `ui.css`, panel, `scrape*.js`, ikonlar ve fontlar.
- ZIP'e **girmez:** `*.test.mjs`, `README.md`, `docs/`, `dev/`, kaynak haritaları.
  `dev/out` gitignore'dadır; ZIP commit edilmez.

Paketi yüklemeden önce gözle kontrol:

```powershell
tar -tf dev/out/jointvault-collector-1.5.0.zip
```

## Chrome Web Store adımları

1. [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   hesabı aç. Geliştirici hesabı tek seferlik ücretlidir (dış adım).
2. **Yeni öğe** → üretilen ZIP'i yükle.
3. **Mağaza kaydı:**
   - Ad: **JointVault Collector**
   - Kısa açıklama (≤132 karakter): *X, Instagram ve YouTube listelerini ve tarayıcı
     indirmelerini yerel JointVault arşivine aktarır. Bulut yok, hesap yok.*
   - Kategori: **Verimlilik**
   - Dil: **Türkçe**
   - Tek amaç: *X/Instagram/YouTube listelerini ve tarayıcı indirmelerini yerel
     JointVault uygulamasına aktarmak.*
4. **Gizlilik uygulamaları:**
   - Geliştirici hiçbir veri toplamaz; uzak sunucu yoktur.
   - Eklenti yalnız kullanıcının kendi bilgisayarındaki `127.0.0.1:48120`
     köprüsüyle konuşur.
   - Çerezler yalnız kullanıcı çerez aktarımını çalıştırınca veya devralınan
     indirme oturum gerektiriyorsa okunur; yalnız yerel uygulamaya gider.
   - Gizlilik politikası URL'si:
     `https://github.com/serhattomak/joint/blob/master/jointvault/docs/eklenti-gizlilik.md`
     (Chrome, herkese açık URL ister; gerekirse GitHub Pages aynası kullanılır).
5. **İzin gerekçeleri:** aşağıdaki tabloyu inceleme notuna kopyala. Zorunlu izinler
   kurulumda, opsiyonel izinler yalnız ilgili anahtar açılınca istenir.
6. **Ekran görüntüleri:** gerçek eklentiden alınmalı; uydurulmuş görsel yüklenmez.
   Gerekenler aşağıda listelidir.
7. **İnceleme notu:** *Eklenti tek bir yerel uygulamayla çalışır; uzak sunucu yoktur.
   Test için JointVault uygulamasının açık olması ve eşleşme anahtarının girilmesi
   gerekir. X/Instagram/YouTube toplama `activeTab` ile yalnız kullanıcının açtığı
   sekmede çalışır; geniş host izni isteğe bağlıdır.*
8. **Gönder** → inceleme → yayınla. Yayınlama bu deponun dışındaki kullanıcı adımıdır.

## Microsoft Edge Add-ons adımları

1. [Microsoft Partner Center](https://partner.microsoft.com/dashboard/microsoftedge)
   hesabı aç (dış adım).
2. **Yeni uzantı** → aynı ZIP'i yükle.
3. Mağaza kaydı Chrome ile aynı metinleri kullanır; dil Türkçe, kategori Verimlilik.
4. Gizlilik politikası URL'si ve izin gerekçeleri aynıdır.
5. Ekran görüntüleri aynı gerçek görsellerden yüklenir.
6. **Gönder** → inceleme → yayınla.

## Mağaza metni

**Kısa açıklama (≤132):**

> X, Instagram ve YouTube listelerini ve tarayıcı indirmelerini yerel JointVault
> arşivine aktarır. Bulut yok, hesap yok.

**Ayrıntılı açıklama:**

> JointVault Collector, dağınık platform kayıtlarını kendi bilgisayarındaki
> JointVault arşivine taşır.
>
> - X yer işaretlerini, Instagram kaydedilenleri ve YouTube oynatma listelerini
>   otomatik kaydırarak toplar.
> - Tarayıcıda başlatılan indirmeleri devralır; uygulama kapalıysa tarayıcı
>   indirmesine dokunmaz.
> - Sayfa yanıtlarından indirilebilir medya/arşiv kaynaklarını bulur; yüzen panel,
>   araç çubuğu rozeti ve popup listesi sunar.
> - Sağ tık menüleriyle bağlantı, fotoğraf, video/ses ve sayfa içeriğini indirir.
> - Uygulama kapalıyken toplananları kuyruğa alır; uygulama açılınca tek partide
>   aktarır.
>
> Tüm veri yerelde kalır: uzak sunucu, hesap, telemetri ve bulut yoktur. Eşleşme
> anahtarı yalnız bu bilgisayardaki yerel uygulamaya bağlanmak için kullanılır.
> Geniş site erişimi isteğe bağlıdır; ilgili özellik açılınca Türkçe gerekçesiyle
> istenir.

## İzin gerekçeleri

| İzin | Zorunlu/opsiyonel | Ne zaman istenir | Gerekçe |
|---|---|---|---|
| `activeTab` | Zorunlu | Kurulum | Topla düğmesine basılan sekmeyi okur. |
| `scripting` | Zorunlu | Kurulum | Toplama betiğini ve yüzen kaynak panelini sekmeye enjekte eder. |
| `storage` | Zorunlu | Kurulum | Eşleşme anahtarı, tercihler ve uygulama kapalıyken biriken kuyruk. |
| `alarms` | Zorunlu | Kurulum | Kuyruğu dakikada bir aktarmayı dener. |
| `http://127.0.0.1:48120/*` | Zorunlu host | Kurulum | Yerel JointVault köprüsü. Uzak sunucu yoktur. |
| `downloads` | Opsiyonel | "Tüm sitelerde devral" açılınca | Tarayıcı indirmesini iptal/eritme. |
| `cookies` | Opsiyonel | Devralma veya "Çerezleri Aktar" | Oturum gerektiren dosyaların çerezini yerel uygulamaya taşıma. |
| `webRequest` | Opsiyonel | "Sayfa kaynağı koklama" açılınca | Yanıt başlıklarından indirilebilir kaynak bulma. |
| `contextMenus` | Opsiyonel | "Sağ tık menüleri" açılınca | Menü öğelerini kurma. |
| `*://*/*` | Opsiyonel host | Devralma/koklama açılınca | Her sitedeki indirmeyi devralma ve yanıt başlığını koklama. Platformlarla sınırlamak IDM benzeri devralmayı ve genel kaynak koklamayı kırar. |

Menüler yalnız X/Instagram/YouTube için dar host desenleri (`*://*.x.com/*`,
`*://*.twitter.com/*`, `*://*.instagram.com/*`, `*://*.youtube.com/*`,
`*://youtu.be/*`) ister. Devralma ve koklama tüm siteleri kapsadığı için tek bir
açık anahtara bağlanmıştır; anahtar kapalıyken bu izinler istenmez.

## Ekran görüntüsü varlıkları

Chrome en az 1, en fazla 5 ekran görüntüsü ister: **1280×800** veya **640×400**
PNG/JPEG. Aşağıdaki sahneler gerçek eklenti yüklenerek yakalanmalıdır; bu depoda
üretilmiş/uydurulmuş görsel yoktur:

1. Popup — X yer imleri sekmesinde "Topla" ve durum çubuğu.
2. Options — "Tarayıcıdan devral" ve "Sayfa kaynağı koklama" izin kartları.
3. Yüzen panel — bir sayfada bulunan video/arşiv kaynakları.
4. Popup — "Sayfadaki Kaynaklar" listesi ve "Tümünü Devral".
5. Options — bağlantı/eşleşme anahtarı kartı.

Ek varlıklar (zorunlu değil): 128×128 mağaza ikonu (`icons/128x128.png` hazır),
440×280 küçük promosyon karosu, 1400×560 marquee. Mağaza görselleri gerçek
arayüzden üretilir; ekran görüntüsü üretilemiyorsa yayın adımı bekler.

## Firefox kararı

**Bu fazda Firefox yok; Chrome/Edge önce.** Gerekçe:

- Firefox MV3'te arka plan service worker yerine olay sayfası (`background.scripts`)
  kullanır; mevcut `background.js` modül servis çalışanı yeniden paketlenmelidir.
- `optional_host_permissions` ve `chrome.permissions.request` akışı Firefox'ta
  farklı davranır; izin metinleri ve kullanıcı hareketi kuralları ayrıca denenmelidir.
- `chrome.scripting`/`webRequest` uyumluluğu ve `browser_specific_settings.gecko.id`
  zorunluluğu, AMO imzalama ve ayrı inceleme süreci ek bakım getirir.
- İki manifest ve iki paket hattı, tek kişilik bakımda regresyon yüzeyini büyütür.

Chrome/Edge mağaza yayınından sonra gerçek Firefox talebi olursa ayrı bir port
kararı ve `manifest.firefox.json` ile değerlendirilir. Bu fazda Firefox manifesti
üretilmez.

## Sürüm

`extension/manifest.json`, `package.json`, `src-tauri/tauri.conf.json` ve
`src-tauri/Cargo.toml` aynı sürümdedir. Sürüm yükseltmesinden sonra:

```powershell
cd jointvault
npm run version:set 1.6.0
npm run verify:extension
npm run package:extension
```

ZIP adı manifest sürümünden gelir; mağazaya yüklenen paketle mağaza kaydındaki
sürüm aynı olmalıdır.
