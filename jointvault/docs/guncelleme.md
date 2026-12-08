# Güncelleme ve dağıtım

Bu belge JointVault'un güncelleme akışını, imza modelini, yayın hattını ve sürüm
çıkarma runbook'unu anlatır. 2.0.0'dan itibaren uygulama **imzalı güncelleme paketini
kendisi indirir ve kurar**.

Kaynak depo: <https://github.com/serhattomak/joint> · Sürümler:
<https://github.com/serhattomak/joint/releases>

## Kullanıcı akışı

1. **Ayarlar → Hakkında → Güncellemeyi denetle**.
2. Uygulama, yapılandırılmış updater endpoint'ini okur:
   `https://github.com/serhattomak/joint/releases/latest/download/latest.json`.
   İstek yalnız düğmeye basılınca yapılır; açılışta ağa çıkılmaz.
3. Durumlar:
   - **Güncel:** yüklü sürüm en son imzalı sürümle aynı.
   - **Yeni sürüm var:** sürüm numarası ve sürüm notları gösterilir; **İndir ve kur**
     düğmesi paketi indirir, imzayı doğrular ve kurar.
   - **İndiriliyor:** ilerleme yüzdesi ve indirilen/toplam boyut görünür.
   - **Kuruldu:** **Yeniden başlat** düğmesi yeni sürümü açar.
   - **Yayın yok / otomatik paket yok:** updater manifesti bulunamazsa mevcut GitHub
     API denetimi yedek olarak çalışır; yayınlanan etiket, sürüm notları ve GitHub
     bağlantısı gösterilir. Bu durumda indirme ve kurulum kullanıcıya aittir.
   - **Kontrol edilemedi:** ağ/API hatası; **Yeniden dene** düğmesi kalır.
4. **Windows notu:** kurulum adımı başladığında uygulama kapanabilir. Yeniden
   açtığında yeni sürüm hazırdır. macOS/Linux'ta **Yeniden başlat** düğmesi görünür.

Hiçbir metin "Authenticode kod imzalı" iddiası taşımaz. Windows SmartScreen
"bilinmeyen yayıncı" uyarısı gösterebilir.

## İki ayrı imza

| İmza | Ne yapar | Durum |
|---|---|---|
| **Tauri updater imzası** | `latest.json` içindeki `.sig` ile güncelleme paketinin doğruluğunu ve kaynağını doğrular | **Var**; anahtar üretildi, public key `tauri.conf.json` içinde |
| **Authenticode kod imzası** | Windows'un yayıncı kimliğini doğrular, SmartScreen itibarını besler | **Yok**; sertifika alınmadı |

Tauri updater imzası olmadan güncelleme kurulumu reddedilir. Bu, Windows'un
"yayıncı" doğrulaması değildir; ikisi ayrı şeylerdir.

## Yapılandırma

`jointvault/src-tauri/tauri.conf.json`:

```json
{
  "bundle": {
    "createUpdaterArtifacts": true
  },
  "plugins": {
    "updater": {
      "pubkey": "<public key>",
      "endpoints": [
        "https://github.com/serhattomak/joint/releases/latest/download/latest.json"
      ]
    }
  }
}
```

- `bundle.createUpdaterArtifacts: true` NSIS/MSI yanında `.sig` dosyalarını üretir.
- `plugins.updater.pubkey` **public** anahtardır; repoya girebilir.
- Endpoint her zaman son yayınlanan sürümün `latest.json` dosyasını okur.

Rust ve JS tarafları:

- `tauri-plugin-updater = "=2.12.0"`, `tauri-plugin-process = "=2.3.1"`
  (`src-tauri/Cargo.toml`). Updater 2.13+ tauri 2.12 ister; bu hat tauri 2.11 ve
  Rust 1.93 ile uyumlu sürümlerde sabitlendi.
- `@tauri-apps/plugin-updater`, `@tauri-apps/plugin-process` (`package.json`).
- `src-tauri/src/lib.rs`: `tauri_plugin_updater::Builder` ve
  `tauri_plugin_process::init()` kayıtlı.
- `src-tauri/capabilities/default.json`: `updater:default`, `process:allow-restart`.
- Arayüz akışı `src/lib/updater.ts` ve `src/components/settings/AboutSettingsTab.tsx`
  içinde; testleri `src/lib/updater.test.ts` ve
  `src/components/settings/AboutSettingsTab.live.test.tsx`.

## İmza anahtarı

Anahtar bir kez üretilir ve **repoya girmez**:

```bash
npx tauri signer generate -w ~/.config/jointvault/jointvault-updater.key
```

Windows'ta önerilen yer:

| Dosya | Yol | Repoda mı? |
|---|---|---|
| Özel anahtar | `%USERPROFILE%\.config\jointvault\jointvault-updater.key` | Hayır |
| Public key | `%USERPROFILE%\.config\jointvault\jointvault-updater.key.pub` | Yalnız içeriği `tauri.conf.json` içinde |
| Parola | `%USERPROFILE%\.config\jointvault\jointvault-updater.password.txt` | Hayır |

- Public key'i `tauri.conf.json` içine koymak yeterlidir; özel anahtar ve parola
  yalnız yerel build ve CI secret'larında kullanılır.
- **Anahtarı veya parolayı kaybetmek güncellemeyi kırar.** Mevcut kullanıcılar yeni
  imzalı paket alamaz; yeni anahtar ancak elle kurulan yeni bir installer ile
  dağıtılabilir. Anahtarın yedeğini repo dışında, güvenli bir yerde tut.
- Anahtar rotasyonu otomatik değildir: yeni public key'i taşıyan sürüm kullanıcıya
  elle kurulmalıdır.

## Yayın workflow'u

`.github/workflows/release.yml` iki yolla çalışır:

- `v*` etiketi push edilince (ör. `v2.0.1`).
- `workflow_dispatch` ile elle.

Adımlar:

1. Windows runner, Node 22, Rust stable, `npm ci`. Checkout `lfs: true` ile
   `src-tauri/binaries/yt-dlp*.exe` LFS nesnesini çeker; dosya 1 MB'tan küçükse
   (LFS işaretçisi) build durur.
2. Etiket adı `package.json` sürümüyle eşleşiyor mu kontrolü.
3. `npm run verify:extension`, `npm run check`, `cargo test`.
4. `tauri-apps/tauri-action@v1`:
   - NSIS ve MSI installer'ları üretir,
   - `TAURI_SIGNING_PRIVATE_KEY` ve `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` ile `.sig`
     dosyalarını imzalar,
   - `latest.json` üretir (`updaterJsonPreferNsis: true`),
   - GitHub Release'i oluşturur ve dosyaları yükler.
5. `npm run package:extension` ile eklenti ZIP'ini üretir ve sürüme ekler.

Gerekli GitHub secret'ları:

| Secret | İçerik |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Özel anahtar dosyasının **içeriği** (veya yolu) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Özel anahtar parolası |

`GITHUB_TOKEN` workflow'a otomatiktir; `contents: write` izni vardır.

`latest.json` örneği:

```json
{
  "version": "2.0.1",
  "notes": "Sürüm notları",
  "pub_date": "2026-12-08T12:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<.sig dosyasının içeriği>",
      "url": "https://github.com/serhattomak/joint/releases/download/v2.0.1/JointVault_2.0.1_x64-setup.exe"
    }
  }
}
```

`releases/latest/download/latest.json` adresi her yeni yayında güncellenir.

## Yayın runbook'u

Bu adımlar dışa dönüktür (push/tag/GitHub Release). **Kullanıcı onayı olmadan
çalıştırılmaz.** Secret değerleri hiçbir komutta ekrana yazdırılmaz.

### 1. Secret'ları bir kez tanımla

PowerShell (değerler stdin'den gider, konsola basılmaz):

```powershell
Get-Content -Raw "$env:USERPROFILE\.config\jointvault\jointvault-updater.key" |
  gh secret set TAURI_SIGNING_PRIVATE_KEY
Get-Content -Raw "$env:USERPROFILE\.config\jointvault\jointvault-updater.password.txt" |
  gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

Kontrol:

```powershell
gh secret list
```

### 2. Sürümü ve yerel paketi doğrula

```powershell
cd jointvault
npm run verify:extension
npm run check
cargo test --manifest-path src-tauri/Cargo.toml
npm run package:extension
```

İmzalı yerel build (anahtar/parola değeri yazdırılmaz):

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.config\jointvault\jointvault-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Get-Content -Raw "$env:USERPROFILE\.config\jointvault\jointvault-updater.password.txt"
npx tauri build
```

Beklenen artefaktlar:

- `src-tauri/target/release/bundle/nsis/JointVault_2.0.1_x64-setup.exe` ve `.sig`
- `src-tauri/target/release/bundle/msi/JointVault_2.0.1_x64_en-US.msi` ve `.sig`

### 3. Etiketi yayınla

```bash
git push origin master
git tag v2.0.1
git push origin v2.0.1
```

Alternatif: GitHub Actions → Release → **Run workflow** (`workflow_dispatch`).

### 4. Yayını doğrula

Release sayfasında şunlar olmalı:

- `JointVault_2.0.1_x64-setup.exe` + `.sig`
- `JointVault_2.0.1_x64_en-US.msi` + `.sig`
- `latest.json`
- `jointvault-collector-2.0.1.zip`

`latest.json` içindeki `version` 2.0.1, `platforms.windows-x86_64.url` NSIS setup
dosyasını ve `signature` dolu olmalı.

### 5. Gerçek güncellemeyi dene

1. Eski sürümü (ör. 1.5.0) kur.
2. 2.0.1 yayınlandıktan sonra **Ayarlar → Hakkında → Güncellemeyi denetle**.
3. **İndir ve kur** → ilerleme → uygulama kapanır/yeniden açılır.
4. **Hakkında** sürümünün 2.0.1 olduğunu doğrula.

İmza yanlışsa kurulum reddedilir; paket çalışmaz. Authenticode olmadığı için
SmartScreen uyarısı sürebilir.

### 6. Geri dönüş

Otomatik geri alma (rollback) yoktur. Bozuk bir sürüm yayınlandıysa:

1. Düzeltilmiş yeni bir sürüm (ör. 2.0.2) yayınla; updater yalnız daha yeni sürüme
   geçer.
2. Gerekirse kullanıcı eski installer'ı elle kurar.
3. `latest.json` her zaman son yayını gösterdiği için eski bir sürümü "latest"
   yapmak güncelleme akışını bozar; yeni sürüm yayınlamak tek sağlıklı yoldur.

## Sürüm çıkarma kontrolü

1. `cd jointvault; npm run version:set 2.0.1` (`package.json`, `tauri.conf.json`,
   `Cargo.toml`, `extension/manifest.json`).
2. `cargo check --manifest-path src-tauri/Cargo.toml` ile `Cargo.lock` içindeki `app`
   sürümünü senkronla.
3. `npm run verify:extension` (dört sürüm kaynağı + `Cargo.lock`).
4. `npm run check` + `cargo test --manifest-path src-tauri/Cargo.toml`.
5. `npm run build`, `npm run package:extension`.
6. `npx tauri build` (imzalı NSIS/MSI + `.sig`).
7. Etiket `v2.0.1`, release workflow, sürüm notları.

## Taşınabilir paket kararı

**Bilinçli olarak ertelendi.** Tauri v2'nin Windows paket hedefleri NSIS ve MSI'dır;
yerleşik "portable ZIP" hedefi yoktur. Taşınabilir paket ayrı bir `--no-bundle`
derlemesi, `yt-dlp` sidecar'ının ve `extension/` kaynaklarının exe yanına
yerleştirilmesi ve temiz bir makinede elle duman testi gerektirir. Talep gelirse ayrı
bir paketleme betiği ve sürüm hattı olarak açılır.

## Sınırlar

- Authenticode kod imzalama sertifikası yoktur; SmartScreen uyarısı sürer.
- Tauri updater imzası yalnız güncelleme artefaktını doğrular; Windows yayıncı
  kimliğini doğrulamaz.
- Otomatik geri alma yoktur; yeni sürüm eskisinin üzerine yazılır.
- Updater endpoint'i GitHub Releases'e bağlıdır. Manifest yoksa Hakkında sekmesi
  GitHub API yedeğine düşer; kimlik doğrulamasız istekler saatlik sınırlara tabidir.
- Gerçek uçtan uca güncelleme (indirme + kurulum + relaunch) yalnız yayınlanmış bir
  sürümle denenebilir; otomatik testler akışı taklit eder, GUI elle test edilir.
