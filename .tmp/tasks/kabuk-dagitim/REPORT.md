# P1-5 — Kabuk ve Dağıtım Faz Raporu

Tarih: 2026-12-08
Durum: Tamamlandı (kapılar yeşil; GUI elle açılamadı, karşılığı test/kod kanıtıyla yazıldı)
Plan: `docs/superpowers/plans/2026-12-08-kabuk-dagitim.md` (gitignore'da, commit edilmedi)

## Yapılanlar

1. **Hakkında sekmesi** (`Ayarlar → Hakkında`, ayrı pencere yok)
   - Uygulama sürümü (`getVersion`, mono `data-num`).
   - Veri, veritabanı, yedekler ve indirme yolları; hata görünür.
   - GitHub deposu + sürüm notları dış bağlantıları.
   - "Tanılama raporunu kopyala": sürüm + platform + dört yol + FFmpeg/FFprobe/Whisper durumu panoya yazılır.
   - Kod imzalama dürüstlük notu (SmartScreen, imzalı iddiası yok).
2. **GitHub Releases sürüm denetimi**
   - Rust `check_latest_release` (`reqwest`, 12 sn timeout, `User-Agent: JointVault`).
   - `releases/latest` 200 → etiket; 404 → "yayın yok" (hata değil); diğer/bozuk → hata.
   - TS `isNewerVersion` sayısal karşılaştırma; `v` öneki ve notsuz (`body: null`) sürümler desteklenir.
   - Arayüz durumları: güncel / yeni sürüm (notlar + GitHub bağlantısı) / yayın yok / "Sürüm kontrol edilemedi" + "Yeniden dene".
   - Otomatik indirme/kurulum yok; `tauri-plugin-updater` eklenmedi (imza anahtarı ve imzalı manifest yok).
3. **Kalıcı pencere durumu**
   - `tauri-plugin-window-state` eklendi (gerekçe: Tauri'de yerleşik karşılığı yok; resmî eklenti).
   - Boyut, konum, maximize (ve dekorasyon/tam ekran) korunur; **görünürlük geri yüklenmez** (`--autostart` gizli açılışı ezilmesin).
   - Varsayılan pencere 1280×800 (zaten yapılandırılmıştı; değişmedi).
4. **Varsayılana dön**
   - `ConfirmDialog` onayı; yalnız `jv-*` ve `jointvault-theme` localStorage anahtarları silinir; DB/yedek/medya dokunulmaz; sayfa yenilenir.
5. **Tepsi hızlı eylemleri**
   - Menü: Göster · Panodan Kaydet · İndirmeleri Duraklat · Çıkış.
   - Panodan Kaydet: `ClipboardWatcher` ile aynı hat (`lib/clipboard-save.ts`); zaten arşivdeyse ikinci kayıt açmaz.
   - İndirmeleri Duraklat: turbo + yt-dlp, aktif + kuyruk. Kuyrukta bekleyen yt-dlp çağrısı Rust'ta tek kullanımlık iptal bayrağıyla kilit alınca durur; aktif süreç öldürülür (`--continue` verisi korunur). Sonuç tek `Notice`.
   - `DownloadsView` olay dinleyicisi artık turbo listesini de tazeler.
6. **Dağıtım dokümanı ve sözleşmeler**
   - `docs/kurulum.md`: sürüm 1.5.0, var olmayan portable ZIP vaadi kaldırıldı, Hakkında/güncelleme akışı eklendi.
   - `docs/guncelleme.md`: bugünkü elle denetim, imzalı otomatik güncellemenin açılma adımları, sürüm çıkarma kontrolü, taşınabilir paket kararı.
   - `DESIGN.md`: "Ayarlar → Hakkında ve kabuk eylemleri (bağlayıcı)" bölümü.
   - `PRODUCT.md`: kabuk maddesi ve dağıtım gerçeği güncellendi.
7. **Taşınabilir paket kararı: bilinçli erteleme.** Tauri v2 Windows hedefleri NSIS/MSI; portable ZIP ayrı `--no-bundle` derlemesi, sidecar/kaynak yerleşimi ve temiz makinede elle duman testi ister. Bu oturumda GUI açılamadığı ve maliyet düşük olmadığı için uygulanmadı; gerekçe `docs/guncelleme.md` içinde.

## Kapılar ve komutlar

| Komut | Sonuç |
|---|---|
| `cd jointvault; npm run check` | **exit 0** — typecheck + lint (yalnız mevcut uyarılar) + **61 test dosyası / 572 test geçti** |
| `cargo test --manifest-path src-tauri/Cargo.toml` | **exit 0** — **215 test geçti**, 0 başarısız |
| `cargo check --all-targets --manifest-path src-tauri/Cargo.toml` | **exit 0** |
| `cd jointvault; npm run build` | **exit 0** — Vite build tamam |
| GitHub API canlı kontrol: `GET /repos/serhattomak/joint/releases/latest` | **HTTP 200**, `tag=v1.5.0` (uygulama sürümü 1.5.0 → "Güncel") |

## Eklenen testler

- `jointvault/src/lib/about.test.ts` (6): sürüm karşılaştırma (`v` öneki, eski/yeni, ayrıştırılamayan), tanılama metni (dört yol + bileşen durumu + bilinmiyor), yalnız `jv-*` + `jointvault-theme` silen sıfırlama.
- `jointvault/src/components/settings/AboutSettingsTab.live.test.tsx` (4): sürüm + dört yol render'ı; yeni sürüm notları + GitHub bağlantısı; ağ hatasında "kontrol edilemedi" + "Yeniden dene"; varsayılana dön onay diyaloğu.
- `jointvault/src/lib/clipboard-save.test.ts` (3): platform/dosya adayı, düz makale/red, sorgulu uzantı.
- `jointvault/src/lib/downloads.test.ts` (+2): `pauseTargets` yalnız aktif/kuyruk iki motor; `isPausedError` yalnız `IPTAL:` işareti.
- Rust `update.rs` (6): 200 parse, 404 → `None`, 5xx → hata, bozuk gövde → hata, boş etiket → hata, `body: null` → boş not.
- Rust `tray.rs` (+1): menü kimlikleri → eylem eşlemesi (show/clipboard-save/pause-downloads/quit).
- Rust `download.rs` (+1): kuyruk kaydı tek kullanımlık (insert/take).
- Rust `lib.rs` (+1): pencere durumu bayrakları SIZE/POSITION/MAXIMIZED içerir, VISIBLE içermez.

## Commit listesi

```
27af213 feat(hakkinda): surum, yollar ve tanilama sekmesi
d0990b5 feat(hakkinda): GitHub Releases surum denetimi
7675923 feat(kabuk): pencere boyutu ve konumu kalici
43932e8 feat(hakkinda): varsayilana don yalniz tercihleri sifirlar
1b4b7c1 feat(kabuk): tepsi hizli eylemleri panodan kaydet ve duraklat
e2f6eda docs(dagitim): hakkinda, guncelleme ve tasinabilir paket karari
d42f6d2 fix(hakkinda): guncelleme denetimi uc durumlari
afc5735 test(hakkinda): surum, guncelleme ve sifirlama durumlari
```

## Elle senaryolar ve kanıt durumu

| Senaryo | Durum | Kanıt |
|---|---|---|
| Ayarlar → Hakkında: sürüm + dört yol + GitHub bağlantıları | ✅ (render) | `AboutSettingsTab.live.test.tsx` |
| Güncelleme: yeni sürüm notları + bağlantı | ✅ (render, sahte release) | live test + `isNewerVersion` testleri |
| Güncelleme: ağ hatası + yeniden dene | ✅ (render) | live test |
| Güncelleme: gerçek GitHub yanıtı | ✅ (API düzeyi) | HTTP 200, `v1.5.0`; GUI içinde çalıştırılmadı |
| Pencere boyutu/konumu/maximize kalıcı | ◐ (kod + test) | eklenti kaydı + bayrak testi; GUI açılıp kapatılmadı |
| Varsayılana dön: onay + yalnız tercihler | ✅ (mantık + diyalog) | unit test + live test; gerçek reload GUI'de denenmedi |
| Tepsi: Panodan Kaydet | ◐ (kod + sınıflandırma testi) | menü eşlemesi + `clipboard-save` testleri; gerçek tepsi tıklaması yapılmadı |
| Tepsi: İndirmeleri Duraklat (aktif + kuyruk) | ◐ (kod + hedef/iptal testi) | `pauseTargets`, `pending_key_is_single_use`, Rust iptal bayrağı; gerçek indirme duraklatılmadı |
| Kod imzası yok / SmartScreen metni | ✅ (metin) | Hakkında + `docs/kurulum.md` + `docs/guncelleme.md` |
| Taşınabilir paket kararı | ✅ (karar) | `docs/guncelleme.md` |

## Doğrulanamayanlar (açıkça)

- Uygulama GUI'si bu oturumda açılamadı: tepsi menüsüne gerçek tıklama, pencereyi kapat/aç, gerçek indirme duraklatma ve gerçek güncelleme denetimi ekranı çalıştırılmadı.
- Kurulum paketi üretilmedi (`npm run tauri build` çalıştırılmadı); NSIS/MSI ve SmartScreen davranışı doğrulanmadı.
- Kod imzalama sertifikası ve imzalı `latest.json` yok; imzalı otomatik güncelleme kurulmadı ve test edilmedi.
- GitHub API kimlik doğrulamasız saatlik sınıra tabidir; yoğun denetimde "kontrol edilemedi" görülebilir (tasarım gereği).

## Ertelenenler / dış bağımlılıklar

- **Taşınabilir ZIP:** bilinçli erteleme (gerekçe yukarıda ve `docs/guncelleme.md`).
- **İmzalı otomatik güncelleme:** imza anahtarı + yayınlanmış imzalı manifest + `@tauri-apps/plugin-updater` gerektirir; adımlar dokümante edildi, kod eklenmedi.
- **Otomatik release hattı:** bu fazın kapsamı değil; sürüm çıkarma kontrolü `docs/guncelleme.md` içinde.
- **Geri alma (rollback):** YAGNI; kurulum üzerine yazar.
