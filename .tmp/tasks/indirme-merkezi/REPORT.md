# P0-4 İndirme Merkezi — Faz Raporu

Tarih: 2026-12-08
Kapsam: `jointvault/` (Tauri v2 + React 19 + TS + SQLite + yt-dlp)
Plan: `docs/superpowers/plans/2026-12-08-indirme-merkezi.md`

## Sonuç

Planın altı görevi tamamlandı. `paused` durumu sözlüğe girdi; yt-dlp işleri
`item_id` anahtarlı Rust child registry'si üzerinden duraklatılıp `--continue`
ile sürdürülüyor; iki motorun hataları tek düğmeyle yeniden deneniyor; pencere
görünmezken biten iş Web Notification API'siyle duyuruluyor ve bildirime
tıklamak pencereyi öne getiriyor. `npm run check` ve
`cargo test --manifest-path src-tauri/Cargo.toml` yeşil.

## Kapılar (son çalıştırma)

| Komut | Sonuç |
|---|---|
| `cd jointvault; npm run check` | exit 0 — typecheck + lint (yalnız mevcut uyarılar) + **58 dosya / 557 test geçti** |
| `cargo test --manifest-path src-tauri/Cargo.toml` | exit 0 — **206 test geçti**, 0 başarısız (lib + main + doc) |
| `cd jointvault/src-tauri; cargo test remove_key --lib` | 2 test geçti (kırmızı→yeşil) |
| `cd jointvault; npx vitest run src/components/downloads/model.test.ts` | 5 test geçti (önce 2, sonra 3 test kırmızıydı) |
| `cd jointvault; npx vitest run src/components/downloads/TransferRow.test.tsx` | 5 test geçti (yeni 2 test önce kırmızıydı) |
| `cd jointvault; npx vitest run src/lib/notifications.test.ts` | 4 test geçti (modül yokken kırmızıydı) |

## Commit listesi

| Commit | Mesaj |
|---|---|
| `20812f6` | feat(indirme): paused durumu ve damgasi |
| `ae01248` | feat(indirme): yt-dlp surec iptali ve --continue |
| `663ca08` | feat(indirme): yt-dlp duraklat/devam |
| `680357d` | feat(indirme): hatalilari toplu yeniden dene |
| `c9ba228` | fix(indirme): hatali arsiv isleri indirme listesinde kalsin |
| `c9a2171` | feat(indirme): arka plan bildirimi |
| `367bdd1` | fix(indirme): duraklatilan isler indirme listesinde kalsin |
| `6efce11` | feat(bildirim): bildirime tiklayinca pencere one gelsin |

Not: Türkçe karakterler PowerShell komut satırı kodlamasında düşürüldü;
commit içerikleri doğru, yalnız başlıklarda `ı/ü/ç` ASCII'ye indi.

## Eklenen testler ve neyi çiviledikleri

- `src/components/downloads/model.test.ts`
  - `vaultStatus` — yt-dlp `paused` durumu İndirme Yöneticisi'nin tek satır
    diline çevrilir; `active/queued/error/done/none` eşlemesi korunur.
  - `retryFailedRows` — "Hatalıları yeniden dene" yalnız `error` satırlarını,
    turbo ve vault ayrımı yapmadan sırayla dener; biteni atlar; bir satırın
    hatası diğerlerini durdurmaz; hata yoksa hiçbir şey yapmaz.
- `src/components/downloads/TransferRow.test.tsx`
  - Aktif yt-dlp satırında `Duraklat` düğmesi `pauseVault(item)` çağırır.
  - `paused` yt-dlp satırında `Devam` düğmesi `resumeVault(item)` çağırır.
  - Mevcut turbo statik testleri korunur.
- `src/lib/notifications.test.ts`
  - `downloadNotification` başarı/hata metni Türkçe ve dosya adını taşır.
  - İzin yokken `notify` sessizce `false` döner (uygulama içi Notice devralır).
  - İzin varken bildirim kurulur (gövde + `/favicon.svg`), tıklama `onClick`'i
    çalıştırır.
  - `Notification` hiç yoksa `false`.
- `src-tauri/src/download.rs` (`#[cfg(test)]`)
  - `remove_key_matches_entry_and_leaves_others` — registry anahtarı tek seferde
    alınır, ikinci alma `None`, başka anahtarlar bozulmaz.
  - `remove_key_on_empty_registry_is_none` — boş registry güvenli.

## Uygulama özeti

1. **paused sözlüğü:** `Item['download_status']` + `Stamp state="paused"`
   (`duraklatıldı`, lucide `Pause`, nötr kenar). Arşiv satırı `Devam` düğmesi
   gösterir; kayıt modalı da `Duraklatıldı` + `Devam` paneli taşır.
2. **Rust registry:** `MEDIA_CHILDREN: Mutex<Option<HashMap<String, CommandChild>>>`;
   `cancel_media_download(item_id) -> bool`; `run_sidecar` hangi yoldan dönerse
   dönsün kaydı temizler. `download_media` argümanlarına `--continue` eklendi;
   `--no-part` eklenmedi.
3. **Duraklat/Devam:** `cancelMediaDownload` + `markMediaPausing` ile süreç
   öldürülünce komutun hata dönüşü `error` değil `paused` yazılır. `.part`
   korunur. `resumeDownload` oturum içinde son format/ayar tarifini yeniden
   oynatır; yoksa video/720. Duraklatma dosya silmez.
4. **Toplu retry:** Hata şeridi başlığında tek `Hatalıları yeniden dene`;
   `retryFailedRows` turbo + vault hatalarını sırayla dener, sonuç tek Notice:
   "N iş yeniden denendi."
5. **Bildirim:** `lib/notifications.ts` — izin bir kez istenir, `notify` izin
   yoksa `false`, tıklama `show_main_window` (Rust `raise_main_window`) +
   `setFocus`. Global `DownloadStrip` görünmezken turbo/vault bitiş ve hatalarını
   işletim sistemi bildirimiyle duyurur; görünürken DownloadsView uygulama içi
   Notice verir (çift kanal yok). `sync.ts` bildirimleri yeni modüle taşındı.
6. **Liste kök nedeni:** `listDownloadedItems` artık `paused` ve `error`
   durumlarını da döndürür — aksi hâlde duraklatılan/hatalı yt-dlp işi listeden
   düşüyor, duraklat/devam ve toplu retry erişilemez oluyordu.

**Web Notification kararı:** Mevcut Web Notification API'si kullanıldı; yeni
paket/eklenti yok. WebView2 bildirimi reddederse `notify` `false` döner ve
uygulama içi Notice devralır. Tepsi bildirimi güvenilmez çıkarsa
`tauri-plugin-notification`'a geçiş için tek yer `lib/notifications.ts`'tir.

## Plan ile kod arasındaki sapmalar

- `cancel_media_download` `Result<(), String>` yerine **`Result<bool, String>`**
  döner: `true` süreç gerçekten öldürüldü, `false` iş zaten bitti/başlamadı.
  Böylece iş bitmek üzereyken Duraklat'a basılırsa tamamlanan işin `done`
  durumu `paused` ile ezilmez (planın "Duraklatma yarışı" inceleme maddesi).
- Bildirim gizli/tepsi yolu **global `DownloadStrip`**'e bağlandı: DownloadsView
  bir sayfadır ve kullanıcı başka ekrandayken unmount olur; arka plan bildirimi
  her ekranda çalışmalı. DownloadsView görünür durumda uygulama içi Notice verir.
- Toplu retry testi DOM tıklaması yerine saf `retryFailedRows` yardımcısıyla
  çivilendi (repo deseni: @testing-library yok; ağır Tauri bağımlılıkları
  render etmeden). Düğme bağlantısı typecheck + kod incelemesiyle doğrulandı.
- Toplu retry'de vault satırı format diyaloğu **açmaz** (tek tık sözü); oturum
  içi son indirme tarifi yeniden oynatılır, tarif yoksa video/720 varsayılır.
  Tek satır "Yeniden dene" mevcut davranışı korur (gerçek formatları sorar).
- `ItemRecord`'a da `paused` dalı eklendi (plan dosya listesinde yoktu): aksi
  hâlde duraklatılmış kayıt kayıt modalında "kayıtsız" damgası + indirme
  menüsü gösteriyordu.

## Elle senaryolar (Task 6)

| # | Senaryo | Durum |
|---|---|---|
| 1 | YouTube indir → Duraklat → `.part` kalır, "Duraklatıldı" → Devam → tamamlanır, baştan inmez | **Çalıştırılamadı** (gerçek ağ + yt-dlp + GUI gerekir). Kod kanıtı: registry kill → `paused` yazımı; `--continue` argümanı `download.rs`; `resumeDownload` aynı format tarifini yeniden oynatır. Birim testleri registry ve Devam düğmesini çiviler. |
| 2 | Turbo indirme → Duraklat/Devam | Mevcut davranış korundu; Rust `turbo_download::tests::pause_then_resume_finishes_without_re_downloading_everything` geçiyor. GUI adımı çalıştırılamadı. |
| 3 | Üç hatalı iş → "Hatalıları yeniden dene" → üçü kuyruğa girer | `retryFailedRows` testi (2 satır, sıra, hata toleransı) geçiyor; gerçek motorlarla üç işlik GUI adımı çalıştırılamadı. Vault hatalarının listede kalması `listDownloadedItems` düzeltmesiyle sağlandı. |
| 4 | Pencere tepside → indirme biter → Windows bildirimi; tıkla → pencere öne gelir | **Çalıştırılamadı** (GUI/tepsi/OS bildirimi gerekir). Birim testleri metni, izin kapısını, `notify` kurulumunu ve tıklama geri çağrısını çiviler; tepsi öne getirme Rust `raise_main_window`'a bağlandı. WebView2'nin `document.hidden` ve Notification desteği sahada doğrulanmalı. |
| 5 | Uygulamayı kapat/aç → duraklatılmış işler kendiliğinden başlamaz | Kod kanıtı: yalnız turbo `queued` işleri motora verilir; yt-dlp tarafında `paused` hiçbir dağıtım yolundan geçmez; `paused` listede kalır ve Devam kullanıcıya bırakılır. Otomatik başlatan bir yol yok. GUI adımı çalıştırılamadı. |

## Doğrulanamayanlar / ertelenenler

- Gerçek YouTube/yt-dlp indirmesinde süreç öldürme, `.part` koruma ve
  `--continue` ile kaldığı yerden sürme: birim testleri mekanizmayı çiviler,
  gerçek ağ davranışı bu ortamda çalıştırılmadı.
- Windows tepsi bildirimi ve bildirime tıklayınca pencereyi öne getirme:
  GUI/OS entegrasyonu bu ortamda çalıştırılmadı. Web Notification yolu
  birim testli; `show_main_window` komutu `cargo check`/`cargo test` ile derlenir.
- Turbo duraklat/devam GUI senaryosu: motorun kendi Rust testi geçiyor, yeni
  GUI adımı çalıştırılmadı.
- Uygulama açılışında yt-dlp `active` kalmış işlerin uzlaştırılması bu fazın
  kapsamı dışında bırakıldı (mevcut davranış; `paused` işler etkilenmez).

## Sözleşme güncellemeleri

- `DESIGN.md`: damga sözlüğüne `duraklatıldı`; İndirme Yöneticisi'ne iki motor
  için Duraklat/Devam, tek `Hatalıları yeniden dene` düğmesi ve arka plan
  bildirimi kuralları eklendi.
- `PRODUCT.md`: indirme durumu maddesine iki motor Duraklat/Devam, tek tık
  yeniden deneme ve gizliyken OS bildirimi eklendi.
