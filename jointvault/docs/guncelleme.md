# Güncelleme ve dağıtım

Bu belge JointVault'un güncelleme akışını, sınırlarını ve imzalı otomatik güncellemenin
nasıl açılacağını anlatır. **Bugün imzalı otomatik güncelleme yoktur**; olmayan bir akış
varmış gibi gösterilmez.

## Bugünkü akış (elle denetim)

Kaynak depo: <https://github.com/serhattomak/joint> · Sürümler:
<https://github.com/serhattomak/joint/releases>

1. **Ayarlar → Hakkında → Güncellemeyi denetle**.
2. Rust tarafı `https://api.github.com/repos/serhattomak/joint/releases/latest` adresini
   `User-Agent: JointVault` ve `Accept: application/vnd.github+json` ile okur (12 sn zaman
   aşımı). İstek yalnız düğmeye basılınca yapılır; açılışta ağa çıkılmaz.
3. Dönen `tag_name` uygulama sürümüyle sayısal olarak karşılaştırılır (`v` öneki yok sayılır).
4. Durumlar:
   - **Yeni sürüm var:** etiket, sürüm notları ve GitHub bağlantısı gösterilir.
   - **Güncel:** en son yayınlanan etiket yazılır.
   - **Yayın yok (HTTP 404):** "Henüz yayınlanmış bir sürüm yok" — hata değil.
   - **Kontrol edilemedi:** ağ/API hatası; **Yeniden dene** düğmesi kalır.
5. Kullanıcı yeni kurulum dosyasını GitHub Releases'ten indirip çalıştırır. Uygulama
   kendini indirmez, kurmaz, yeniden başlatmaz.

Kod imzalama sertifikası **yoktur**. Windows SmartScreen "bilinmeyen yayıncı" uyarısı
gösterebilir; bu Hakkında sekmesinde ve `docs/kurulum.md` içinde açıkça yazılıdır. Hiçbir
metin "imzalı" iddiası taşımaz.

## İmzalı otomatik güncelleme nasıl açılır

Tauri'nin `tauri-plugin-updater` eklentisi imza doğrulaması ister; anahtar ve yayınlanmış
imzalı `latest.json` olmadan eklenmesi sahte bir akış üretir. Açmak için sırayla:

1. **Anahtar üret** (bir kez; özel anahtar repoya girmez):

   ```bash
   npm run tauri signer generate -- -w ~/.tauri/jointvault.key
   ```

   Çıkan **public key** `tauri.conf.json` içine, özel anahtar ve parolası CI secret'larına
   (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) girer.

2. **Yapılandır** — `src-tauri/tauri.conf.json`:

   ```json
   {
     "plugins": {
       "updater": {
         "pubkey": "<üretilen public key>",
         "endpoints": [
           "https://github.com/serhattomak/joint/releases/latest/download/latest.json"
         ]
       }
     },
     "bundle": {
       "createUpdaterArtifacts": true
     }
   }
   ```

3. **Eklentiyi ekle** (ancak anahtar girdikten sonra):
   - Rust: `tauri-plugin-updater = "2"` → `lib.rs` içinde
     `.plugin(tauri_plugin_updater::Builder::new().build())`
   - JS: `@tauri-apps/plugin-updater` (yeni npm paketi; bu fazda bilinçli eklenmedi)
   - Yetenek: `src-tauri/capabilities/default.json` içine `"updater:default"`.
   - Hakkında sekmesindeki elle denetim, imzalı akış açılınca
     `check()` / `downloadAndInstall()` çağrılarına bağlanır; mevcut GitHub etiket
     karşılaştırması yedek/önizleme olarak kalabilir.

4. **Yayınla** — CI'da imzalı derleme ve manifest:

   ```bash
   npm run tauri build -- --config src-tauri/tauri.conf.json
   ```

   `latest.json` şu şekle sahiptir (imza derleme çıktısından gelir):

   ```json
   {
     "version": "1.6.0",
     "notes": "Sürüm notları",
     "pub_date": "2026-12-08T12:00:00Z",
     "platforms": {
       "windows-x86_64": {
         "signature": "<imza>",
         "url": "https://github.com/serhattomak/joint/releases/download/v1.6.0/JointVault_1.6.0_x64-setup.exe"
       }
     }
   }
   ```

   `latest.json` ve imzalı kurulum dosyaları GitHub Release'e yüklenir. Endpoint
   `releases/latest/download/latest.json` olduğu için her yeni sürümde güncellenir.

5. **Test et:** eski sürümü kur → yeni sürümü taslak (draft) release'e yükle → güncellemeyi
   dene → imza doğrulanmadan kurulumun reddedildiğini ve doğru imzayla kurulduğunu gör.

Ayrıntılı resmî belge: <https://v2.tauri.app/plugin/updater/>

## Sürüm çıkarma kontrolü

1. `cd jointvault; npm run version:set <major.minor.patch>` — `package.json`,
   `tauri.conf.json`, `Cargo.toml`, `extension/manifest.json` aynı sürüme gelir.
2. `npm run check` + `cargo test --manifest-path src-tauri/Cargo.toml` yeşil.
3. `npm run tauri build` → NSIS (`*-setup.exe`) ve MSI (`*.msi`).
4. GitHub Release: etiket `v<major.minor.patch>`, kurulum dosyaları ve sürüm notları.
   (İmzalı akış açıldıysa `latest.json` da eklenir.)
5. Kurulumdan sonra **Ayarlar → Hakkında** sürümü doğrula.

## Taşınabilir paket kararı

**Bilinçli olarak ertelendi.** Gerekçe:

- Tauri v2'nin Windows paket hedefleri NSIS ve MSI'dır; yerleşik "portable ZIP" hedefi yoktur.
- Taşınabilir paket ayrı bir `--no-bundle` derlemesi, `yt-dlp` sidecar'ının ve `extension/`
  kaynaklarının exe yanına doğru yerleştirilmesi ve temiz bir makinede elle duman testi
  gerektirir. Bu, tek satırlık bir yapılandırma değişikliği değildir.
- Var olmayan bir ZIP vaat etmek yerine yol haritasına bırakıldı: talep gelirse ayrı bir
  paketleme betiği ve sürüm hattı olarak açılır.

## Sınırlar

- İmza anahtarı/sertifika ve yayınlanmış imzalı manifest dış bağımlılıktır; bu depoda yoktur.
- Otomatik geri alma (rollback) yoktur; yeni sürümü kurmak eski sürümün üzerine yazar.
- Güncelleme denetimi GitHub API'sine bağlıdır; kimlik doğrulamasız istekler saatlik
  sınırlara tabidir. Sınır aşılırsa "kontrol edilemedi" görünür.
