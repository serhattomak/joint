use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/*
 * SÜREN yt-dlp süreçleri: item_id anahtarlı registry. Duraklat = süreci
 * öldürmek (dosya ve `.part` diskte kalır); Devam yeni bir `download_media`
 * çağrısıdır ve `--continue` kaldığı yerden sürer. Kayıt hangi yoldan
 * dönülürse dönülsün `run_sidecar` sonunda temizlenir; böylece bitmiş işin
 * kaydı sızmaz ve iki kez öldürülmez.
 */
static MEDIA_CHILDREN: Mutex<Option<HashMap<String, CommandChild>>> = Mutex::new(None);

/// Süreç henüz açılmamış ama `download_media` çağrısı kuyrukta bekleyen işler.
/// Kuyruk kilidi sıralıdır; duraklatma yalnız çalışan çocuğu öldürürse,
/// bekleyen iş kilit açılınca indirmeye başlardı.
static MEDIA_PENDING: Mutex<Option<HashMap<String, ()>>> = Mutex::new(None);

/// Kuyrukta beklerken duraklatılan işler: kilit alınınca tüketilir ve indirme
/// hiç başlamaz. Bayrak tek kullanımlıktır; yeni (Devam) çağrısı temiz başlar.
static MEDIA_CANCELLED: Mutex<Option<HashMap<String, ()>>> = Mutex::new(None);

/// Duraklatılan kuyruk çağrısının TS tarafına döndürdüğü işaret. `startDownload`
/// bunu `error` değil `paused` olarak yorumlar.
pub(crate) const PAUSED_MARKER: &str = "IPTAL:duraklatildi";

/// Anahtarı registry'ye yazar; yoksa haritayı kurar.
fn insert_key<T>(map: &Mutex<Option<HashMap<String, T>>>, key: &str, value: T) {
    map.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert(key.to_string(), value);
}

/// Anahtarı registry'den tek atomik adımda alır. Jenerik: testte gerçek
/// `CommandChild` üretmeden aynı semantik çivilenir.
fn remove_key<T>(map: &Mutex<Option<HashMap<String, T>>>, key: &str) -> Option<T> {
    map.lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_mut()
        .and_then(|m| m.remove(key))
}

/// Kuyruk kaydını her çıkış yolunda temizleyen RAII bekçisi. Erken `?`
/// dönüşleri (eksik ffmpeg, geçersiz URL) kaydı sızdırmasın.
struct PendingKey(String);

impl Drop for PendingKey {
    fn drop(&mut self) {
        let _ = remove_key(&MEDIA_PENDING, &self.0);
    }
}

/// Duraklat: süren işin yt-dlp sürecini öldürür. Dönen `true` işin gerçekten
/// durdurulduğunu söyler; `false` iş zaten bitmiş olabilir — o zaman çağıran
/// durumu `paused` yazmamalıdır (biten işin `done` durumu ezilmesin).
///
/// Kuyrukta bekleyen (henüz süreç açmamış) çağrı da `true` döner: çağrı
/// iptal bayrağıyla kilit alınca indirmeye hiç başlamaz.
#[tauri::command]
pub fn cancel_media_download(item_id: String) -> Result<bool, String> {
    if let Some(child) = remove_key(&MEDIA_CHILDREN, &item_id) {
        // Süreç arada kendiliğinden bitmişse kill hata verir: durum yalan
        // söylenmez, çağıran `false` ile kendi akışına döner.
        let _ = remove_key(&MEDIA_PENDING, &item_id);
        return Ok(child.kill().is_ok());
    }
    if remove_key(&MEDIA_PENDING, &item_id).is_some() {
        insert_key(&MEDIA_CANCELLED, &item_id, ());
        return Ok(true);
    }
    Ok(false)
}

// Sequential queue: one active download. A second call blocks on `lock()`
// until the running one finishes; the frontend marks that item `queued` at
// invoke time and flips it to `active` on the first progress event below.
// ponytail: tauri re-exports tokio's Mutex, so no extra tokio features needed.
pub(crate) static QUEUE: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

#[derive(Clone, serde::Serialize)]
struct ProgressPayload {
    #[serde(rename = "itemId")]
    item_id: String,
    percent: f64,
    speed: Option<String>,
    eta: Option<String>,
}

// "[download] 12.3% of 45MiB at 1.2MiB/s ETA 00:30" — yüzde+hız+süre,
// hepsi char-scan (regex yok). Hız/ETA yoksa None.
fn parse_progress(line: &str) -> Option<(f64, Option<String>, Option<String>)> {
    let pct = line.find('%')?;
    let digits: String = line[..pct]
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if digits.is_empty() {
        return None;
    }
    let percent: f64 = digits.parse().ok()?;
    let rest = &line[pct + 1..];
    let speed = rest.find("at ").map(|i| {
        let s = rest[i + 3..].trim();
        let end = s.find("ETA").map(|j| j).unwrap_or(s.len());
        s[..end].trim().to_string()
    }).filter(|s| !s.is_empty() && *s != "Unknown");
    let eta = rest.find("ETA").map(|i| rest[i + 3..].trim().to_string()).filter(|s| !s.is_empty());
    Some((percent, speed, eta))
}

// yt-dlp, --ffmpeg-location dizininde DÜZ adlı ffmpeg.exe/ffprobe.exe arar;
// triple-suffixed sidecar adını GÖRMEZ. Bu yüzden ilk indirmede <indirme>/.tools
// altına düz adlarla kopyalanır (tek seferlik; sonraki çağrılar hızlı yolu kullanır).
//
// Kaynak artık kayıttan gelir (`components::require_tool`): **indirilenler
// (components/) → gömülü sidecar**. Böylece Ayarlar'dan indirilen ffmpeg de
// yt-dlp'ye görünür hâle gelir. Eski "exe yanı → CARGO_MANIFEST_DIR/binaries"
// varsayımı ve triple ad bilgisi burada TUTULMAZ: gömülü yol artıklarını
// `bundled_path` zaten hem `<ad>.exe` hem `<ad>-*.exe` biçiminde tarar.
fn ensure_ffmpeg_tools(
    app: &AppHandle,
    download_dir: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let tools = download_dir.join(".tools");
    // İdempotent hızlı yol: iki düz ad da duruyorsa yeniden kopyalama.
    if tools.join("ffmpeg.exe").exists() && tools.join("ffprobe.exe").exists() {
        return Ok(tools);
    }
    // Eksik araç yapılandırılmış sinyal üretir (BILESEN_EKSIK:<id>); ham OS
    // hatası ya da teknik bir "sidecar yok" metni kullanıcıya çıkmaz.
    let ffmpeg = crate::components::require_tool(app, "ffmpeg")?;
    let ffprobe = crate::components::require_tool(app, "ffprobe")?;
    std::fs::create_dir_all(&tools).map_err(|e| e.to_string())?;
    std::fs::copy(ffmpeg, tools.join("ffmpeg.exe")).map_err(|e| e.to_string())?;
    std::fs::copy(ffprobe, tools.join("ffprobe.exe")).map_err(|e| e.to_string())?;
    Ok(tools)
}
fn push_capped(buf: &mut String, chunk: &str) {
    buf.push_str(chunk);
    if buf.len() > 500 {
        let mut cut = buf.len() - 500;
        while !buf.is_char_boundary(cut) {
            cut += 1;
        }
        buf.drain(..cut);
    }
}

/// yt-dlp'ye `--cookies-from-browser` olarak verilebilecek tarayıcılar.
/// Argüman enjeksiyonuna karşı yalnızca bu liste kabul edilir.
const COOKIE_BROWSERS: &[&str] = &["chrome", "edge", "firefox", "brave", "opera", "vivaldi"];

/// Tarayıcı adını küçük harfe çevirir; izinli değilse `None`.
pub(crate) fn normalize_cookie_browser(raw: &str) -> Option<String> {
    let value = raw.trim().to_ascii_lowercase();
    if COOKIE_BROWSERS.contains(&value.as_str()) {
        Some(value)
    } else {
        None
    }
}

/// Çerez argümanlarını öncelik sırasıyla çözer: cookies.txt → payload →
/// ayarlardaki tarayıcı. Saf çekirdek; dosya varlığı ve ayar okuma çağıranın işi.
fn resolve_cookie_args(
    cookie_file: Option<&std::path::Path>,
    payload_browser: Option<&str>,
    setting_browser: Option<&str>,
) -> Vec<String> {
    if let Some(path) = cookie_file {
        return vec![
            "--cookies".to_string(),
            path.to_string_lossy().to_string(),
        ];
    }
    if let Some(browser) = payload_browser.and_then(normalize_cookie_browser) {
        return vec!["--cookies-from-browser".to_string(), browser];
    }
    if let Some(browser) = setting_browser.and_then(normalize_cookie_browser) {
        return vec!["--cookies-from-browser".to_string(), browser];
    }
    Vec::new()
}

fn cookie_args_for(app: &AppHandle, payload: Option<&serde_json::Value>) -> Vec<String> {
    let cookie_file = app
        .path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("cookies.txt"))
        .filter(|p| p.exists());
    let payload_browser = payload
        .and_then(|p| p.get("cookies_from_browser"))
        .and_then(|v| v.as_str());
    let setting_browser = crate::settings::download_settings(app).cookie_browser;
    resolve_cookie_args(cookie_file.as_deref(), payload_browser, Some(&setting_browser))
}

/// İndirme çıktı şablonu: aynı videonun farklı çözünürlük/kodek/format
/// seçimleri aynı dosya adına düşmesin. Çağrı başına deterministik olduğu için
/// aynı varyantın tekrarı ve `--continue` aynı dosyayı sürer.
fn download_output_template(target_dir: &std::path::Path, kind: &str) -> String {
    // Forward slashes: yt-dlp output templates treat backslash as escape.
    let dir = target_dir.to_string_lossy().replace('\\', "/");
    if kind == "audio" {
        format!("{dir}/%(title).100s [%(id)s] [%(format_id)s].%(ext)s")
    } else {
        format!("{dir}/%(title).100s [%(id)s] [%(height)sp %(format_id)s].%(ext)s")
    }
}

/// yt-dlp stderr/son hata metnini kullanıcıya okunabilir Türkçe mesaja çevirir.
/// Tanınmayan metin ve bileşen eksikliği sinyalleri olduğu gibi döner.
fn map_yt_dlp_error(raw: &str) -> String {
    if raw.contains("BILESEN_EKSIK:") {
        return raw.to_string();
    }
    let lower = raw.to_lowercase();
    let has_any = |needles: &[&str]| needles.iter().any(|n| lower.contains(n));

    if has_any(&[
        "could not copy",
        "cookie database",
        "database locked",
        "winerror 32",
    ]) {
        return "Tarayıcının çerez veritabanı kullanımda olduğu için okunamadı. Eklentideki Çerezleri Aktar veya cookies.txt yükleme yolunu kullanabilirsin.".to_string();
    }
    if has_any(&[
        "confirm your age",
        "age-restricted",
        "age restricted",
        "inappropriate for some users",
    ]) {
        return "Bu video yaş doğrulaması istiyor. YouTube oturumu olmadan yalnızca sınırlı kalite (ör. 720p) sunulur. Ayarlar → İndirmeler bölümünden tarayıcı çerezlerini seç ya da eklentideki Çerezleri Aktar ile cookies.txt aktar.".to_string();
    }
    if has_any(&["confirm you are not a bot", "not a bot"]) {
        return "YouTube bu isteği bot doğrulamasıyla engelledi. YouTube oturumu olmadan yalnızca sınırlı kalite (ör. 720p) sunulur. Ayarlar → İndirmeler bölümünden tarayıcı çerezlerini seç ya da eklentideki Çerezleri Aktar ile cookies.txt aktar.".to_string();
    }
    raw.to_string()
}

fn emit_progress(app: &AppHandle, item_id: &str, percent: f64, speed: Option<String>, eta: Option<String>) {
    let _ = app.emit(
        "download-progress",
        ProgressPayload {
            item_id: item_id.to_string(),
            percent,
            speed,
            eta,
        },
    );
}

#[tauri::command]
pub async fn download_media(app: AppHandle, payload: serde_json::Value) -> Result<String, String> {
    // Kapı: işe başlamadan yt-dlp'yi kayıttan çöz (indirilen → gömülü). Eksikse
    // `BILESEN_EKSIK:yt-dlp` hemen döner; kuyruk kilidi, progress olayı ya da
    // yarım klasör gibi kısmi yan etki oluşmaz. NOT: yt-dlp PAKETLE gömülü gelir
    // (kayıtta `download: None` → `downloadable=false`). Buradaki değişiklik
    // yalnızca ÇÖZÜMLEME biçimidir; yt-dlp'ye indirme kaynağı EKLEMEYİN.
    let yt_dlp = crate::components::require_tool(&app, "yt-dlp")?;
    // ponytail: iki anahtar da kabul edilir (istemci sürüm kaymalarına karşı).
    let get = |keys: &[&str]| -> Result<String, String> {
        keys.iter()
            .filter_map(|k| payload.get(k))
            .filter_map(|v| v.as_str())
            .next()
            .map(|s| s.to_string())
            .ok_or_else(|| format!("missing required key {}", keys[0]))
    };
    let item_id = get(&["item_id", "itemId"])?;
    let url = get(&["url"])?;
    let kind = get(&["kind"])?;
    // Yoksa 720p: eski istemciler quality göndermez.
    let quality = payload
        .get("quality")
        .and_then(|v| v.as_str())
        .unwrap_or("720");
    let height: u32 = match quality {
        "360" | "480" | "720" | "1080" | "1440" | "2160" => quality.parse().unwrap_or(720),
        _ => 720,
    };
    // format_id varsa preset'i ezer (FormatDialog gerçek seçenek sunar).
    let format_id = payload.get("format_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
    // "best": yükseklik tavanı olmadan en iyi video+ses (telefonun "otomatik"
    // seçimi). Eski istemciler bu değeri hiç göndermez; davranışları değişmez.
    let best = quality == "best";
    let format = match kind.as_str() {
        "video" => match format_id {
            Some(id) => format!("{id}+ba/b"),
            None if best => "bv*+ba/b".to_string(),
            None => format!("bv*[height<={height}]+ba/b[height<={height}]/b"),
        },
        "audio" => match format_id {
            Some(id) => id.to_string(),
            None => "ba[ext=m4a]/ba".to_string(),
        },
        _ => return Err("kind must be \"video\" or \"audio\"".to_string()),
    };
    /* Klasörün TEK kaynağı Ayarlar'dır (download_dir.txt). Buradaki eski yerel
       kopya {Downloads}/JointVault'a sabitlenmişti ve kullanıcının seçimini yok
       sayıyordu — yani ayar ekranda görünüyor ama indirmeyi etkilemiyordu. */
    let dir = std::path::PathBuf::from(crate::settings::get_download_dir(app.clone())?);
    let subfolder = payload
        .get("subfolder")
        .or_else(|| payload.get("platform"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let target_dir = match subfolder {
        Some(sub) => {
            // Alt klasör adı bir AD'dır, yol değildir: ayırıcı ve `..` kabul etme.
            // Aksi hâlde renderer `..\..\` ile indirme kökünün dışına yazdırabilirdi.
            if sub.contains("..")
                || sub.contains('/')
                || sub.contains('\\')
                || sub.contains(':')
            {
                return Err(format!("Geçersiz alt klasör adı: {sub}"));
            }
            let p = dir.join(sub);
            crate::paths::ensure_allowed(&app, &p)?;
            let _ = std::fs::create_dir_all(&p);
            p
        }
        None => dir.clone(),
    };
    let template = download_output_template(&target_dir, &kind);

    // Kuyruğa giriş: süreç henüz yok. Duraklat bu pencereyi de kapsar.
    insert_key(&MEDIA_PENDING, &item_id, ());
    let _pending = PendingKey(item_id.clone());
    let _guard = QUEUE.lock().await;
    // Kuyrukta beklerken duraklatıldıysa süreç hiç açılmaz. Bayrak tek
    // kullanımlıktır: tüketilince Devam çağrısı temiz başlar.
    if remove_key(&MEDIA_CANCELLED, &item_id).is_some() {
        return Err(PAUSED_MARKER.to_string());
    }
    emit_progress(&app, &item_id, 0.0, None, None);

    let mut args: Vec<String> = vec![
        "--newline".to_string(),
        // Kısmi `.part` dosyasını sürdür: duraklatma süreci öldürür, dosya
        // kalır; Devam aynı komutla kaldığı yerden iner. `--no-part` EKLEME.
        "--continue".to_string(),
        "--progress".to_string(),
        "--no-playlist".to_string(),
        "--print".to_string(),
        "after_move:filepath".to_string(),
        "-f".to_string(),
        format,
        "-o".to_string(),
        template,
    ];
    args.extend(cookie_args_for(&app, Some(&payload)));
    if kind == "video" {
        args.push("--merge-output-format".to_string());
        args.push("mp4".to_string());
    }
    // Birleştirme HARİÇ indirme yok: araçlar hazır değilse dürüst hata ver.
    let tools = ensure_ffmpeg_tools(&app, &dir)?;
    args.push("--ffmpeg-location".to_string());
    args.push(tools.to_string_lossy().replace('\\', "/"));
    // Argüman enjeksiyonu koruması: URL doğrulanır ve `--` ile konum argümanı
    // olduğu açıkça bildirilir (bkz. `validate_media_url`).
    validate_media_url(&url)?;
    args.push("--".to_string());
    args.push(url);
    run_sidecar(&app, &item_id, &yt_dlp, args).await
}

// `yt_dlp` çağrı yerinde `components::require_tool` ile çözülür (bkz.
// `download_media` başındaki kapı). Buraya hazır YOL gelir; eski sidecar
// çözümlemesi yalnızca exe yanına bakabildiği için indirilen/gömülü ayrımını
// göremezdi. yt-dlp gömülü kaldığından `downloadable` hâlâ false'tur: yalnızca
// çözümleme yolu değişti.
async fn run_sidecar(
    app: &AppHandle,
    item_id: &str,
    yt_dlp: &std::path::Path,
    args: Vec<String>,
) -> Result<String, String> {
    let (mut rx, child) = app
        .shell()
        .command(yt_dlp.to_string_lossy().to_string())
        .args(args)
        .spawn()
        .map_err(|e| e.to_string())?;

    MEDIA_CHILDREN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .insert(item_id.to_string(), child);

    let result = collect_sidecar_events(app, item_id, &mut rx).await;
    // Hangi yoldan dönülürse dönülsün kayıt temizlenir; bitmiş işin süreci
    // registry'de kalmaz (Duraklat artık onu bulamaz, doğrusu da bu).
    let _ = remove_key(&MEDIA_CHILDREN, item_id);
    result
}

async fn collect_sidecar_events(
    app: &AppHandle,
    item_id: &str,
    rx: &mut tauri::async_runtime::Receiver<CommandEvent>,
) -> Result<String, String> {
    let mut last_err = String::new();
    let mut candidate: Option<String> = None;
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(line) => {
                let text = String::from_utf8_lossy(&line);
                for part in text.split(['\n', '\r']) {
                    let t = part.trim();
                    // Final yol satırı: '%' yok, mutlak yol gibi başlar; SONuncusu tutulur.
                    if !t.is_empty()
                        && !t.contains('%')
                        && (t.starts_with('/')
                            || (t.len() >= 3
                                && t.as_bytes()[0].is_ascii_alphabetic()
                                && t.as_bytes()[1] == b':'
                                && (t.as_bytes()[2] == b'\\' || t.as_bytes()[2] == b'/')))
                    {
                        candidate = Some(t.to_string());
                    }
                    if let Some((p, s, e)) = parse_progress(part) {
                        emit_progress(&app, &item_id, p, s, e);
                    }
                }
            }
            CommandEvent::Stderr(line) => {
                push_capped(&mut last_err, &String::from_utf8_lossy(&line));
            }
            CommandEvent::Error(e) => push_capped(&mut last_err, &e),
            CommandEvent::Terminated(payload) => {
                if payload.code == Some(0) {
                    if let Some(path) = candidate {
                        if std::path::Path::new(&path).exists() {
                            return Ok(path);
                        }
                    }
                    // fallback: final yol yakalanamadıysa eski davranış
                    return Ok("done".to_string());
                }
                if last_err.trim().is_empty() {
                    last_err = match payload.code {
                        Some(code) => format!("yt-dlp exited with code {code}"),
                        None => format!("yt-dlp terminated (signal {:?})", payload.signal),
                    };
                }
                return Err(map_yt_dlp_error(&last_err));
            }
            _ => {}
        }
    }
    Err("yt-dlp ended without an exit status".to_string())
}

/// yt-dlp ile videonun HAZIR altyazısını (varsa) çek: video indirmeden, tr/en
/// dillerinde, SRT'ye çevirerek. Bulunan tek SRT'nin yolunu döner; altyazı yoksa
/// `Ok(None)`.
///
/// Neden analiz anında? Spec (§4.2) yalnız analiz istendiğinde çeker, indirme
/// sırasında değil. Best-effort: çağıran (`analyze::acquire_transcript`) hatayı yutar
/// ve sıradaki katmana düşer.
#[allow(dead_code)] // T5 (`analyze_media`) bağlayana kadar
pub(crate) async fn fetch_captions(
    app: &AppHandle,
    url: &str,
    langs: &str,
    job_id: &str,
) -> Result<Option<std::path::PathBuf>, String> {
    // Girdi doğrulaması: URL bir konum argümanıdır, `-` ile başlayamaz (injection).
    validate_media_url(url)?;
    let yt_dlp = crate::components::require_tool(app, "yt-dlp")?;
    let dir = std::env::temp_dir().join(format!("jv-analyze-{job_id}-subs"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // `--convert-subs srt` ffmpeg ister; yt-dlp düz adlı `ffmpeg.exe` arar.
    let tools = ensure_ffmpeg_tools(app, &dir)?;
    let mut args: Vec<String> = vec![
        "--skip-download".to_string(),
        "--write-subs".to_string(),
        "--write-auto-subs".to_string(),
        "--sub-langs".to_string(),
        langs.to_string(),
        "--convert-subs".to_string(),
        "srt".to_string(),
        "--no-playlist".to_string(),
        "--ffmpeg-location".to_string(),
        tools.to_string_lossy().replace('\\', "/"),
        "-P".to_string(),
        dir.to_string_lossy().replace('\\', "/"),
        "-o".to_string(),
        "%(title).100s [%(id)s].%(ext)s".to_string(),
    ];
    args.extend(cookie_args_for(app, None));
    args.push("--".to_string());
    args.push(url.to_string());
    let (mut rx, _child) = app
        .shell()
        .command(yt_dlp.to_string_lossy().to_string())
        .args(args)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut last_err = String::new();
    let mut exit_ok = false;
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stderr(line) => {
                push_capped(&mut last_err, &String::from_utf8_lossy(&line));
            }
            CommandEvent::Error(e) => push_capped(&mut last_err, &e),
            CommandEvent::Terminated(p) => {
                exit_ok = p.code == Some(0);
                break;
            }
            _ => {}
        }
    }
    // Çıkış kodu 0 olsa da altyazı olmayabilir: sonuç dosyasına bak.
    if let Some(found) = find_srt(&dir) {
        let dest = std::env::temp_dir().join(format!("jv-analyze-{job_id}-caps.srt"));
        std::fs::copy(&found, &dest).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(&dir);
        return Ok(Some(dest));
    }
    let _ = std::fs::remove_dir_all(&dir);
    if exit_ok {
        Ok(None)
    } else if last_err.trim().is_empty() {
        Err("yt-dlp altyazı indirmesi başarısız".to_string())
    } else {
        Err(map_yt_dlp_error(&last_err))
    }
}

/// Dizindeki ilk `.srt` dosyası (yt-dlp çıktısı lang ekli olabilir: `..tr.srt`).
#[allow(dead_code)] // T5 (`analyze_media`) bağlayana kadar
fn find_srt(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.is_file()
                && p.extension()
                    .map(|e| e.eq_ignore_ascii_case("srt"))
                    .unwrap_or(false)
        })
}

#[derive(Clone, serde::Serialize)]
pub struct FormatOption {
    pub id: String,
    pub height: Option<u32>,
    pub ext: String,
    pub vcodec: String,
    pub acodec: String,
    pub filesize: Option<u64>,
    pub fps: Option<f64>,
}

// ponytail: -J tek videonun tüm formatlarını döner; kuyruk kilidi YOK
/// yt-dlp'ye giden URL'yi doğrula — argüman enjeksiyonuna karşı.
///
/// Neden gerekli: yt-dlp'ye verilen bir konum argümanı `-` ile başlarsa yt-dlp onu
/// **seçenek** sanar (`--exec` gibi seçenekler komut çalıştırır). Ayrıca yalnızca
/// http/https kabul edilir: `file://`, `data:` ya da düz bir yol meşru bir
/// "indirme" girdisi değildir ve saldırı yüzeyini büyütür.
fn validate_media_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.starts_with('-') {
        return Err("Geçersiz bağlantı: '-' ile başlayan adres kabul edilmez.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("Geçersiz bağlantı: yalnızca http:// veya https:// adresleri kabul edilir.".to_string());
    }
    Ok(())
}

// (hızlı metadata, paralel okuma serbest).
#[tauri::command]
pub async fn list_formats(app: AppHandle, payload: serde_json::Value) -> Result<Vec<FormatOption>, String> {
    // Kapı: işe başlamadan yt-dlp'yi kayıttan çöz (indirilen → gömülü). Gömülü
    // kalır — kayıtta indirme kaynağı YOK (`downloadable=false`); yalnızca
    // `sidecar` yerine çözümlenmiş yolu çalıştırıyoruz, indirilebilir yapmıyoruz.
    let yt_dlp = crate::components::require_tool(&app, "yt-dlp")?;
    let url = payload
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or("missing required key url")?
        .to_string();
    validate_media_url(&url)?;
    let mut args: Vec<String> = vec![
        "-J".to_string(),
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
    ];
    args.extend(cookie_args_for(&app, Some(&payload)));
    // `--`: bundan sonrası konum argümanı — URL asla seçenek sayılmaz.
    args.push("--".to_string());
    args.push(url);
    let (mut rx, _child) = app
        .shell()
        .command(yt_dlp.to_string_lossy().to_string())
        .args(args)
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut out = String::new();
    let mut err = String::new();
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(line) => out.push_str(&String::from_utf8_lossy(&line)),
            CommandEvent::Stderr(line) => push_capped(&mut err, &String::from_utf8_lossy(&line)),
            CommandEvent::Error(e) => return Err(map_yt_dlp_error(&e)),
            CommandEvent::Terminated(p) => {
                if p.code != Some(0) {
                    let raw = if err.trim().is_empty() {
                        "yt-dlp format okuması başarısız".to_string()
                    } else {
                        err
                    };
                    return Err(map_yt_dlp_error(&raw));
                }
            }
            _ => {}
        }
    }
    let v: serde_json::Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
    let formats = v
        .get("formats")
        .and_then(|f| f.as_array())
        .ok_or("format listesi yok")?;
    let mut opts = Vec::new();
    for f in formats {
        let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
        let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none");
        if vcodec == "none" && acodec == "none" {
            continue;
        }
        opts.push(FormatOption {
            id: f.get("format_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            height: f.get("height").and_then(|v| v.as_u64()).map(|h| h as u32),
            ext: f.get("ext").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            vcodec: vcodec.to_string(),
            acodec: acodec.to_string(),
            filesize: f
                .get("filesize")
                .or_else(|| f.get("filesize_approx"))
                .and_then(|v| v.as_u64()),
            fps: f.get("fps").and_then(|v| v.as_f64()),
        });
    }
    Ok(opts)
}

#[cfg(test)]
mod tests {
    use super::{
        download_output_template, insert_key, map_yt_dlp_error, remove_key, resolve_cookie_args,
    };
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::Mutex;

    #[test]
    fn download_output_template_video_includes_height_and_format_id() {
        let template = download_output_template(Path::new("C:/dl/Video"), "video");
        assert_eq!(
            template,
            "C:/dl/Video/%(title).100s [%(id)s] [%(height)sp %(format_id)s].%(ext)s"
        );
        assert!(template.contains("%(height)s"));
        assert!(template.contains("%(format_id)s"));
    }

    #[test]
    fn download_output_template_audio_includes_format_id() {
        let template = download_output_template(Path::new("C:/dl/Ses"), "audio");
        assert_eq!(
            template,
            "C:/dl/Ses/%(title).100s [%(id)s] [%(format_id)s].%(ext)s"
        );
        assert!(!template.contains("%(height)s"));
        assert!(template.contains("%(format_id)s"));
    }

    #[test]
    fn download_output_template_keeps_target_dir_and_separates_variants() {
        let video = download_output_template(Path::new(r"C:\dl"), "video");
        assert!(video.starts_with("C:/dl/"));
        let render = |height: &str, format_id: &str| {
            video
                .replace("%(title).100s", "Baslik")
                .replace("%(id)s", "dQw4w9WgXcQ")
                .replace("%(height)s", height)
                .replace("%(format_id)s", format_id)
                .replace("%(ext)s", "mp4")
        };
        assert_ne!(render("720", "137+251"), render("1080", "248+251"));
        assert_ne!(render("720", "137+251"), render("720", "248+251"));

        let audio = download_output_template(Path::new(r"C:\dl"), "audio");
        assert!(audio.starts_with("C:/dl/"));
        let render_audio = |format_id: &str| {
            audio
                .replace("%(title).100s", "Baslik")
                .replace("%(id)s", "dQw4w9WgXcQ")
                .replace("%(format_id)s", format_id)
                .replace("%(ext)s", "m4a")
        };
        assert_ne!(render_audio("140"), render_audio("251"));
        assert_eq!(
            download_output_template(Path::new(r"C:\dl"), "video"),
            video,
            "şablon çağrı başına deterministik olmalı (--continue aynı dosyayı sürer)"
        );
    }

    #[test]
    fn resolve_cookie_args_prefers_cookies_txt_over_payload_and_setting() {
        let args = resolve_cookie_args(
            Some(Path::new("C:/data/cookies.txt")),
            Some("chrome"),
            Some("firefox"),
        );
        assert_eq!(
            args,
            vec![
                "--cookies".to_string(),
                "C:/data/cookies.txt".to_string()
            ]
        );
    }

    #[test]
    fn resolve_cookie_args_uses_payload_browser_before_setting() {
        let args = resolve_cookie_args(None, Some(" Edge "), Some("firefox"));
        assert_eq!(
            args,
            vec!["--cookies-from-browser".to_string(), "edge".to_string()]
        );
    }

    #[test]
    fn resolve_cookie_args_falls_back_to_setting_browser() {
        let args = resolve_cookie_args(None, None, Some("Firefox"));
        assert_eq!(
            args,
            vec!["--cookies-from-browser".to_string(), "firefox".to_string()]
        );
    }

    #[test]
    fn resolve_cookie_args_rejects_invalid_or_injected_browser() {
        assert!(resolve_cookie_args(None, Some("chrome --exec calc"), None).is_empty());
        assert!(resolve_cookie_args(None, Some("   "), None).is_empty());
        assert!(resolve_cookie_args(None, None, Some("safari")).is_empty());
        // Geçersiz payload değeri ayardaki geçerli tarayıcıya düşer.
        let args = resolve_cookie_args(None, Some("bilinmeyen"), Some("brave"));
        assert_eq!(
            args,
            vec!["--cookies-from-browser".to_string(), "brave".to_string()]
        );
    }

    #[test]
    fn map_yt_dlp_error_maps_age_gate_in_turkish() {
        let mapped = map_yt_dlp_error("ERROR: Sign in to confirm your age. This video may be inappropriate for some users.");
        assert_eq!(
            mapped,
            "Bu video yaş doğrulaması istiyor. YouTube oturumu olmadan yalnızca sınırlı kalite (ör. 720p) sunulur. Ayarlar → İndirmeler bölümünden tarayıcı çerezlerini seç ya da eklentideki Çerezleri Aktar ile cookies.txt aktar."
        );
        assert!(map_yt_dlp_error("Age-Restricted video").contains("yaş doğrulaması"));
        assert!(map_yt_dlp_error("age restricted content").contains("yaş doğrulaması"));
    }

    #[test]
    fn map_yt_dlp_error_maps_bot_check() {
        let mapped = map_yt_dlp_error("Sign in to confirm you're not a bot");
        assert!(mapped.contains("bot doğrulaması"));
        assert!(mapped.contains("Çerezleri Aktar"));
        assert!(map_yt_dlp_error("Confirm you are not a bot").contains("bot doğrulaması"));
        assert!(map_yt_dlp_error("not a bot").contains("Çerezleri Aktar"));
    }

    #[test]
    fn map_yt_dlp_error_maps_cookie_database_lock() {
        let expected = "Tarayıcının çerez veritabanı kullanımda olduğu için okunamadı. Eklentideki Çerezleri Aktar veya cookies.txt yükleme yolunu kullanabilirsin.";
        assert_eq!(
            map_yt_dlp_error("ERROR: Could not copy Chrome cookie database (WinError 32)"),
            expected
        );
        assert_eq!(map_yt_dlp_error("cookie database is locked"), expected);
        assert_eq!(map_yt_dlp_error("database locked"), expected);
    }

    #[test]
    fn map_yt_dlp_error_preserves_unrelated_and_missing_component_errors() {
        assert_eq!(map_yt_dlp_error("HTTP Error 404: Not Found"), "HTTP Error 404: Not Found");
        assert_eq!(
            map_yt_dlp_error("BILESEN_EKSIK:yt-dlp"),
            "BILESEN_EKSIK:yt-dlp"
        );
    }

    /*
     * Registry'nin saf çekirdeği: `CommandChild` gerçek süreç olmadan
     * üretilemez, bu yüzden anahtar işlemleri jenerik yardımcıyla çivilenir.
     * Duraklat'ın doğruluğu buna bağlı: iş bitince kayıt temizlenmeli, iki kez
     * alınmamalı, başka anahtarlar dokunulmamalı.
     */
    #[test]
    fn remove_key_matches_entry_and_leaves_others() {
        let map: Mutex<Option<HashMap<String, u8>>> = Mutex::new(Some(HashMap::from([
            ("a".to_string(), 1u8),
            ("b".to_string(), 2u8),
        ])));

        assert_eq!(remove_key(&map, "a"), Some(1));
        assert_eq!(remove_key(&map, "a"), None, "aynı anahtar ikinci kez alınmaz");
        assert_eq!(remove_key(&map, "yok"), None);
        assert_eq!(remove_key(&map, "b"), Some(2));
        assert_eq!(remove_key(&map, "b"), None);
    }

    #[test]
    fn remove_key_on_empty_registry_is_none() {
        let map: Mutex<Option<HashMap<String, u8>>> = Mutex::new(None);
        assert_eq!(remove_key(&map, "x"), None);
    }

    #[test]
    fn pending_key_is_single_use() {
        let map: Mutex<Option<HashMap<String, u8>>> = Mutex::new(None);
        assert_eq!(remove_key(&map, "i1"), None, "boş registry None döner");
        insert_key(&map, "i1", 1);
        assert_eq!(remove_key(&map, "i1"), Some(1));
        assert_eq!(remove_key(&map, "i1"), None, "bayrak tek kullanımlık");
    }
}
