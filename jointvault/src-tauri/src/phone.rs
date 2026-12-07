// Telefon erişimi — aynı axum köprüsü (127.0.0.1:48120) üzerinde cihaz token'lı
// mobil uçlar.
//
// Kararlar (kullanıcı onayladı, tartışmaya kapalı):
// - İkinci sunucu/port YOK; mevcut köprü genişletilir.
// - Varsayılan KAPALI. Kapalıyken köprü yalnız 127.0.0.1'e bağlanır; açıkken
//   0.0.0.0'a yeniden bağlanır (yeniden başlatma yok, bkz. `collect::run_bridge`).
// - Cihaz token'ları DÜZ METİN saklanmaz: dosyada yalnız sha256 özeti durur.
// - Token kapsamı ayrıdır: eklentinin köprü token'ı (`bridge_token`) yalnız
//   eklenti rotalarına, cihaz token'ı yalnız `/phone/*` rotalarına girer.
// - HTTPS yok (v1); kullanıcı arayüzde uyarılır.
//
// Mobil sayfa gömülüdür (`include_str!`): ayrı bir asset hattı kurulmaz.
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path as UrlPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Listener, Manager};
use tokio::sync::watch;

/// Köprünün portu; Host kapısı bu portla eşleşen adları kabul eder.
pub(crate) const BRIDGE_PORT: u16 = 48120;
const SETTINGS_FILE: &str = "phone_access.json";
const DEVICES_FILE: &str = "phone_devices.json";
const DB_FILE: &str = "jointvault.db";
/// Eşleşme kodu 2 dakika geçerlidir (tek kullanım).
const CODE_TTL: Duration = Duration::from_secs(120);
/// Ardışık yanlış kod denemesi kodu yakıp atar (kaba kuvvet freni).
const MAX_PAIR_FAILURES: u32 = 10;
/// Cihazın "son görüldü" damgası en fazla bu sıklıkla diske yazılır.
const LAST_SEEN_WRITE_MS: u64 = 60_000;
const PHONE_HTML: &str = include_str!("phone_page.html");

// --------------------------------------------------------------- ayarlar

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
#[serde(default)]
struct PhoneAccess {
    enabled: bool,
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// Telefon erişimi açık mı? Dosya her okumada tazelenir: ayar çalışma anında
/// değişir ve sürecin yeniden başlaması gerekmez.
pub(crate) fn is_enabled(app: &AppHandle) -> bool {
    config_dir(app)
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join(SETTINGS_FILE)).ok())
        .and_then(|raw| serde_json::from_str::<PhoneAccess>(&raw).ok())
        .map(|s| s.enabled)
        .unwrap_or(false)
}

fn write_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let dir = config_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&PhoneAccess { enabled }).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

// Köprü, ayar değişince dinleyiciyi (0.0.0.0 ↔ 127.0.0.1) yeniden bağlar.
static ACCESS_TX: OnceLock<watch::Sender<bool>> = OnceLock::new();

pub(crate) fn access_changes(app: &AppHandle) -> watch::Receiver<bool> {
    ACCESS_TX
        .get_or_init(|| watch::channel(is_enabled(app)).0)
        .subscribe()
}

fn notify_access_changed(app: &AppHandle) {
    if let Some(tx) = ACCESS_TX.get() {
        let _ = tx.send(is_enabled(app));
    }
}

// ---------------------------------------------------------- kelepçe (Host)

fn lan_ip() -> Option<IpAddr> {
    // UDP `connect` paket göndermez; yalnız varsayılan rotanın arayüzünü seçer.
    // Böylece ek bir "yerel IP" crate'i gerekmez.
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(IpAddr::V4(v4)),
        _ => None,
    }
}

pub(crate) fn lan_url() -> Option<String> {
    lan_ip().map(|ip| format!("http://{ip}:{BRIDGE_PORT}"))
}

/// Host izinli listede mi? DNS-rebinding koruması budur: yabancı bir alan adı
/// bu adrese çözülse bile `Host` başlığı listede olmadığı için reddedilir.
pub(crate) fn host_allowed(host: &str, enabled: bool, lan: Option<IpAddr>) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h == format!("127.0.0.1:{BRIDGE_PORT}") || h == format!("localhost:{BRIDGE_PORT}") {
        return true;
    }
    enabled && lan.map(|ip| h == format!("{ip}:{BRIDGE_PORT}")).unwrap_or(false)
}

/// İsteğin Host başlığı bu kurulum için geçerli mi?
pub(crate) fn host_ok(app: &AppHandle, headers: &HeaderMap) -> bool {
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| host_allowed(h, is_enabled(app), lan_ip()))
        .unwrap_or(false)
}

pub(crate) fn is_extension_origin(origin: &str) -> bool {
    let o = origin.to_ascii_lowercase();
    o.starts_with("chrome-extension://") || o.starts_with("moz-extension://")
}

/// Telefon sayfası kendi kaynağından mı istek atıyor? (same-origin)
fn origin_is_same(origin: &str, headers: &HeaderMap) -> bool {
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| origin.trim().eq_ignore_ascii_case(&format!("http://{h}")))
        .unwrap_or(false)
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

// --------------------------------------------------------------- cihazlar

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct StoredDevice {
    id: String,
    name: String,
    /// Cihaz token'ının sha256 özeti; token'ın kendisi hiçbir yere yazılmaz.
    token_hash: String,
    created_at: u64,
    last_seen_at: Option<u64>,
}

#[derive(Serialize, Deserialize, Default)]
struct DeviceFile {
    #[serde(default)]
    devices: Vec<StoredDevice>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    id: String,
    name: String,
    created_at: u64,
    last_seen_at: Option<u64>,
}

static DEVICES_LOCK: Mutex<()> = Mutex::new(());

fn read_devices(app: &AppHandle) -> Vec<StoredDevice> {
    let Ok(dir) = config_dir(app) else {
        return Vec::new();
    };
    match std::fs::read_to_string(dir.join(DEVICES_FILE)) {
        Ok(raw) => serde_json::from_str::<DeviceFile>(&raw)
            .map(|f| f.devices)
            .unwrap_or_else(|e| {
                log::warn!("phone_devices.json okunamadı: {e}");
                Vec::new()
            }),
        Err(_) => Vec::new(),
    }
}

fn write_devices(app: &AppHandle, devices: &[StoredDevice]) -> Result<(), String> {
    let dir = config_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&DeviceFile {
        devices: devices.to_vec(),
    })
    .map_err(|e| e.to_string())?;
    // Atomik: yarım yazılmış cihaz dosyası tüm token'ları sessizce düşürürdü.
    let tmp = dir.join(format!("{DEVICES_FILE}.tmp"));
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, dir.join(DEVICES_FILE)).map_err(|e| e.to_string())
}

fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// Sunulan token cihaz listesindeki bir özetle eşleşiyor mu? Sabit zamanlı
/// karşılaştırma (`collect::ct_eq`) kullanılır; özetler sabit uzunluktadır.
fn device_for_token(devices: &[StoredDevice], token: &str) -> Option<StoredDevice> {
    let presented = hash_token(token);
    devices
        .iter()
        .find(|d| crate::collect::ct_eq(&d.token_hash, &presented))
        .cloned()
}

/// `/phone/*` kapısının kararı: token bir cihazla eşleşmiyorsa `None` döner ve
/// uç 401 üretir. Revoke bu listeyi küçülttüğü için eski token anında düşer.
fn authorized_device(devices: &[StoredDevice], token: Option<&str>) -> Option<StoredDevice> {
    device_for_token(devices, token?)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn clean_device_name(raw: &str) -> String {
    let name: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(60)
        .collect();
    let name = name.trim();
    if name.is_empty() {
        "Telefon".to_string()
    } else {
        name.to_string()
    }
}

/// Yetkili istekte "son görüldü"yü tazeler; yol başarısızsa istek düşmez.
fn touch_device(app: &AppHandle, device_id: &str) {
    let now = now_ms();
    let _guard = DEVICES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut devices = read_devices(app);
    let Some(dev) = devices.iter_mut().find(|d| d.id == device_id) else {
        return;
    };
    let stale = dev
        .last_seen_at
        .map(|at| now.saturating_sub(at) >= LAST_SEEN_WRITE_MS)
        .unwrap_or(true);
    if !stale {
        return;
    }
    dev.last_seen_at = Some(now);
    let _ = write_devices(app, &devices);
}

fn add_device(app: &AppHandle, device: StoredDevice) -> Result<(), String> {
    let _guard = DEVICES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut devices = read_devices(app);
    devices.push(device);
    write_devices(app, &devices)
}

fn revoke_device(app: &AppHandle, device_id: &str) -> Result<(), String> {
    let _guard = DEVICES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut devices = read_devices(app);
    devices.retain(|d| d.id != device_id);
    write_devices(app, &devices)
}

// ------------------------------------------------------------ eşleşme kodu

struct PairCode {
    code: String,
    expires_at: SystemTime,
}

struct PairState {
    current: Option<PairCode>,
    failures: u32,
}

static PAIR: Mutex<PairState> = Mutex::new(PairState {
    current: None,
    failures: 0,
});

/// 8 haneli, sıfır dolgulu sayı kodu. QR ile okunur; elle yazılacaksa kısa.
fn new_code() -> String {
    let n = uuid::Uuid::new_v4().as_u128() % 100_000_000;
    format!("{n:08}")
}

fn valid_now(c: &PairCode, now: SystemTime) -> bool {
    now <= c.expires_at
}

/// Geçerli bir kod varsa aynısı döner (QR ekranda sabit kalır); yoksa üretilir.
fn ensure_code(state: &mut PairState, now: SystemTime) -> (String, SystemTime) {
    if let Some(c) = state.current.as_ref() {
        if valid_now(c, now) {
            return (c.code.clone(), c.expires_at);
        }
    }
    let code = new_code();
    let expires_at = now + CODE_TTL;
    state.current = Some(PairCode {
        code: code.clone(),
        expires_at,
    });
    state.failures = 0;
    (code, expires_at)
}

/// Kodu doğrular ve **tüketir** — aynı kod ikinci kez çalışmaz.
fn take_code(state: &mut PairState, code: &str, now: SystemTime) -> bool {
    let ok = state
        .current
        .as_ref()
        .map(|c| valid_now(c, now) && crate::collect::ct_eq(&c.code, code.trim()))
        .unwrap_or(false);
    if ok {
        state.current = None;
        state.failures = 0;
        return true;
    }
    state.failures = state.failures.saturating_add(1);
    if state.failures >= MAX_PAIR_FAILURES {
        state.current = None;
        state.failures = 0;
    }
    false
}

fn format_epoch_ms(at: SystemTime) -> u64 {
    at.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ------------------------------------------------------------------- QR

/// Eşleşme adresini QR SVG olarak üretir. QR modülleri qrcodegen'den gelir;
/// SVG'yi burada kurmak, `render` özellikli ikinci bir crate'i gerektirmez.
fn qr_svg(text: &str) -> Result<String, String> {
    use qrcodegen::{QrCode, QrCodeEcc};
    let qr = QrCode::encode_text(text, QrCodeEcc::Medium)
        .map_err(|_| "QR kodu üretilemedi.".to_string())?;
    let size = qr.size();
    let border = 4;
    let dim = size + border * 2;
    let mut path = String::new();
    for y in 0..size {
        for x in 0..size {
            if qr.get_module(x, y) {
                path.push_str(&format!("M{},{}h1v1h-1z", x + border, y + border));
            }
        }
    }
    Ok(format!(
        concat!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {dim} {dim}" "#,
            r#"shape-rendering="crispEdges" role="img" aria-label="Eşleşme QR kodu">"#,
            r##"<rect width="{dim}" height="{dim}" fill="#ffffff"/>"##,
            r##"<path d="{path}" fill="#000000"/></svg>"##
        ),
        dim = dim,
        path = path
    ))
}

// ------------------------------------------------------------- yetki (uçlar)

fn err(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

fn unauthorized() -> Response {
    err(StatusCode::UNAUTHORIZED, "Yetkisiz istek.")
}

/// Cihaz token'ı + Host + Origin kapıları birlikte. Eklenti token'ı buradan
/// geçemez (cihaz listesinde özeti yoktur) — kapsam ayrımı budur.
fn authorize(app: &AppHandle, headers: &HeaderMap) -> Result<StoredDevice, Response> {
    if !host_ok(app, headers) {
        return Err(err(StatusCode::FORBIDDEN, "Bu adres için erişim kapalı."));
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if !origin_is_same(origin, headers) {
            return Err(err(StatusCode::FORBIDDEN, "İstek kaynağı doğrulanamadı."));
        }
    }
    let Some(token) = bearer(headers) else {
        return Err(unauthorized());
    };
    let devices = read_devices(app);
    match authorized_device(&devices, Some(token)) {
        Some(device) => {
            touch_device(app, &device.id);
            Ok(device)
        }
        None => Err(unauthorized()),
    }
}

fn require_enabled(app: &AppHandle) -> Result<(), Response> {
    if is_enabled(app) {
        Ok(())
    } else {
        Err(err(
            StatusCode::FORBIDDEN,
            "Telefon erişimi kapalı. PC'de Ayarlar → Telefon erişimi bölümünden açın.",
        ))
    }
}

// ------------------------------------------------------------- rotalar

pub(crate) fn router() -> Router<AppHandle> {
    Router::new()
        .route("/", get(page))
        .route("/pair", get(page))
        .route("/phone/pair", post(pair))
        .route("/phone/state", get(state))
        .route(
            "/phone/upload",
            // Yükleme gövdesi belleğe alınmaz, akış olarak diske yazılır.
            post(upload).layer(DefaultBodyLimit::disable()),
        )
        .route("/phone/url", post(send_url))
        .route("/phone/formats", get(formats))
        .route("/phone/transfers", get(transfers))
        .route("/phone/file/{id}", get(file))
}

async fn page(State(app): State<AppHandle>, headers: HeaderMap) -> Response {
    if !host_ok(&app, &headers) {
        return err(StatusCode::FORBIDDEN, "Bu adres için erişim kapalı.");
    }
    let mut resp = Html(PHONE_HTML).into_response();
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        header::HeaderValue::from_static(
            "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; \
             script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; \
             frame-ancestors 'none'",
        ),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    resp
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairBody {
    code: String,
    #[serde(default)]
    device_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairResponse {
    token: String,
    device_id: String,
    device_name: String,
}

async fn pair(State(app): State<AppHandle>, headers: HeaderMap, Json(body): Json<PairBody>) -> Response {
    if !host_ok(&app, &headers) {
        return err(StatusCode::FORBIDDEN, "Bu adres için erişim kapalı.");
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if !origin_is_same(origin, &headers) {
            return err(StatusCode::FORBIDDEN, "İstek kaynağı doğrulanamadı.");
        }
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let consumed = {
        let mut pair = PAIR.lock().unwrap_or_else(|e| e.into_inner());
        take_code(&mut pair, &body.code, SystemTime::now())
    };
    if !consumed {
        return err(
            StatusCode::UNAUTHORIZED,
            "Kod geçersiz veya süresi doldu. PC'de yeni bir QR kod açın.",
        );
    }
    let name = clean_device_name(&body.device_name);
    let token = uuid::Uuid::new_v4().simple().to_string();
    let device = StoredDevice {
        id: uuid::Uuid::new_v4().simple().to_string(),
        name: name.clone(),
        token_hash: hash_token(&token),
        created_at: now_ms(),
        last_seen_at: Some(now_ms()),
    };
    if let Err(e) = add_device(&app, device.clone()) {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Cihaz kaydedilemedi: {e}"),
        );
    }
    (
        StatusCode::OK,
        Json(PairResponse {
            token,
            device_id: device.id,
            device_name: name,
        }),
    )
        .into_response()
}

async fn state(State(app): State<AppHandle>, headers: HeaderMap) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    Json(json!({
        "enabled": is_enabled(&app),
        "version": env!("CARGO_PKG_VERSION"),
        "deviceName": device.name,
    }))
    .into_response()
}

// ------------------------------------------------------------- yükleme

/// Yükleme hedefi dosyanın yanındaki ".jv-part" işareti; süren yükleme de
/// "sahiplenilmiş" sayılır, böylece iki eşzamanlı yükleme aynı adı almaz.
fn upload_part_path(target: &Path) -> PathBuf {
    let mut os = target.as_os_str().to_os_string();
    os.push(".jv-part");
    PathBuf::from(os)
}

/// Yol bir indirme ya da süren bir telefon yüklemesi tarafından tutuluyor mu?
fn upload_claimed(target: &Path) -> bool {
    crate::settings::is_claimed(target) || upload_part_path(target).exists()
}

/// Yüklenen dosya adı — güven sınırı. Ad yalnızca **dosya adıdır**: yol
/// ayırıcıları, denetim karakterleri ve Windows'ta yasak karakterler kesilir.
pub(crate) fn safe_upload_name(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    let mut name: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    while name.ends_with('.') || name.ends_with(' ') {
        name.pop();
    }
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return "dosya".to_string();
    }
    // FS sınırı: uzun adlar sessizce kesilmesin.
    let name: String = name.chars().take(160).collect();
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved {
        return format!("_{name}");
    }
    name
}

struct UploadResult {
    id: Option<String>,
    filename: String,
    size: u64,
    status: &'static str,
    error: Option<String>,
}

async fn upload(State(app): State<AppHandle>, headers: HeaderMap, mut multipart: Multipart) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let dir = match crate::settings::get_download_dir(app.clone()) {
        Ok(dir) => phone_target(Path::new(&dir)),
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("İndirme klasörü açılamadı: {e}"),
            )
        }
    };
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Telefon klasörü açılamadı: {e}"),
        );
    }
    let dir = match dir.canonicalize() {
        Ok(d) => d,
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Telefon klasörü hazırlanamadı: {e}"),
            )
        }
    };
    if let Err(e) = crate::paths::ensure_allowed(&app, &dir) {
        return err(StatusCode::INTERNAL_SERVER_ERROR, &e);
    }

    let mut results: Vec<UploadResult> = Vec::new();
    loop {
        let field = match multipart.next_field().await {
            Ok(Some(f)) => f,
            Ok(None) => break,
            Err(e) => {
                return err(
                    StatusCode::BAD_REQUEST,
                    &format!("Yükleme okunamadı: {e}"),
                )
            }
        };
        let Some(raw_name) = field.file_name().map(str::to_string) else {
            continue;
        };
        let filename = safe_upload_name(&raw_name);
        results.push(save_upload(&app, &device, &dir, &filename, field).await);
    }

    Json(
        results
            .into_iter()
            .map(|r| {
                json!({
                    "id": r.id,
                    "filename": r.filename,
                    "size": r.size,
                    "status": r.status,
                    "error": r.error,
                })
            })
            .collect::<Vec<Value>>(),
    )
    .into_response()
}

async fn save_upload(
    app: &AppHandle,
    device: &StoredDevice,
    dir: &Path,
    filename: &str,
    mut field: axum::extract::multipart::Field<'_>,
) -> UploadResult {
    let fail = |filename: &str, error: String| UploadResult {
        id: None,
        filename: filename.to_string(),
        size: 0,
        status: "error",
        error: Some(error),
    };

    // Adı ayır + parça dosyasını atomik sahiplen. Kilit yalnızca bu kısa bölümü
    // tutar; akış kilitsiz yazılır (parça dosyası adı zaten sahiplenir).
    let target = {
        let _guard = UPLOAD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        match crate::settings::unique_path_with(&dir.join(filename), upload_claimed) {
            Ok(t) => t,
            Err(e) => return fail(filename, e),
        }
    };
    let mut target = target;
    let part = upload_part_path(&target);
    let mut file = match tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part)
        .await
    {
        Ok(f) => f,
        Err(e) => {
            return fail(
                filename,
                format!("Dosya oluşturulamadı: {e}"),
            )
        }
    };

    let mut size: u64 = 0;
    while let Some(chunk) = match field.chunk().await {
        Ok(c) => c,
        Err(e) => {
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            return fail(filename, format!("Yükleme yarıda kaldı: {e}"));
        }
    } {
        if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut file, &chunk).await {
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            let space = fs4::available_space(dir).unwrap_or(u64::MAX);
            let msg = if space < 1024 * 1024 {
                "Diskte yeterli yer yok. Yer açıp yeniden deneyin.".to_string()
            } else {
                format!("Dosya yazılamadı: {e}")
            };
            return fail(filename, msg);
        }
        size += chunk.len() as u64;
    }
    // `write_all` hata verirse yukarıda döneriz; burada flush + kapat.
    if let Err(e) = tokio::io::AsyncWriteExt::flush(&mut file).await {
        drop(file);
        let _ = tokio::fs::remove_file(&part).await;
        return fail(filename, format!("Dosya yazılamadı: {e}"));
    }
    drop(file);

    if let Err(e) = tokio::fs::rename(&part, &target).await {
        // Hedef bu arada oluşmuş olabilir (ör. aynı adı hedefleyen bir indirme):
        // üzerine yazma yok, bir sonraki boş adı dene.
        let retry = crate::settings::unique_path_with(&dir.join(filename), upload_claimed);
        let renamed = match retry {
            Ok(next) if next != target => tokio::fs::rename(&part, &next).await.map(|_| next),
            _ => Err(e),
        };
        match renamed {
            Ok(next) => target = next,
            Err(e) => {
                let _ = tokio::fs::remove_file(&part).await;
                return fail(filename, format!("Dosya kaydedilemedi: {e}"));
            }
        }
    }

    let final_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.to_string());
    let id = uuid::Uuid::new_v4().simple().to_string();
    match db_insert(
        app,
        &DownloadRowInput {
            id: id.clone(),
            url: "telefon://yukleme".to_string(),
            filename: final_name.clone(),
            destination_path: target.to_string_lossy().to_string(),
            file_size: size,
            downloaded_size: size,
            status: "completed".to_string(),
            source: Some(format!("telefon:{}", device.name)),
        },
    )
    .await
    {
        Ok(()) => UploadResult {
            id: Some(id),
            filename: final_name,
            size,
            status: "completed",
            error: None,
        },
        Err(e) => UploadResult {
            id: None,
            filename: final_name,
            size,
            status: "error",
            // Dosya diskte duruyor: veri kaybı yok, yalnız kayıt düşmedi.
            error: Some(format!("Dosya kaydedildi ancak arşive yazılamadı: {e}")),
        },
    }
}

static UPLOAD_LOCK: Mutex<()> = Mutex::new(());

// ------------------------------------------------------------- link gönderme

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UrlBody {
    url: String,
    #[serde(default)]
    format_id: Option<String>,
}

fn validate_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Bağlantı boş olamaz.".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Geçersiz bağlantı: '-' ile başlayan adres kabul edilmez.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("Geçersiz bağlantı: yalnızca http:// veya https:// kabul edilir.".to_string());
    }
    Ok(trimmed.to_string())
}

/// yt-dlp'nin tanıdığı medya siteleri. Bu adreslerde içerik türüne bakmadan
/// yt-dlp kuyruğu seçilir: sayfanın HTML'i asla dosya olarak kaydedilmez.
fn is_known_media_host(url: &str) -> bool {
    const HOSTS: &[&str] = &[
        "youtube.com",
        "youtu.be",
        "youtube-nocookie.com",
        "instagram.com",
        "instagr.am",
        "tiktok.com",
        "twitter.com",
        "x.com",
        "facebook.com",
        "fb.watch",
        "vimeo.com",
        "dailymotion.com",
        "twitch.tv",
        "kick.com",
        "soundcloud.com",
        "reddit.com",
        "redd.it",
        "tumblr.com",
        "bilibili.com",
        "rumble.com",
        "streamable.com",
        "pinterest.com",
    ];
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    HOSTS.iter().any(|domain| {
        host == *domain
            || host
                .strip_suffix(domain)
                .map(|prefix| prefix.ends_with('.'))
                .unwrap_or(false)
    })
}

/// Linkin hangi motora gideceği. Format seçimi ya da bilinen medya sitesi
/// doğrudan yt-dlp der; kalanlarda HTML yanıtı da yt-dlp'ye yönlenir.
fn link_is_media(url: &str, format_id: Option<&str>, content_type: Option<&str>) -> bool {
    format_id.is_some()
        || is_known_media_host(url)
        || content_type
            .map(crate::turbo_download::is_html_content_type)
            .unwrap_or(false)
}

/// Telefon kaynaklı indirmelerin alt klasörü (yükleme ve link aynı yere iner).
const PHONE_FOLDER: &str = "Telefon";

/// Telefon kaynaklı indirmelerin hedefi: `<indirme klasörü>/Telefon`.
fn phone_target(root: &Path) -> PathBuf {
    root.join(PHONE_FOLDER)
}

fn phone_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = phone_target(Path::new(&crate::settings::get_download_dir(app.clone())?));
    std::fs::create_dir_all(&dir).map_err(|e| format!("Telefon klasörü açılamadı: {e}"))?;
    crate::paths::ensure_allowed(app, &dir)?;
    Ok(dir)
}

async fn send_url(State(app): State<AppHandle>, headers: HeaderMap, Json(body): Json<UrlBody>) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let url = match validate_url(&body.url) {
        Ok(u) => u,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    // Telefon kaynaklı transferde pencere öne gelir (mevcut davranış).
    crate::tray::raise_main_window(&app);
    let source = format!("telefon:{}", device.name);
    let format = body
        .format_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // Format seçilmediyse bile bilinen medya sitesi ya da HTML yanıtı yt-dlp'ye
    // gider. Turbo motoruna yalnızca gerçek dosya linki düşer; böylece bir
    // YouTube linki sayfa HTML'i olarak kaydedilemez.
    let content_type = match format {
        Some(_) => None,
        None if is_known_media_host(&url) => None,
        None => crate::turbo_download::turbo_probe_url(url.clone(), None)
            .await
            .ok()
            .and_then(|probe| probe.content_type),
    };
    let is_media = link_is_media(&url, format, content_type.as_deref());

    let job_id = if is_media {
        // Format seçildiyse bu bir medya linkidir: mevcut yt-dlp kuyruğu.
        let (kind, quality) = match format {
            Some(fmt) => match fmt {
                "auto" => ("video", "best"),
                "audio" => ("audio", "best"),
                "360" | "480" | "720" | "1080" | "1440" | "2160" => ("video", fmt),
                other => {
                    return err(
                        StatusCode::BAD_REQUEST,
                        &format!("Geçersiz format: {other}"),
                    )
                }
            },
            // Format seçilmedi: bilinen medya sitesi ya da HTML sayfa.
            None => ("video", "best"),
        };
        match start_media_job(&app, url, kind.to_string(), quality.to_string(), source).await {
            Ok(id) => id,
            Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        }
    } else {
        // Düz dosya — mevcut turbo motoru (yeni motor yazılmaz).
        match start_file_job(&app, url, source).await {
            Ok(id) => id,
            Err(e) => return err(StatusCode::BAD_GATEWAY, &e),
        }
    };
    (StatusCode::ACCEPTED, Json(json!({ "jobId": job_id }))).into_response()
}

async fn start_file_job(
    app: &AppHandle,
    url: String,
    source: String,
) -> Result<String, String> {
    let probe = crate::turbo_download::turbo_probe_url(url.clone(), None)
        .await
        .ok();
    // Son kapı: HTML yanıtı telefon akışında dosya olarak yazılmaz.
    if probe
        .as_ref()
        .and_then(|p| p.content_type.as_deref())
        .map(crate::turbo_download::is_html_content_type)
        .unwrap_or(false)
    {
        return Err("Bu bağlantı bir web sayfası; dosya olarak kaydedilmedi.".to_string());
    }
    let dir = phone_dir(app)?;
    let raw_name = probe
        .as_ref()
        .map(|p| p.filename.clone())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "indirme".to_string());
    let name = safe_upload_name(&raw_name);
    let target = crate::settings::unique_path_with(&dir.join(name), upload_claimed)?;
    crate::paths::ensure_allowed(app, &target)?;
    let settings = crate::settings::download_settings(app);
    let job_id = uuid::Uuid::new_v4().simple().to_string();
    let file_size = probe.as_ref().map(|p| p.file_size).unwrap_or(0);
    db_insert(
        app,
        &DownloadRowInput {
            id: job_id.clone(),
            url: url.clone(),
            filename: target
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "indirme".to_string()),
            destination_path: target.to_string_lossy().to_string(),
            file_size,
            downloaded_size: 0,
            status: "active".to_string(),
            source: Some(source),
        },
    )
    .await?;
    remember_job(&job_id);
    crate::turbo_download::turbo_start_download(
        app.clone(),
        json!({
            "job_id": job_id,
            "url": url,
            "filename": target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            "destination_path": target.to_string_lossy(),
            "file_size": file_size,
            "threads": settings.default_connections,
            // Sayfa HTML'i hedef dosyaya yazılmaz (telefon akışı).
            "reject_html": true,
        }),
    )
    .await
    .map_err(|e| {
        // Kayıt açıldı ama motor başlamadı: satır hata göstersin.
        let handle = app.clone();
        let id = job_id.clone();
        let message = e.clone();
        tauri::async_runtime::spawn(async move {
            let _ = db_set_terminal(&handle, &id, "error", 0, 0, Some(message)).await;
        });
        e
    })?;
    Ok(job_id)
}

async fn start_media_job(
    app: &AppHandle,
    url: String,
    kind: String,
    quality: String,
    source: String,
) -> Result<String, String> {
    let dir = phone_dir(app)?;
    let path_part = url.split(['?', '#']).next().unwrap_or("");
    let guess = safe_upload_name(
        path_part
            .rsplit('/')
            .find(|s| !s.is_empty())
            .unwrap_or("medya"),
    );
    let job_id = uuid::Uuid::new_v4().simple().to_string();
    db_insert(
        app,
        &DownloadRowInput {
            id: job_id.clone(),
            url: url.clone(),
            filename: guess,
            destination_path: dir.to_string_lossy().to_string(),
            file_size: 0,
            downloaded_size: 0,
            status: "active".to_string(),
            source: Some(source),
        },
    )
    .await?;
    remember_job(&job_id);

    let handle = app.clone();
    let id = job_id.clone();
    tauri::async_runtime::spawn(async move {
        let payload = json!({
            "item_id": id,
            "url": url,
            "kind": kind,
            "quality": quality,
            // Telefon kaynaklı her iş Telefon/ altına iner; PC içi indirmeler
            // subfolder göndermediği için kökte kalır.
            "subfolder": PHONE_FOLDER,
        });
        match crate::download::download_media(handle.clone(), payload).await {
            Ok(path) if path != "done" => {
                let p = PathBuf::from(&path);
                let size = tokio::fs::metadata(&p).await.map(|m| m.len()).unwrap_or(0);
                let name = p
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "medya".to_string());
                if let Err(e) =
                    db_complete_with_path(&handle, &id, &path, &name, size).await
                {
                    log::warn!("telefon medya kaydı güncellenemedi: {e}");
                }
            }
            Ok(_) => {
                if let Err(e) = db_set_terminal(&handle, &id, "completed", 0, 0, None).await {
                    log::warn!("telefon medya kaydı güncellenemedi: {e}");
                }
            }
            Err(e) => {
                if let Err(w) = db_set_terminal(&handle, &id, "error", 0, 0, Some(e)).await {
                    log::warn!("telefon medya kaydı güncellenemedi: {w}");
                }
            }
        }
        forget_job(&id);
    });
    Ok(job_id)
}

// ------------------------------------------------------------- formatlar

async fn formats(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let Some(url) = params.get("url").cloned() else {
        return err(StatusCode::BAD_REQUEST, "Bağlantı eksik.");
    };
    let url = match validate_url(&url) {
        Ok(u) => u,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };

    // Düz dosya mı, HTML sayfası mı? Yalnız sayfa linklerinde format kavramı
    // vardır; doğrudan dosya bağlantısı turbo motoruna gider (format yok).
    // Bilinen medya sitesinde içerik türüne bakılmaz: formatları yt-dlp verir.
    let is_html = if is_known_media_host(&url) {
        Some(true)
    } else {
        crate::turbo_download::turbo_probe_url(url.clone(), None)
            .await
            .ok()
            .and_then(|p| p.content_type)
            .map(|ct| crate::turbo_download::is_html_content_type(&ct))
    };
    if is_html == Some(false) {
        return Json(json!([])).into_response();
    }

    match crate::download::list_formats(app.clone(), json!({ "url": url })).await {
        Ok(opts) => {
            let mut heights: Vec<u32> = opts
                .iter()
                .filter(|o| o.vcodec != "none")
                .filter_map(|o| o.height)
                .collect();
            heights.sort_unstable_by(|a, b| b.cmp(a));
            heights.dedup();
            let mut out = vec![json!({
                "id": "auto",
                "label": "En iyi kalite (otomatik)",
                "filesize": Value::Null,
            })];
            let has_audio = opts.iter().any(|o| o.acodec != "none");
            if has_audio {
                out.push(json!({
                    "id": "audio",
                    "label": "Yalnız ses (m4a)",
                    "filesize": Value::Null,
                }));
            }
            for h in heights {
                let size = opts
                    .iter()
                    .filter(|o| o.height == Some(h))
                    .filter_map(|o| o.filesize)
                    .max();
                out.push(json!({
                    "id": h.to_string(),
                    "label": format!("{h}p"),
                    "filesize": size,
                }));
            }
            Json(out).into_response()
        }
        Err(e) => {
            if is_html == Some(true) {
                // HTML sayfa ama ayrıştırılamadı: düz dosya gibi davranmak
                // yanlış içerik indirir; dürüst hata.
                err(
                    StatusCode::BAD_GATEWAY,
                    &format!("Bu bağlantının formatları alınamadı: {e}"),
                )
            } else {
                err(
                    StatusCode::BAD_GATEWAY,
                    &format!("Bağlantı okunamadı: {e}"),
                )
            }
        }
    }
}

// ------------------------------------------------------------- transferler

async fn transfers(State(app): State<AppHandle>, headers: HeaderMap) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    let rows = match db_list(&app).await {
        Ok(r) => r,
        Err(e) => {
            // Arşiv henüz açılmamışsa (DB yok) boş liste yalan olmaz: 503.
            return err(StatusCode::SERVICE_UNAVAILABLE, &e);
        }
    };
    let live = live_snapshot();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let l = live.get(&row.id);
        let status = l.map(|l| l.status.clone()).unwrap_or_else(|| row.status.clone());
        let mut progress = if row.file_size > 0 {
            Some(
                ((row.downloaded_size as f64) * 100.0 / (row.file_size as f64)).round() as i64,
            )
        } else {
            None
        };
        if let Some(l) = l {
            progress = Some(l.percent.round() as i64);
        }
        if status == "completed" {
            progress = Some(100);
        }
        let size = if row.file_size > 0 {
            Some(row.file_size)
        } else {
            l.map(|l| l.file_size as i64).filter(|s| *s > 0)
        };
        let done = status == "completed" && Path::new(&row.destination_path).is_file();
        out.push(json!({
            "id": row.id,
            "title": row.filename,
            "status": status,
            "progress": progress,
            "size": size,
            "completedAt": if status == "completed" { Some(row.updated_at) } else { None },
            "fileId": if done { Some(row.id.clone()) } else { None },
        }));
    }
    Json(out).into_response()
}

async fn file(State(app): State<AppHandle>, headers: HeaderMap, UrlPath(id): UrlPath<String>) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    let Some(row) = (match db_get(&app, &id).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }) else {
        return err(StatusCode::NOT_FOUND, "Dosya bulunamadı.");
    };
    if row.status != "completed" {
        return err(StatusCode::CONFLICT, "Bu transfer henüz tamamlanmadı.");
    }
    let path = PathBuf::from(&row.destination_path);
    if !path.is_file() {
        return err(StatusCode::NOT_FOUND, "Dosya diskte bulunamadı.");
    }
    // Kayıt dosya yolu renderer/dış veriden gelebilir: izinli kök kapısı.
    if !crate::paths::is_allowed(&app, &path) {
        return err(StatusCode::FORBIDDEN, "Dosya izinli klasörde değil.");
    }
    serve_file(&path, &row.filename, &headers).await
}

async fn serve_file(path: &Path, filename: &str, headers: &HeaderMap) -> Response {
    let meta = match tokio::fs::metadata(path).await {
        Ok(m) => m,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("Dosya okunamadı: {e}")),
    };
    let total = meta.len();
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| parse_range(r, total));

    let (status, start, len) = match range {
        Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e - s + 1),
        None => (StatusCode::OK, 0, total),
    };
    let mut f = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("Dosya açılamadı: {e}")),
    };
    if start > 0 {
        use tokio::io::AsyncSeekExt;
        if let Err(e) = f.seek(std::io::SeekFrom::Start(start)).await {
            return err(StatusCode::INTERNAL_SERVER_ERROR, &format!("Dosya okunamadı: {e}"));
        }
    }
    use tokio::io::AsyncReadExt;
    let stream = tokio_util::io::ReaderStream::new(f.take(len));
    let mut resp = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type(path))
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename*=UTF-8''{}", rfc5987(filename)),
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store");
    if status == StatusCode::PARTIAL_CONTENT {
        resp = resp.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{total}", start + len - 1),
        );
    }
    resp.body(Body::from_stream(stream))
        .unwrap_or_else(|_| err(StatusCode::INTERNAL_SERVER_ERROR, "Yanıt kurulamadı."))
}

fn parse_range(raw: &str, total: u64) -> Option<(u64, u64)> {
    if total == 0 {
        return None;
    }
    let spec = raw.trim().strip_prefix("bytes=")?;
    // Çoklu aralık istenmezse ilki kullanılır (tarayıcılar tek aralık ister).
    let spec = spec.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        if n == 0 {
            return None;
        }
        return Some((total.saturating_sub(n), total - 1));
    }
    let start: u64 = a.parse().ok()?;
    let end = if b.is_empty() {
        total - 1
    } else {
        b.parse::<u64>().ok()?.min(total - 1)
    };
    if start > end || start >= total {
        return None;
    }
    Some((start, end))
}

fn content_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "opus" => "audio/ogg",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "txt" | "md" => "text/plain; charset=utf-8",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}

fn rfc5987(name: &str) -> String {
    let mut out = String::new();
    for b in name.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'!' | b'#' | b'$' | b'&' | b'+' | b'-'
            | b'.' | b'^' | b'_' | b'`' | b'|' | b'~' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ------------------------------------------------------------- SQLite

static DB_POOL: tokio::sync::Mutex<Option<sqlx::SqlitePool>> = tokio::sync::Mutex::const_new(None);

async fn db(app: &AppHandle) -> Result<sqlx::SqlitePool, String> {
    let mut guard = DB_POOL.lock().await;
    if let Some(pool) = guard.as_ref() {
        return Ok(pool.clone());
    }
    let path = config_dir(app)?.join(DB_FILE);
    if !path.exists() {
        return Err("Arşiv veritabanı henüz hazır değil.".to_string());
    }
    let opts = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(&path)
        .busy_timeout(Duration::from_secs(10));
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(opts)
        .await
        .map_err(|e| format!("Arşiv veritabanına ulaşılamadı: {e}"))?;
    *guard = Some(pool.clone());
    Ok(pool)
}

struct DownloadRowInput {
    id: String,
    url: String,
    filename: String,
    destination_path: String,
    file_size: u64,
    downloaded_size: u64,
    status: String,
    source: Option<String>,
}

struct DownloadRow {
    id: String,
    filename: String,
    status: String,
    destination_path: String,
    file_size: i64,
    downloaded_size: i64,
    updated_at: String,
}

async fn db_insert(app: &AppHandle, row: &DownloadRowInput) -> Result<(), String> {
    let pool = db(app).await?;
    sqlx::query(
        "INSERT INTO downloads (id, url, filename, destination_path, file_size, \
         downloaded_size, status, category, threads, speed_bps, eta_secs, error_message, source) \
         VALUES (?, ?, ?, ?, ?, ?, ?, 'other', 8, 0, 0, NULL, ?)",
    )
    .bind(&row.id)
    .bind(&row.url)
    .bind(&row.filename)
    .bind(&row.destination_path)
    .bind(row.file_size as i64)
    .bind(row.downloaded_size as i64)
    .bind(&row.status)
    .bind(row.source.as_deref())
    .execute(&pool)
    .await
    .map(|_| ())
    .map_err(|e| format!("İndirme kaydı oluşturulamadı: {e}"))
}

async fn db_set_terminal(
    app: &AppHandle,
    id: &str,
    status: &str,
    downloaded_size: u64,
    file_size: u64,
    error: Option<String>,
) -> Result<(), String> {
    let pool = db(app).await?;
    sqlx::query(
        "UPDATE downloads SET status = ?, downloaded_size = ?, \
         file_size = CASE WHEN ? > 0 THEN ? ELSE file_size END, error_message = ?, \
         speed_bps = 0, eta_secs = 0, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(status)
    .bind(downloaded_size as i64)
    .bind(file_size as i64)
    .bind(file_size as i64)
    .bind(error)
    .bind(id)
    .execute(&pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

async fn db_complete_with_path(
    app: &AppHandle,
    id: &str,
    path: &str,
    filename: &str,
    size: u64,
) -> Result<(), String> {
    let pool = db(app).await?;
    sqlx::query(
        "UPDATE downloads SET status = 'completed', destination_path = ?, filename = ?, \
         file_size = ?, downloaded_size = ?, error_message = NULL, speed_bps = 0, eta_secs = 0, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(path)
    .bind(filename)
    .bind(size as i64)
    .bind(size as i64)
    .bind(id)
    .execute(&pool)
    .await
    .map(|_| ())
    .map_err(|e| e.to_string())
}

async fn db_list(app: &AppHandle) -> Result<Vec<DownloadRow>, String> {
    let pool = db(app).await?;
    let rows = sqlx::query(
        "SELECT id, filename, status, destination_path, file_size, downloaded_size, updated_at \
         FROM downloads ORDER BY updated_at DESC LIMIT 100",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| format!("Transferler okunamadı: {e}"))?;
    rows.into_iter()
        .map(|r| {
            Ok(DownloadRow {
                id: r.try_get("id").map_err(|e| e.to_string())?,
                filename: r.try_get("filename").map_err(|e| e.to_string())?,
                status: r.try_get("status").map_err(|e| e.to_string())?,
                destination_path: r.try_get("destination_path").map_err(|e| e.to_string())?,
                file_size: r.try_get("file_size").map_err(|e| e.to_string())?,
                downloaded_size: r.try_get("downloaded_size").map_err(|e| e.to_string())?,
                updated_at: r.try_get("updated_at").map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

async fn db_get(app: &AppHandle, id: &str) -> Result<Option<DownloadRow>, String> {
    let pool = db(app).await?;
    let row = sqlx::query(
        "SELECT id, filename, status, destination_path, file_size, downloaded_size, updated_at \
         FROM downloads WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&pool)
    .await
    .map_err(|e| format!("Transfer okunamadı: {e}"))?;
    row.map(|r| {
        Ok(DownloadRow {
            id: r.try_get("id").map_err(|e| e.to_string())?,
            filename: r.try_get("filename").map_err(|e| e.to_string())?,
            status: r.try_get("status").map_err(|e| e.to_string())?,
            destination_path: r.try_get("destination_path").map_err(|e| e.to_string())?,
            file_size: r.try_get("file_size").map_err(|e| e.to_string())?,
            downloaded_size: r.try_get("downloaded_size").map_err(|e| e.to_string())?,
            updated_at: r.try_get("updated_at").map_err(|e| e.to_string())?,
        })
    })
    .transpose()
}

// ---------------------------------------------------- canlı ilerleme köprüsü

#[derive(Clone)]
struct Live {
    status: String,
    percent: f64,
    file_size: u64,
}

static LIVE: OnceLock<Mutex<HashMap<String, Live>>> = OnceLock::new();
static PHONE_JOBS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn live_map() -> &'static Mutex<HashMap<String, Live>> {
    LIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn job_set() -> &'static Mutex<HashSet<String>> {
    PHONE_JOBS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn remember_job(id: &str) {
    let mut set = job_set().lock().unwrap_or_else(|e| e.into_inner());
    // ponytail: üst sınır; yalnız bellekte büyüme freni, kalıcı kayıt değil.
    if set.len() > 500 {
        set.clear();
    }
    set.insert(id.to_string());
}

fn is_phone_job(id: &str) -> bool {
    job_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(id)
}

fn live_snapshot() -> HashMap<String, Live> {
    live_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// İş bitti: canlı katman silinir, DB satırı artık tek gerçeği söyler.
fn forget_job(id: &str) {
    live_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(id);
    job_set().lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

#[derive(Deserialize)]
struct TurboEvent {
    job_id: String,
    status: String,
    downloaded_size: u64,
    file_size: u64,
    percent: f64,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Deserialize)]
struct MediaEvent {
    #[serde(rename = "itemId")]
    item_id: String,
    percent: f64,
}

/// Motorların ilerleme olaylarını dinler. Yalnız telefonun başlattığı işlere
/// dokunur: masaüstü işlerinin durumu arayüzün kendi işidir.
pub(crate) fn start_listeners(app: AppHandle) {
    let turbo_app = app.clone();
    app.listen("turbo-download-progress", move |event| {
        let Ok(p) = serde_json::from_str::<TurboEvent>(event.payload()) else {
            return;
        };
        if !is_phone_job(&p.job_id) {
            return;
        }
        let terminal = matches!(p.status.as_str(), "completed" | "error" | "paused");
        live_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(
                p.job_id.clone(),
                Live {
                    status: p.status.clone(),
                    percent: p.percent,
                    file_size: p.file_size,
                },
            );
        if terminal {
            let app = turbo_app.clone();
            let id = p.job_id.clone();
            let status = p.status.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = db_set_terminal(
                    &app,
                    &id,
                    &status,
                    p.downloaded_size,
                    p.file_size,
                    p.error.clone(),
                )
                .await
                {
                    log::warn!("telefon indirme kaydı güncellenemedi: {e}");
                }
            });
        }
    });

    app.listen("download-progress", move |event| {
        let Ok(p) = serde_json::from_str::<MediaEvent>(event.payload()) else {
            return;
        };
        if !is_phone_job(&p.item_id) {
            return;
        }
        let mut map = live_map().lock().unwrap_or_else(|e| e.into_inner());
        let entry = map.entry(p.item_id).or_insert(Live {
            status: "active".to_string(),
            percent: 0.0,
            file_size: 0,
        });
        entry.percent = p.percent;
        entry.status = "active".to_string();
    });
}

// ------------------------------------------------------------- Tauri komutları

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessStatus {
    enabled: bool,
    lan_url: Option<String>,
    device_count: usize,
}

fn status(app: &AppHandle) -> AccessStatus {
    let enabled = is_enabled(app);
    AccessStatus {
        enabled,
        lan_url: if enabled { lan_url() } else { None },
        device_count: read_devices(app).len(),
    }
}

#[tauri::command]
pub fn phone_access_status(app: AppHandle) -> Result<AccessStatus, String> {
    Ok(status(&app))
}

#[tauri::command]
pub fn phone_access_set_enabled(app: AppHandle, enabled: bool) -> Result<AccessStatus, String> {
    write_enabled(&app, enabled)?;
    notify_access_changed(&app);
    Ok(status(&app))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairInfo {
    url: String,
    code: String,
    expires_at: u64,
    qr_svg: String,
}

#[tauri::command]
pub fn phone_access_pair_info(app: AppHandle) -> Result<PairInfo, String> {
    if !is_enabled(&app) {
        return Err(
            "Telefon erişimi kapalı. Önce Ayarlar → Telefon erişimi bölümünden açın.".to_string(),
        );
    }
    let url = lan_url().ok_or_else(|| {
        "LAN adresi bulunamadı. Bilgisayarın ağ bağlantısını kontrol edip yeniden deneyin."
            .to_string()
    })?;
    let (code, expires_at) = {
        let mut pair = PAIR.lock().unwrap_or_else(|e| e.into_inner());
        ensure_code(&mut pair, SystemTime::now())
    };
    let pair_url = format!("{url}/pair#{code}");
    let svg = qr_svg(&pair_url)?;
    Ok(PairInfo {
        url: pair_url,
        code,
        expires_at: format_epoch_ms(expires_at),
        qr_svg: svg,
    })
}

#[tauri::command]
pub fn phone_access_devices(app: AppHandle) -> Result<Vec<DeviceView>, String> {
    let mut devices: Vec<DeviceView> = read_devices(&app)
        .into_iter()
        .map(|d| DeviceView {
            id: d.id,
            name: d.name,
            created_at: d.created_at,
            last_seen_at: d.last_seen_at,
        })
        .collect();
    devices.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(devices)
}

#[tauri::command]
pub fn phone_access_revoke(app: AppHandle, device_id: String) -> Result<(), String> {
    revoke_device(&app, &device_id)
}

// ------------------------------------------------------------- testler

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    fn device(name: &str, token: &str) -> StoredDevice {
        StoredDevice {
            id: format!("id-{name}"),
            name: name.to_string(),
            token_hash: hash_token(token),
            created_at: 1,
            last_seen_at: None,
        }
    }

    #[test]
    fn pairing_code_expires_and_is_single_use() {
        let mut state = PairState {
            current: None,
            failures: 0,
        };
        let t0 = UNIX_EPOCH + Duration::from_secs(1_000);
        let (code, expires) = ensure_code(&mut state, t0);
        assert_eq!(code.len(), 8);
        assert!(valid_now(state.current.as_ref().unwrap(), t0));

        // Süre doldu: kod tüketilemez.
        let late = expires + Duration::from_secs(1);
        assert!(!take_code(&mut state, &code, late));

        // Yeni kod, süresi içinde bir kez çalışır.
        let (code2, _) = ensure_code(&mut state, t0);
        assert!(take_code(&mut state, &code2, t0));
        assert!(!take_code(&mut state, &code2, t0), "ikinci kullanım reddedilmeli");
    }

    #[test]
    fn pairing_code_dies_after_too_many_wrong_attempts() {
        let mut state = PairState {
            current: None,
            failures: 0,
        };
        let t0 = SystemTime::now();
        let (code, _) = ensure_code(&mut state, t0);
        for _ in 0..MAX_PAIR_FAILURES {
            assert!(!take_code(&mut state, "00000000", t0));
        }
        assert!(state.current.is_none(), "kod yakılmalı");
        assert!(!take_code(&mut state, &code, t0));
    }

    #[test]
    fn token_scopes_do_not_overlap() {
        let device_token = "cihaz-token-123";
        let bridge_token = "kopru-token-456";
        let devices = vec![device("telefon", device_token)];

        assert!(authorized_device(&devices, Some(device_token)).is_some());
        assert!(
            authorized_device(&devices, Some(bridge_token)).is_none(),
            "eklenti token'ı telefon rotalarına girmemeli"
        );
        // Ters yön: cihaz token'ı köprü token'ıyla eşleşmez (collect::authorize).
        assert!(!crate::collect::ct_eq(bridge_token, device_token));
    }

    #[test]
    fn revoked_device_token_is_rejected() {
        let token = "cihaz-token";
        let mut devices = vec![device("telefon", token)];
        assert!(authorized_device(&devices, Some(token)).is_some());
        devices.retain(|d| d.id != "id-telefon");
        assert!(
            authorized_device(&devices, Some(token)).is_none(),
            "iptal sonrası uç 401 üretmeli"
        );
    }

    #[test]
    fn lan_host_is_rejected_while_access_is_off() {
        let lan: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
        assert!(host_allowed("127.0.0.1:48120", false, Some(lan)));
        assert!(host_allowed("localhost:48120", false, Some(lan)));
        assert!(!host_allowed("192.168.1.20:48120", false, Some(lan)));
        assert!(!host_allowed("evil.example:48120", false, Some(lan)));
    }

    #[test]
    fn lan_host_is_accepted_when_access_is_on() {
        let lan: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
        assert!(host_allowed("192.168.1.20:48120", true, Some(lan)));
        assert!(
            !host_allowed("evil.example:48120", true, Some(lan)),
            "DNS rebinding: yabancı Host yine reddedilir"
        );
        assert!(!host_allowed("192.168.1.21:48120", true, Some(lan)));
        assert!(!host_allowed("192.168.1.20:48120", true, None));
    }

    #[test]
    fn upload_names_are_file_names_not_paths() {
        assert_eq!(safe_upload_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_upload_name("C:\\Windows\\win.ini"), "win.ini");
        assert_eq!(safe_upload_name("foto:1?.jpg"), "foto1.jpg");
        assert_eq!(safe_upload_name("   "), "dosya");
        assert_eq!(safe_upload_name(".."), "dosya");
        assert_eq!(safe_upload_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_upload_name("video.mp4 "), "video.mp4");
    }

    #[test]
    fn upload_names_never_overwrite_and_skip_reserved_parts() {
        let dir = std::env::temp_dir().join(format!("jv-phone-upload-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let base = dir.join("video.mp4");
        std::fs::write(&base, b"eski").unwrap();

        let claimed = |p: &Path| crate::settings::is_claimed(p) || upload_part_path(p).exists();
        let second = crate::settings::unique_path_with(&base, claimed).unwrap();
        assert_eq!(second.file_name().unwrap(), "video (2).mp4");

        // Süren bir yükleme aynı adı sahiplenmişse (2) atlanır, (3) verilir.
        std::fs::write(upload_part_path(&second), b"x").unwrap();
        let claimed = |p: &Path| crate::settings::is_claimed(p) || upload_part_path(p).exists();
        let third = crate::settings::unique_path_with(&base, claimed).unwrap();
        assert_eq!(third.file_name().unwrap(), "video (3).mp4");
        assert_eq!(std::fs::read(&base).unwrap(), b"eski", "üzerine yazılmamalı");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ranges_are_parsed_inclusively() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=100-", 1000), Some((100, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=900-2000", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("units=0-1", 1000), None);
    }

    #[test]
    fn qr_svg_starts_with_svg_root() {
        let svg = qr_svg("http://192.168.1.20:48120/pair#12345678").unwrap();
        assert!(svg.starts_with("<svg"));
        assert!(svg.contains("viewBox="));
    }

    // --- link sınıflandırması ve hedef klasör -----------------------------

    #[test]
    fn known_media_sites_go_to_ytdlp_even_without_format() {
        for url in [
            "https://youtu.be/pPv0KjInfWU?si=BIIVe17YGweHbqXU",
            "https://www.youtube.com/watch?v=pPv0KjInfWU",
            "https://m.youtube.com/shorts/pPv0KjInfWU",
            "https://www.instagram.com/reel/abc123/",
            "https://x.com/serhat/status/1",
            "https://www.tiktok.com/@serhat/video/1",
        ] {
            assert!(is_known_media_host(url), "{url} medya sitesi sayılmalı");
            assert!(link_is_media(url, None, None), "{url} yt-dlp'ye gitmeli");
            // İçerik türü eksik ya da yanlış olsa da karar değişmez.
            assert!(link_is_media(url, None, Some("video/mp4")));
        }
    }

    #[test]
    fn lookalike_hosts_are_not_known_media() {
        assert!(!is_known_media_host("https://notyoutube.com/watch?v=1"));
        assert!(!is_known_media_host("https://youtube.com.evil.example/watch?v=1"));
        assert!(!is_known_media_host("https://example.com/youtube.com"));
    }

    #[test]
    fn html_response_never_takes_the_file_engine() {
        assert!(link_is_media(
            "https://example.com/page",
            None,
            Some("text/html; charset=utf-8")
        ));
        assert!(link_is_media(
            "https://example.com/page",
            None,
            Some("application/xhtml+xml")
        ));
        // Aynı adres dosya içerik türüyle turbo motorunda kalır.
        assert!(!link_is_media(
            "https://example.com/file.zip",
            None,
            Some("application/zip")
        ));
        // Probu başarısız olsa bile format seçimi medya demektir.
        assert!(link_is_media(
            "https://example.com/file.bin",
            Some("auto"),
            Some("application/zip")
        ));
    }

    #[test]
    fn phone_target_folder_is_telefon() {
        let root = Path::new("C:\\Users\\ornek\\Downloads\\JointVault");
        assert_eq!(
            phone_target(root),
            root.join("Telefon"),
            "telefon işlerinin hedefi Telefon/ olmalı"
        );
    }
}
