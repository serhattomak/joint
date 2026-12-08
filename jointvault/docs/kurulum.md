# JointVault — Kurulum

Kişisel medya arşivi. Windows masaüstü uygulaması; hesap, bulut ve kota yok — her şey senin
diskinde kalır.

## İndir ve kur

1. **`JointVault_2.0.0_x64-setup.exe`** dosyasını indir ve çalıştır.
2. Windows **"Windows korumalı PC'niz"** (SmartScreen) uyarısı verir. Bu beklenen bir durumdur:
   uygulama kod imzalı değil. **Ek bilgi → Yine de çalıştır** ile devam et.
3. Kurulum **bu kullanıcı için** yapılır (yönetici izni istemez). Varsayılan konum:
   `%LOCALAPPDATA%\JointVault`.
4. Kurulum sırasında WebView2 gerekir. Windows 10 (1803+) ve Windows 11'de hazır gelir;
   gelmiyorsa kurulum onu internetten indirir.

Alternatif olarak **`JointVault_2.0.0_x64_en-US.msi`** (yönetici kurulumu) kullanılabilir.
Taşınabilir ZIP paketi **yoktur**; Tauri'nin Windows hedefi değildir ve ayrı bir paketleme
hattı gerektirir (karar: `docs/guncelleme.md`).

## İlk açılış

Uygulama açılınca **ilk kurulum sihirbazı** çıkar. İstediğin adımları atlayabilirsin; atlarsan
uygulama çalışmaya devam eder ve eksikleri açıkça söyler.

- **ffmpeg/ffprobe indirilir (~150 MB).** İndirme/dönüştürme/kırpma araçlarının önkoşulu budur.
  İndirme iptal edilebilir; anlaşılır bir hata verir, yarım dosya bırakmaz.
- **İndirme klasörü** seçilir (varsayılan `İndirilenler\JointVault`).
- **Yerel AI kapalı gelir ve hiçbir şey indirmez.** Açmak istersen Ayarlar → AI'dan açık rıza
  verirsin; ne indirileceği ve kaç GB olacağı önce gösterilir.

Gereksinim: Windows 10/11 x64, 8 GB RAM, ~10 GB boş disk. GPU gerekmez (AI kapalıyken).

## Tarayıcı eklentisi (içe aktarma + indirme devralma)

Eklenti klasörü uygulamayla birlikte kurulur ve üç iş yapar: X yer imleri / Instagram
kaydedilenler / YouTube oynatma listelerini arşive aktarır, tarayıcıda başlattığın indirmeleri
JointVault'a devreder (hızlandırılmış iner) ve sayfadaki indirilebilir kaynakları koklar.
Mağaza ZIP'i `npm run package:extension` ile üretilir; yayın adımları
`docs/eklenti-yayin.md` içindedir.

1. Uygulamada **Ayarlar → Eklenti**'yi aç, **Eklenti klasörünü aç** düğmesine bas.
2. Chrome'da `chrome://extensions` adresini aç, sağ üstten **Geliştirici modu**'nu aç.
3. **Paketlenmemiş öğe yükle** → açılan `extension` klasörünü seç.
4. Eklentinin dişli düğmesinden **Ayarlar** sayfasını aç, **Ayarlar → Eklenti**'deki eşleşme
   anahtarını yapıştır.
5. İndirme devralma, sayfa kaynağı koklama ve sağ tık menüleri varsayılan olarak kapalıdır;
   Ayarlar'daki ilgili anahtarı açınca Chrome izin sorar. İzin verilmezse özellik çalışmaz ve
   durum "İzin gerekli" olarak yazılır. Geniş site erişimi yalnız bu anahtarlarla istenir.

Anahtarı yenilersen eklentiye yeniden girmen gerekir. Kurulumun çalıştığını aynı ekranda
**"Eklenti bağlı — son temas: …"** satırından doğrulayabilirsin. Eklentiyi kurmadan da uygulama
çalışır; yalnızca içe aktarma, devralma ve koklama devre dışı kalır.

## Verilerin nerede

| Ne | Yer |
|---|---|
| Arşiv veritabanı (`jointvault.db`), ayarlar, eşleşme anahtarı | `%APPDATA%\com.joint.vault` |
| Otomatik yedekler (son 5 kopya) | `%APPDATA%\com.joint.vault\backups` |
| İndirilen bileşenler (ffmpeg, whisper, modeller) | `%APPDATA%\com.joint.vault\components` |
| İndirilen medya | `İndirilenler\JointVault` (Ayarlar'dan değişir) |

Uygulamada **Ayarlar → Yedekleme**: "Şimdi yedekle", "Yedekten geri dön", "Veritabanını sıfırla"
ve tüm kayıtları JSON olarak dışa aktarma vardır.

## Kaldırma

**Ayarlar → Uygulamalar → JointVault → Kaldır.**

Kaldırma **arşivini silmez**: veritabanı, yedekler ve indirdiğin medya olduğu yerde kalır. Her
şeyi silmek istersen yukarıdaki tabloda yazan klasörleri ve `İndirilenler\JointVault`'u elle sil.

## Güncelleme

**Ayarlar → Hakkında** sürümü, veri/veritabanı/yedek/indirme yollarını ve GitHub bağlantılarını
gösterir. **Güncellemeyi denetle** düğmesi imzalı güncelleme manifestini
(`latest.json`) okur:

- Yeni sürüm varsa sürüm notları görünür. **İndir ve kur** paketi uygulama içinde indirir,
  Tauri güncelleme imzasıyla doğrular ve kurar. İlerleme yüzdesi gösterilir.
- Kurulum bitince **Yeniden başlat** yeni sürümü açar. Windows'ta kurulum sırasında
  uygulama kapanabilir; yeniden açtığında yeni sürüm hazırdır.
- Ağ/API hatasında "Sürüm kontrol edilemedi" yazar; **Yeniden dene** ile tekrar denenir.
- Updater manifesti yoksa (eski yayınlar) GitHub API yedeği sürüm notlarını ve bağlantıyı
  gösterir; bu durumda indirme ve kurulum sende.

Kurulum paketi **Authenticode ile kod imzalı değildir**; Windows SmartScreen "bilinmeyen
yayıncı" uyarısı gösterebilir. Güncelleme paketleri **Tauri güncelleme imzasıyla** doğrulanır;
bu, Authenticode kod imzası değildir. Ayrıntı ve yayın runbook'u: `docs/guncelleme.md`.

Hakkında sekmesindeki **Tanılama raporunu kopyala** sürüm, yollar ve bileşen durumlarını panoya
yazar; sorun bildirirken bunu ekleyebilirsin.

## Sürüm

Bu sürüm **2.0.0**. Sürümün tek kaynağı `jointvault/package.json`'dır; kurulum dosyası adı,
uygulama, `Cargo.toml`, `Cargo.lock` ve eklenti manifesti ondan senkronlanır
(`node dev/set-version.mjs <sürüm>`).
