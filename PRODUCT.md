# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Tek kullanıcı: uygulamanın sahibi. Türkçe konuşan, teknik olarak yetkin bir "medya biriktiricisi" — X/Instagram/YouTube/TikTok'ta kaydettiği post, video ve fotoğrafları kaybetmeden tek yerde tutmak isteyen; yt-dlp, ffmpeg ve komut satırı araçlarının ne yaptığını bilen, ama her seferinde terminale dönmek istemeyen biri.

Kullanım sahnesi: masaüstü (Windows), varsayılan 1280×800 pencere, sık sık yarı ekrana yapıştırılmış; gündüz çalışma ışığı ile akşam loş ortam arasında değişen koşullar. İş: akışta gördüğü bir şeyi anında arşive atmak, sonra arşivde bulmak ve üzerinde işlem yapmak.

## Product Purpose

JointVault kişisel medya arşividir: linkleri tek tek veya toplu kaydeder, tarayıcı eklentisiyle X/Instagram/YouTube'dan içe aktarır, yt-dlp ile indirir, ffmpeg ile dönüştürür/kırpar/altyazılar, yinelenenleri bulur ve hepsini koleksiyon/kategori/etiket ile düzenler. Amaç, dağınık platform kayıtlarını kaybolmayan, aranabilir, üzerinde iş yapılabilir tek bir yerel arşive dönüştürmek. Arşivin üstünde kategori başına okunabilir bir **İçerik Defteri** derlenir: kayıtların tam metinleri, görselleri ve linkleri defter sayfaları gibi tek yerde toplanır.

**Taksonomi kuralı:** Kategori bir hiyerarşidir, **en fazla 5 seviye** (üst › alt › …).
Bir kayıt **tek** kategoriye bağlanır ve bu yaprak olmak zorunda değildir: en derin
uyan düğüme oturur; var olandan daha özgülse mevcut bir üstün altında tek yeni alt
açılır. Bir üst seçildiğinde **tüm alt ağacı** kapsanır. Eski sürümlerden kalma çoklu
atamalar, uygulama açılışında **en derin kategoriye indirgenir** (eşit derinlikte
kategori adı sırası deterministik seçer; işlem idempotenttir, düşen atamalar raporlanır).
Taksonomide aynı kavramı taşıyan iki ad bulunmaz: asistan mevcut bir ad varsa yenisiyle
değiştirmez ("Pizza Tarifi" ve "Pizza Yapımı" ayrı kategori olmaz, ikisi de `Pizza`). Birleştirme
önerileri hiyerarşiye ve **imlâya duyarlıdır**: aynı kavramın iki yazımı varsa
(`Yazilim` / `Yazılım`) doğru Türkçe yazım kanonik olur, kullanım sayısına bakılmaz.
Etiket son tercihtir: mevcut etiketler kullanılır, yeni etiket ancak gerekçesiyle önerilir.

Başarı ölçütü (kullanıcı tarafından onaylandı):
1. Bir şeyi kaydetmek tek hareket olur — gözle aranmaz.
2. Arşivi gezmek keyif verir; kapaklar bir koleksiyon gibi durur.
3. İndirme/dönüştürme/kırpma bir montaj masası gibi ciddi ve okunur hisseder.
4. Aynı işi yapan farklı görünümlü kontroller tek bir görsel sözlüğe iner.

## Positioning

Rakip bir ürünün dürüstçe kopyalayamayacağı mekanizma: **kaydetme, indirme ve dönüştürme tek yerel hatta bağlıdır** — tarayıcı eklentisi → eşleşme anahtarlı localhost köprüsü → SQLite arşivi → yt-dlp kuyruğu → ffmpeg/whisper araçları. Bulut yok, hesap yok, kota yok; dosya kullanıcının diskinde, kayıt kullanıcının veritabanında kalır. Arayüz bu hattın görünür hâli olmalı.

## Operating Context

- Aktarım yolları: tekil link ekleme, toplu aktarım, URL'den indirme, pano izleyici (kopyalanan linki yakalar), tarayıcı eklentisi (X yer işaretleri / Instagram kaydedilenler / YouTube oynatma listeleri, otomatik kaydırarak toplar).
- Satır içi indirme: gerçek format listesinden kalite seçimi, sıralı kuyruk, satır içi yüzde + hız/ETA, hata durumunda yeniden deneme.
- İndirme durumu **her ekrandan okunur**: araç çubuğunun altındaki şerit süren işleri özetler (sayı · yüzde · hız) ve tek tıkla İndirme Yöneticisi'ne götürür; listede damga gerçek durumu söyler (`kuyrukta · iniyor · duraklatıldı · yerel · hata`) ve ilerleme canlı akar. İndirme başlatılırken **kalite/format seçimi** linkin gerçek formatlarından sunulur. Her iki motorda `Duraklat`/`Devam` vardır: duraklatma süreci durdurur, dosya ve `.part` korunur; devam kaldığı yerden sürer. Hatalılar tek tıkla yeniden denenir; pencere gizliyken biten indirme işletim sistemi bildirimiyle duyurulur.
- Eklenti mağazadan kurulur (Chrome/Edge). Kurulumda yalnız `activeTab`, `scripting`, `storage`, `alarms` ve yerel köprü istenir; indirme devralma, sayfa kaynağı koklama ve sağ tık menüleri isteğe bağlıdır ve ilgili anahtar açılınca Türkçe gerekçesiyle izin istenir. Ayarlar ayrı seçenekler sayfasındadır; popup durum ve hızlı eylemleri taşır. Araç çubuğu rozeti bekleyen kuyruk sayısını gösterir. (Firefox bu fazda yok; ayrı karar.)
- İndirme devralma: tarayıcıda başlatılan indirmeyi eklenti uygulamaya devreder (tarayıcının indirmesi iptal edilir), `Referer` ve o adresin çerezleri taşınır; sayfa kaynakları koklanır (araç çubuğu rozeti · yüzen panel · liste) ve tek tıkla devralınır.
- Sağ tık menüsü: bağlantı, fotoğraf, video/ses, seçili bağlantı, sayfa içeriği (kalite seç ya da sormadan) ve sayfadaki tüm kaynaklar; her öğe ayrı açılıp kapatılabilir.
- Araçlar: medya dönüştürücü (mp4/mp3/m4a/kırp), zaman çizelgeli kırpma editörü (film şeridi + dalga formu), video birleştirme, sessizlik kırpma, GIF/WebM üretimi, altyazı gömme/çıkarma ve whisper ile otomatik üretim (model lazy indirilir), yinelenen bulucu (URL + dosya hash), istatistikler. Birleştirme, sessizlik, GIF/WebM ve altyazı işleri kalıcı **Araç geçmişi**'nde görünür; uzun işler canlı ilerleme + `İptal` taşır, iptal/hata yarım çıktıyı siler. Geçmiş satırı formu aynı girdi ve ayarlarla doldurur, işi kendiliğinden başlatmaz; girdi dosyası yoksa tek satır hata verir. Kuyruk duraklatma/öncelik ve araç kullanım kılavuzu/örnek dosya bu sürümde yoktur.
- Dönüşüm Merkezi: PDF · DOCX · XLSX · PPTX · TXT · Markdown · HTML · PNG/JPG/WebP/TIFF · MP3/M4A/WAV/FLAC/OGG/Opus · MP4/MKV/WebM/MOV/AVI/GIF arasında biçim değiştirir; çoklu kaynak, toplu iş, iptal, ilerleme ve kalıcı geçmiş taşır. Adlandırılmış **preset** kaydedilir/uygulanır/yeniden adlandırılır/silinir (`jv-convert-presets`); işe başlamadan kaynak boyutundan **tahmini** çıktı boyutu gösterilir ("tahmini" olduğu açıkça yazılır, sahte kesinlik yoktur). Geçmişten `Tekrar çalıştır` kaynak + hedef + ayarları forma yükler, otomatik başlatmaz; kaynak yoksa tek satır hata verir. Geçmiş satırı tür (dönüştürme/PDF aracı/araç), ayar özeti, süre ve durum taşır; çıktı diskte silinmişse bunu dürüstçe söyler. PDF araçları (birleştir/ayır/sıkıştır/döndür/görsellerden PDF) aynı ekranın ikinci sekmesindedir. Ofis motoru LibreOffice, PDF motoru PDFium; ikisi de Ayarlar → Bileşenler'den indirilir. PDF→Word/Excel çıktısı metin tabanlıdır, birebir sayfa düzeni vaat etmez.
- Kabuk: sistem tepsisi (Göster · Panodan Kaydet · İndirmeleri Duraklat · Çıkış; kapatınca arka planda devam / gerçekten çık), Windows açılışında başlatma (çekmecede gizli), tek örnek kilidi, Ctrl+K komut paleti, tema geçişi, karşılama turu + ilk kurulum sihirbazı, tanılama paneli, vault yedekleme/geri yükleme, eklenti eşleşme anahtarı, **Hakkında** (sürüm, veri/DB/yedek/indirme yolları, GitHub deposu ve sürüm notları, tanılama raporunu kopyala, Tauri güncelleme imzalı otomatik güncelleme: denetle → indir/kur → yeniden başlat) ve kalıcı pencere durumu. "Varsayılana dön" yalnız uygulama tercihlerini (`jv-*`, `jointvault-theme`) sıfırlar; arşiv ve dosyalar korunur.
- Defter: kategori başına okunabilir sayfa; özet AI veya elle yazılır (elle yazılan özet AI
  tarafından ancak onayla değiştirilir); defter içi arama Türkçe katlamalı ve 250 ms
  debounce'ludur; sayfa Markdown/HTML olarak dışa aktarılır, tarayıcı yazdırmasıyla PDF alınır.
  Dışa aktarma seçili kategori ağacının tümünü kapsar (5000 kayıt sınırı, aşılırsa uyarı).
- Okuyucu ve oynatıcı: makale gövdesindeki seçim mevcut notu silmeden Markdown alıntı olarak
  eklenir; yazı boyutu dört kademe ve kalıcıdır (`jv-reader-font`); makale başlık, kaynak,
  tarih, etiketler ve gövdeyle Markdown olarak dışa aktarılır. Oynatıcı, altyazı aracının
  ürettiği/çıkardığı SRT varsa Türkçe altyazı izi sunar; kayıt bazlı konumu
  (`jv-playback:<id>`) 5 sn'de bir ve kapanışta yazar, son %5'te baştan başlar; `?` mevcut
  klavye kısayollarını gösterir. "Varsayılana dön" bu `jv-*` tercihlerini de sıfırlar.
- **Koleksiyonlar ve keşif:** koleksiyon kapak (koleksiyondaki bir kaydın görseli veya http(s)
  URL), açıklama ve elle sıra taşır; yeni koleksiyon üstte başlar, sıra yukarı/aşağı taşınır.
  Akıllı koleksiyon, arşivdeki yürürlükteki filtre + sıralamayı sürümlü JSON olarak kaydeder;
  kenar çubuğunda listelenir, tıklanınca filtreyi uygular, Koleksiyonlar › Akıllı'dan yeniden
  adlandırılır/silinir. Bozuk filtre kaydı uygulamayı düşürmez; yalnız uygulanamaz.
- **İstatistikler:** özet sayıların yanında indirme klasörünün depolama kullanımı, son 8 haftanın
  eklenen/indirilen zaman serisi ve indirme sağlığı (tamam/hata/duraklatılan oranları) gösterilir;
  grafikler lazy yüklenir, yeni paket yoktur.
- **İlk kurulum:** mevcut dört adıma tarayıcı eklentisi rehberi ve ilk kayıt adımı eklenir;
  sihirbaz `jv-onboarding-step` ile kaldığı adımdan devam eder, X/arka plan adımı korur,
  yalnız Atla/Bitir tamamlar.
- **Telefon erişimi:** aynı ağdaki telefon, PC'deki Ayarlar → Telefon erişimi
  ekranındaki QR/kod ile eşleşir; kütüphaneyi gezer, video/sesi akıtır, "Telefona
  indir" ile dosyayı doğrudan (attachment + Range; belleğe almadan) indirir,
  favori ve etiket değiştirir, kaydı çöpe taşır. Kütüphane üstündeki
  **Arşiv · Klasör** segmentiyle indirme klasörünün salt okunur canlı listesi
  gezilir (breadcrumb, arama, sayfalama; gizli/yarım dosya ve symlink yok); aynı
  dosya Arşiv'de de görünebilir. PC'de bir kaydın detayından "Telefona gönder"
  ile telefona düşen **Gelen** kutusu dördüncü sekmedir: başlık/tür/boyut,
  İndir ve Kaldır. iPhone/iPad'de Kütüphane ve Klasör detayında Fotoğraflar /
  Dosyalar için tek satır ipucu görünür; akış değişmez. Silme P0-1
  semantiğindedir: kalıcı silme yoktur, dosya diskte kalır. Kütüphane video/ses
  süresini gösterir (ffprobe bir kez ölçer, `items.duration_ms` önbelleği).
  Aynı içerik eşzamanlı yüklenirse tek arşiv kaydı oluşur (`phone_uploads` +
  transaction). Trafik düz HTTP'dir; **karar verildi:** HTTP'de kalınır,
  PWA/HTTPS bilinçli olarak kapsam dışıdır (uzaktan erişim/PWA gelecekte
  ihtiyaç olursa önce Tailscale Serve değerlendirilir). WebSocket yok; durum
  polling ile tazelenir; Gelen rozeti de bu yoklamayla canlıdır (push yok).
  Ayrıntı: `jointvault/dev/phone-access.md`.
- **Asistan kontrolü:** akan yanıt `Durdur` ile kesilir; o ana kadarki metin referanslarıyla mesaj
  olarak kalır (boşsa mesaj yazılmaz). `Yeniden üret` son asistan yanıtını silip son kullanıcı
  mesajıyla yeniden üretir; kullanıcı mesajı ikinci kez eklenmez. `Düzenle` mesajı günceller ve
  sonraki tüm mesajları siler; `Sil` onaylıdır, yalnız o mesajı kaldırır. AI kapalıyken bu
  kontroller çizilmez.
- Dil: arayüzün tamamı Türkçe; `tr-TR` tarih biçimi ve Türkçe onay/uyarı metinleri.

## Capabilities and Constraints

- Yığın sabit: Tauri v2 + React 19 + TypeScript + Vite + Tailwind v4 (`@theme`) + `@base-ui/react` 1.8 + lucide-react + recharts (yalnızca İstatistikler, lazy). Yeni npm paketi eklenmesi kullanıcı tarafından serbest bırakıldı; gerekmedikçe eklenmez.
- `@base-ui/react` 1.8 zaten popover, menu, select, tabs, switch, slider, progress, toast, scroll-area, toolbar, toggle-group, alert-dialog, accordion, collapsible, drawer, meter, field/form sağlıyor. El yapımı açılır paneller, stillendirilmemiş yerel `<select>` ve `window.confirm` bunlarla değiştirilmeli.
- Masaüstü çalışma zamanı: pencere varsayılan 1280×800, yeniden boyutlandırılabilir, tanımlı minimum yok. Dar pencere (≈640px) gerçek bir kullanım durumudur; bugün `md` altında sol menü tamamen kayboluyor ve yerine hiçbir gezinme gelmiyor.
- Performans bütçesi bağlayıcı: 1000+ öğelik arşiv. Sayfalama SQL'de (LIMIT/OFFSET), kart/satır için `content-visibility: auto`, arama 250ms debounce, İstatistikler lazy. Bu kazanımlar korunur.
- Çevrimdışı: font ve görsel varlıklar yerelden servis edilir; çalışma anında uzak kaynak çekilmez.
- **Dağıtım gerçeği:** NSIS + MSI; Authenticode kod imzalama sertifikası yok, SmartScreen "bilinmeyen yayıncı" uyarır. Güncelleme **uygulama içinden** yapılır: Hakkında sekmesi imzalı `latest.json` manifestini denetler, paketi indirir, Tauri güncelleme imzasıyla doğrular ve kurar (`docs/guncelleme.md`). Tauri imzası artefaktın doğruluğunu doğrular; Windows yayıncı kimliği değildir. Taşınabilir ZIP yoktur: Tauri'nin Windows hedefi değildir ve ayrı paketleme hattı + elle duman testi gerektirir. Pencere boyutu/konumu/maximize kalıcıdır; görünürlük geri yüklenmez.
- **Yerel AI opsiyoneldir ve donanıma uyar.** Tek anahtar; temiz kurulum kapalı başlar. AI
  kapalıyken **Asistan sohbeti ve hiyerarşi planı dışındaki her özellik deterministik
  çalışır**: tam-metin arama, kural tabanlı kategori eşleme, sayısal defter özeti, yinelenen/boş
  taksonomi temizliği. Motor **Vulkan** build'idir (tek küçük indirme; GPU'suz makinede CPU
  backend'e düşer); GPU hızlanması bugün yalnızca **NVIDIA**'da (AMD/Intel şimdilik CPU'da);
  **CUDA** yalnızca NVIDIA'da azami hız için ayrı opsiyondur.
  İndirme **yalnızca kullanıcı AI'a katılınca** yapılır; installer'a gömülmez.
- **Donanım tabanı:** çekirdek **8 GB RAM · GPU'suz · 4 çekirdek · ~10 GB boş disk** makinede
  çalışır; yalnızca WebView2 + gömülü yt-dlp gerekir. ffmpeg ilk kurulumda **sihirbazdan tek
  tıkla** indirilir (Ayarlar'ı aramaya gerek yok).
- **Model seçimi:** sohbet için **3B/7B/14B** (Q4) sabit hat + **serbest GGUF** dosyası
  ("doğrulanmadı" damgası taşır); gömme **BGE-M3**, whisper **base** varsayılan. Öneri
  ilk-kurulum sihirbazında **donanıma (RAM/GPU) göre** verilir; seçim kalıcıdır. Embedding'ler
  AI kapalıyken korunur; yeniden gömme yalnızca gömme modeli değişince yapılır.
- Dokunulmazlar: tüm özellikler, akışlar, Türkçe metinler, klavye kısayolları ve IPC/veri akışları korunur. Ek izinler: modal kullanımını azaltmak, etiket ve boş/hata durum metinlerini iyileştirmek (anlam ve vaat değişmez).
- Mevcut görsel dil (sıcak krem kâğıt `#faf7f1` + Georgia serif display + kiremit aksan `#9a3412`) **terk edilecek dünya** olarak kayda geçti; korunacak marka mirası değil.

## Brand Commitments

- Ad: **JointVault** (tek kelime, CamelCase). Wordmark bir "arşiv" fikrini taşımalı; mevcut lucide `Archive` ikonu tesadüfi, bağlayıcı değil.
- Ses: Türkçe, "sen" hitabı, sıcak ama teknik (mevcut metinlerin tonu korunur).
- Var olan görsel varlıklar: `public/favicon.svg`, `public/icons.svg`, `src-tauri/icons/*` paket ikonları. Korunur, gerekirse yeniden çizilir.
- Bağlayıcı estetik kısıtı yok; yalnızca ton **teknik/profesyonel** olarak sabitlendi. Tema: koyu ve açık tam kurulur, açılış koyu.

## Evidence on Hand

- Gerçek ürün kanıtı kodun kendisi: çalışan Tauri uygulaması, 30 React bileşeni, SQLite şeması, Rust komutları, gömülü yt-dlp/ffmpeg/whisper sidecar'ları, tarayıcı eklentisi.
- Gerçek içerik yok: depoda örnek/seed medya, ekran görüntüsü veya demo verisi bulunmuyor. Arayüz önizlemeleri için yazılacak her örnek başlık/görsel **sentetik** olarak işaretlenir; uydurulmuş metrik, müşteri adı, referans veya kapasite iddiası yazılmaz.
- Ekran görüntüsü/test altyapısı yok: görsel regresyon golden'ı, Storybook, test koşucusu yok. Doğrulama `npm run build` + `cargo check` + elle çalıştırma.
- Kullanıcının kendi arşivi (gerçek başlıklar, gerçek thumbnail'lar) tasarımın gerçek malzemesidir; arayüz 0 / 1 / 50 / 2000 öğe durumlarında çalışmalıdır.

## Sözlük

Arayüzün sözlüğü Türkçedir ve tekildir; eşanlamlı ikinci bir sözcük kullanılmaz.

| Kavram | Terim |
|---|---|
| Kullanıcının tüm medya kaydı | **Arşiv** |
| Tek bir kayıtlı öğe (post/video/makale) | **Kayıt** |
| Yerel medyayı işleyen araçlar bölümü | **Araçlar** |
| Yerel yapay zekâ sohbeti | **Asistan** |
| Kategorilere göre derlenmiş okunabilir derlem | **Defter** |
| Taksonomiyi üst/alt olarak yeniden düzenleyen öneri | **Plan Oluştur** |

"Kasa", "fiş", "araç kutusu", "yer imi", "gönderi" kullanılmaz.

## Product Principles

1. **Kaydetmek görünmez bir hareket olmalı.** Linki yapıştır ve bitti; onay diyaloğu, ikinci pencere, alan doldurma yok. Kaydetme her ekrandan erişilebilir ve uygulamanın en belirgin kontrolü olur.
2. **Durum her zaman okunur olmalı.** Her öğe tek bakışta nereden geldiğini (platform), ne durumda olduğunu (indirilmedi / kuyrukta / iniyor / yerel / hata) ve hangi araçların ona dokunabileceğini gösterir. Sessiz belirsizlik yok.
3. **Yoğunluk bir özelliktir.** Bu bir arşiv: 2000 satır taranabilir olmalı. Ferahlık için bilgi saklanmaz; hiyerarşi tipografi ve çizgiyle kurulur.
4. **Tek sözlük.** Buton, giriş, sekme, açılır panel, ilerleme, boş durum, hata: her biri tek bir biçimde görünür. Aynı işi yapan iki farklı kontrol bir hatadır.
5. **Kabuk sessiz, medya önde.** Renk ve ölçek kullanıcının kendi kapağına aittir. Arayüz süslenmez, çalışır.

## Accessibility & Inclusion

- Klavye bağlayıcı: Ctrl+K komut paleti, Escape ile kapatma, Enter ile onay, görünür odak halkasıyla tam Tab sırası. Fare gerektiren birincil eylem yok.
- Renk tek başına anlam taşımaz: platform ve indirme durumu her zaman metin/ikon eşliğinde yazılır.
- `prefers-reduced-motion` altında hareket anlamlı biçimde sadeleşir.
- Dar pencere (640–900px) birinci sınıf: gezinme kaybolmaz, tablolar yatay kaydırma yerine yeniden akar.
- Gövde metni en az WCAG AA kontrast; hairline çizgiler metin taşımaz.
