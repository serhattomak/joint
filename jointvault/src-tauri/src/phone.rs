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
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Multipart, Path as UrlPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Listener, Manager};
use tokio::sync::watch;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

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
/// LAN'da yayınlanan kararlı ad. QR bu adı kullanır; yayın kurulamazsa IP'ye düşer.
pub(crate) const MDNS_HOST: &str = "jointvault.local";
const MDNS_SERVICE: &str = "_http._tcp.local.";
const MDNS_INSTANCE: &str = "JointVault";
const MDNS_FULLNAME: &str = "JointVault._http._tcp.local.";
/// Parçalı yükleme: tek istekte gelen parça ve toplam boyut sınırları.
const MAX_CHUNK_BYTES: usize = 8 * 1024 * 1024;
const MAX_UPLOAD_BYTES: u64 = 32 * 1024 * 1024 * 1024;
/// Yarım kalan parçalı oturum bellekte bu süre sonra temizlenir.
const UPLOAD_SESSION_TTL_MS: u64 = 24 * 60 * 60 * 1000;
const PHONE_HTML: &str = include_str!("phone_page.html");

// --------------------------------------------------------------- ayarlar

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct PhoneAccess {
    enabled: bool,
    /// Elle LAN IP geçersiz kılma (`phone_access.json` → `lanIp`). Geçersizse
    /// yok sayılır; otomatik seçim devreye girer.
    #[serde(rename = "lanIp")]
    lan_ip: Option<String>,
}

fn config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

fn read_settings(app: &AppHandle) -> PhoneAccess {
    config_dir(app)
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join(SETTINGS_FILE)).ok())
        .and_then(|raw| serde_json::from_str::<PhoneAccess>(&raw).ok())
        .unwrap_or_default()
}

/// Telefon erişimi açık mı? Dosya her okumada tazelenir: ayar çalışma anında
/// değişir ve sürecin yeniden başlaması gerekmez.
pub(crate) fn is_enabled(app: &AppHandle) -> bool {
    read_settings(app).enabled
}

fn write_settings(app: &AppHandle, settings: &PhoneAccess) -> Result<(), String> {
    let dir = config_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(SETTINGS_FILE), json).map_err(|e| e.to_string())
}

fn write_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    // `lanIp` gibi diğer alanlar korunur; aç/kapat onları silmez.
    let mut settings = read_settings(app);
    settings.enabled = enabled;
    write_settings(app, &settings)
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

/// Varsayılan rotanın arayüz IP'si. UDP `connect` paket göndermez; yalnız
/// varsayılan rotanın arayüzünü seçer. Ek bir "yerel IP" crate'i gerekmez.
fn default_route_ip() -> Option<IpAddr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() => Some(IpAddr::V4(v4)),
        _ => None,
    }
}

/// Operasyonel, loopback/link-local olmayan IPv4 arayüzleri. Host kapısı
/// erişim açıkken hepsini kabul eder; QR için `pick_lan_ip` birini seçer.
fn lan_ips() -> Vec<IpAddr> {
    if_addrs::get_if_addrs()
        .map(|list| {
            list.into_iter()
                .filter(|i| i.is_oper_up() && !i.is_loopback() && !i.is_link_local())
                .filter_map(|i| match i.ip() {
                    IpAddr::V4(v4) if !v4.is_unspecified() => Some(IpAddr::V4(v4)),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

fn is_private_v4(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(v4) if v4.is_private())
}

/// Özel adres tercihi: 192.168 > 10 > 172.16/12. Diğerleri 0.
fn private_rank(ip: IpAddr) -> u8 {
    let IpAddr::V4(v4) = ip else {
        return 0;
    };
    let [a, b, ..] = v4.octets();
    if a == 192 && b == 168 {
        3
    } else if a == 10 {
        2
    } else if a == 172 && (16..=31).contains(&b) {
        1
    } else {
        0
    }
}

/// `lanIp` yalnız kullanılabilir bir IPv4 ise geçerlidir; loopback, 0.0.0.0 ve
/// link-local yok sayılır. Genel bir IPv4 bilinçli olarak kabul edilir (elle
/// geçersiz kılma kullanıcının kararıdır).
fn parse_lan_override(raw: Option<&str>) -> Option<IpAddr> {
    let ip: IpAddr = raw?.trim().parse().ok()?;
    match ip {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() && !v4.is_link_local() => {
            Some(ip)
        }
        _ => None,
    }
}

/// QR/mDNS adresi için arayüz seçimi: elle geçersiz kılma → özel varsayılan
/// rota → en iyi özel aday → varsayılan rota → ilk aday.
fn pick_lan_ip(
    override_ip: Option<IpAddr>,
    default_route: Option<IpAddr>,
    candidates: &[IpAddr],
) -> Option<IpAddr> {
    if let Some(ip) = override_ip {
        return Some(ip);
    }
    if let Some(ip) = default_route.filter(|ip| is_private_v4(*ip)) {
        return Some(ip);
    }
    let best_private = candidates
        .iter()
        .copied()
        .filter(|ip| is_private_v4(*ip))
        .max_by_key(|ip| private_rank(*ip));
    best_private
        .or(default_route)
        .or_else(|| candidates.first().copied())
}

fn lan_ip(app: &AppHandle) -> Option<IpAddr> {
    pick_lan_ip(
        parse_lan_override(read_settings(app).lan_ip.as_deref()),
        default_route_ip(),
        &lan_ips(),
    )
}

pub(crate) fn lan_url(app: &AppHandle) -> Option<String> {
    lan_ip(app).map(|ip| format!("http://{ip}:{BRIDGE_PORT}"))
}

// ------------------------------------------------------------------ mDNS

struct MdnsState {
    daemon: Option<ServiceDaemon>,
    error: Option<String>,
}

static MDNS: Mutex<MdnsState> = Mutex::new(MdnsState {
    daemon: None,
    error: None,
});

fn mdns_lock() -> std::sync::MutexGuard<'static, MdnsState> {
    MDNS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Yayın açıkken "jointvault.local" adını LAN'a duyurur. Idempotenttir: ikinci
/// çağrı yeni daemon açmaz. Yayın kurulamazsa hata saklanır; QR IP'ye düşer.
pub(crate) fn sync_mdns(app: &AppHandle, enabled: bool) {
    let mut state = mdns_lock();
    if !enabled {
        if let Some(daemon) = state.daemon.take() {
            let _ = daemon.unregister(MDNS_FULLNAME);
            let _ = daemon.shutdown();
        }
        state.error = None;
        return;
    }
    if state.daemon.is_some() {
        return;
    }
    let Some(ip) = lan_ip(app) else {
        state.error = Some("LAN adresi bulunamadı.".to_string());
        return;
    };
    let started = ServiceDaemon::new()
        .map_err(|e| format!("mDNS başlatılamadı: {e}"))
        .and_then(|daemon| {
            let info = ServiceInfo::new(
                MDNS_SERVICE,
                MDNS_INSTANCE,
                &format!("{MDNS_HOST}."),
                ip.to_string(),
                BRIDGE_PORT,
                &[] as &[(&str, &str)],
            )
            .map_err(|e| format!("mDNS kaydı kurulamadı: {e}"))?;
            daemon
                .register(info.enable_addr_auto())
                .map_err(|e| format!("mDNS yayını başlamadı: {e}"))?;
            Ok(daemon)
        });
    match started {
        Ok(daemon) => {
            state.daemon = Some(daemon);
            state.error = None;
            log::info!("mDNS yayını açık: {MDNS_HOST}:{BRIDGE_PORT}");
        }
        Err(e) => {
            log::warn!("{e}");
            state.error = Some(e);
        }
    }
}

fn mdns_active() -> bool {
    let state = mdns_lock();
    state.daemon.is_some()
}

fn mdns_error() -> Option<String> {
    mdns_lock().error.clone()
}

/// Eşleşme adresinin tabanı: yayın açıksa mDNS adı, değilse LAN IP'si.
fn pair_base_url(app: &AppHandle) -> Option<String> {
    if mdns_active() {
        Some(format!("http://{MDNS_HOST}:{BRIDGE_PORT}"))
    } else {
        lan_url(app)
    }
}

/// Host izinli listede mi? DNS-rebinding koruması budur: yabancı bir alan adı
/// bu adrese çözülse bile `Host` başlığı listede olmadığı için reddedilir.
/// mDNS adı yalnız erişim açıkken listeye girer.
pub(crate) fn host_allowed(host: &str, enabled: bool, lan: Option<IpAddr>) -> bool {
    let h = host.trim().to_ascii_lowercase();
    if h == format!("127.0.0.1:{BRIDGE_PORT}") || h == format!("localhost:{BRIDGE_PORT}") {
        return true;
    }
    if !enabled {
        return false;
    }
    if h == format!("{MDNS_HOST}:{BRIDGE_PORT}") {
        return true;
    }
    lan.map(|ip| h == format!("{ip}:{BRIDGE_PORT}")).unwrap_or(false)
}

/// Erişim açıkken makinenin her yerel IPv4 arayüzü Host kapısından geçer;
/// QR birini seçer ama telefon başka arayüzden bağlanırsa da çalışır.
fn host_allowed_any(host: &str, enabled: bool, ips: &[IpAddr]) -> bool {
    enabled && ips.iter().any(|ip| host_allowed(host, true, Some(*ip)))
}

/// İsteğin Host başlığı bu kurulum için geçerli mi?
pub(crate) fn host_ok(app: &AppHandle, headers: &HeaderMap) -> bool {
    let enabled = is_enabled(app);
    let mut ips = lan_ips();
    if let Some(ip) = lan_ip(app) {
        ips.push(ip);
    }
    ips.sort();
    ips.dedup();
    headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(|h| host_allowed(h, enabled, None) || host_allowed_any(h, enabled, &ips))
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

/// Medya öğeleri (`<video>`, `<audio>`, `<img>`, indirme bağlantısı) istek
/// başlığına Bearer ekleyemez; bu üç GET ucunda token sorgudan da kabul edilir.
/// Yalnızca okuma uçlarıdır ve Host/Origin kapıları aynen uygulanır.
fn query_token(params: &HashMap<String, String>) -> Option<&str> {
    params
        .get("token")
        .map(String::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

/// `?download=1` medya ucunu oynatıcı yerine indirme (attachment) moduna alır.
fn is_download_request(params: &HashMap<String, String>) -> bool {
    params
        .get("download")
        .map(|v| v.trim() == "1")
        .unwrap_or(false)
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
    authorize_with(app, headers, None)
}

fn authorize_with(
    app: &AppHandle,
    headers: &HeaderMap,
    token_query: Option<&str>,
) -> Result<StoredDevice, Response> {
    if !host_ok(app, headers) {
        return Err(err(StatusCode::FORBIDDEN, "Bu adres için erişim kapalı."));
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if !origin_is_same(origin, headers) {
            return Err(err(StatusCode::FORBIDDEN, "İstek kaynağı doğrulanamadı."));
        }
    }
    let token = bearer(headers).or(token_query);
    let Some(token) = token else {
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
        .route("/phone/taxonomy", get(taxonomy))
        .route("/phone/library", get(library))
        .route(
            "/phone/library/{id}",
            get(library_detail).delete(delete_item),
        )
        .route("/phone/library/{id}/favorite", post(favorite))
        .route("/phone/library/{id}/tags", post(add_tag))
        .route("/phone/library/{id}/tags/{tag_id}", delete(remove_tag))
        .route("/phone/thumb/{id}", get(thumb))
        .route("/phone/media/{id}", get(media))
        .route("/phone/folder", get(folder))
        .route("/phone/folder/file", get(folder_file))
        .route("/phone/inbox", get(inbox))
        .route("/phone/inbox/{id}/dismiss", post(inbox_dismiss))
        .route("/phone/upload/init", post(upload_init))
        .route(
            "/phone/upload/{upload_id}",
            put(upload_chunk)
                .head(upload_head)
                .layer(DefaultBodyLimit::max(MAX_CHUNK_BYTES)),
        )
        .route("/phone/upload/{upload_id}/complete", post(upload_complete))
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

// ------------------------------------------------------- arama / tür / sayfa

/// `search-text.ts` ile aynı normalizasyon: Türkçe küçültme (I→ı, İ→i) +
/// NFD aksan katlama. Telefon arşivine düşen başlıklar masaüstü aramasında
/// bulunabilsin diye `items.search_text` bu metinle yazılır.
pub(crate) fn normalize_search_text(parts: &[&str]) -> String {
    let joined = parts
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut lowered = String::with_capacity(joined.len());
    for ch in joined.chars() {
        match ch {
            'I' => lowered.push('ı'),
            'İ' => lowered.push('i'),
            _ => lowered.extend(ch.to_lowercase()),
        }
    }
    lowered
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        // NFD ç/ş/ğ/ö/ü/â vb. aksanları çözer; Türkçe noktasız 'ı' çözülmez
        // (search-text.ts'teki TR_FOLD ile aynı). Tam eşleşme için açıkça katla.
        .map(|c| match c {
            'ç' => 'c',
            'ğ' => 'g',
            'ı' => 'i',
            'ö' => 'o',
            'ş' => 's',
            'ü' => 'u',
            'â' => 'a',
            'î' => 'i',
            'û' => 'u',
            _ => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Kütüphane türü dosya uzantısından türetilir; `items` tablosunda tür kolonu
/// yoktur (masaüstü de türü yoldan çıkarır).
pub(crate) fn kind_for_path(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" | "mkv" | "webm" | "mov" | "avi" | "ts" | "flv" | "wmv" => "video",
        "mp3" | "m4a" | "aac" | "wav" | "flac" | "ogg" | "opus" => "audio",
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "avif" | "bmp" | "tiff" | "tif" => "image",
        _ => "other",
    }
}

const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "mkv", "webm", "mov", "avi", "ts", "flv", "wmv"];
const AUDIO_EXTS: &[&str] = &["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus"];
const IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "tiff", "tif",
];

/// Tür filtresinin SQL parçası. Uzantı listeleri `kind_for_path` ile aynı
/// olmalıdır; "other" bilinen tüm uzantıların tümleyenidir.
fn kind_sql(kind: &str) -> Option<String> {
    let any = |exts: &[&str]| -> String {
        exts.iter()
            .map(|e| format!("LOWER(i.local_path) LIKE '%.{e}'"))
            .collect::<Vec<_>>()
            .join(" OR ")
    };
    match kind {
        "video" => Some(format!("({})", any(VIDEO_EXTS))),
        "audio" => Some(format!("({})", any(AUDIO_EXTS))),
        "image" => Some(format!("({})", any(IMAGE_EXTS))),
        "other" => Some(format!(
            "NOT ({})",
            [VIDEO_EXTS, AUDIO_EXTS, IMAGE_EXTS]
                .iter()
                .map(|l| format!("({})", any(l)))
                .collect::<Vec<_>>()
                .join(" OR ")
        )),
        _ => None,
    }
}

/// Sayfalama sınırları: negatif offset 0'a, limit 1..=100'e çekilir. Varsayılan
/// 48, masaüstü ızgarasıyla aynı ritim.
pub(crate) fn page_bounds(offset: Option<i64>, limit: Option<i64>) -> (i64, i64) {
    let offset = offset.unwrap_or(0).max(0);
    let limit = limit.unwrap_or(48).clamp(1, 100);
    (offset, limit)
}

struct UploadResult {
    id: Option<String>,
    item_id: Option<String>,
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
    let dir = match upload_dir(&app) {
        Ok(d) => d,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };

    let mut results: Vec<UploadResult> = Vec::new();
    // Opsiyonel koleksiyon alanı dosyalardan önce/sonra gelebilir; sayfa onu
    // metin alanı olarak gönderir. Yoksa arşiv kaydı koleksiyonsuz açılır.
    let mut collection_id: Option<String> = None;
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
        let field_name = field.name().map(str::to_string);
        let raw_name = field.file_name().map(str::to_string);
        let Some(raw_name) = raw_name else {
            if field_name.as_deref() == Some("collectionId") {
                if let Ok(bytes) = field.bytes().await {
                    collection_id = String::from_utf8(bytes.to_vec())
                        .ok()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                }
            }
            continue;
        };
        let filename = safe_upload_name(&raw_name);
        results.push(
            save_upload(&app, &device, &dir, &filename, collection_id.clone(), field).await,
        );
    }

    Json(
        results
            .into_iter()
            .map(|r| {
                json!({
                    "id": r.id,
                    "itemId": r.item_id,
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
    collection_id: Option<String>,
    mut field: axum::extract::multipart::Field<'_>,
) -> UploadResult {
    let fail = |filename: &str, error: String| UploadResult {
        id: None,
        item_id: None,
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
        if size.saturating_add(chunk.len() as u64) > MAX_UPLOAD_BYTES {
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            return fail(
                filename,
                "Dosya çok büyük: tek dosya sınırı 32 GB.".to_string(),
            );
        }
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
    match register_saved_file(app, device, &target, &final_name, size, collection_id).await {
        Ok(saved) => UploadResult {
            id: Some(saved.id),
            item_id: saved.item_id,
            filename: final_name,
            size,
            status: "completed",
            error: None,
        },
        Err(e) => UploadResult {
            id: None,
            item_id: None,
            filename: final_name,
            size,
            status: "error",
            // Dosya diskte duruyor: veri kaybı yok, yalnız kayıt düşmedi.
            error: Some(format!("Dosya kaydedildi ancak arşive yazılamadı: {e}")),
        },
    }
}

static UPLOAD_LOCK: Mutex<()> = Mutex::new(());

// ------------------------------------------------------- parçalı yükleme
//
// Kırılan yükleme baştan başlamaz: dosya `.jv-part` altında kalır, istemci
// `HEAD` ile nerede kaldığını öğrenir ve `PUT ?offset=` ile devam eder. Eski
// multipart yol (`/phone/upload`) aynen duruyor; iki yol da aynı arşiv kaydını
// ve aynı ad çakışması kuralını kullanır.

struct UploadSession {
    device_id: String,
    filename: String,
    target: PathBuf,
    part: PathBuf,
    size: u64,
    received: u64,
    collection_id: Option<String>,
    updated_at: u64,
}

static SESSIONS: OnceLock<tokio::sync::Mutex<HashMap<String, UploadSession>>> = OnceLock::new();

fn sessions() -> &'static tokio::sync::Mutex<HashMap<String, UploadSession>> {
    SESSIONS.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

/// Yarım kalan oturumlar: parça dosyası ve bellek kaydı birlikte silinir.
fn sweep_sessions(map: &mut HashMap<String, UploadSession>, now: u64) {
    let stale: Vec<String> = map
        .iter()
        .filter(|(_, s)| now.saturating_sub(s.updated_at) > UPLOAD_SESSION_TTL_MS)
        .map(|(id, _)| id.clone())
        .collect();
    for id in stale {
        if let Some(s) = map.remove(&id) {
            let _ = std::fs::remove_file(&s.part);
        }
    }
}

/// Parça isteğinin kuralı: sıra atlanamaz ve toplam boyut aşılamaz.
pub(crate) fn chunk_offset_ok(
    received: u64,
    offset: u64,
    size: u64,
    chunk_len: usize,
) -> Result<(), String> {
    if offset != received {
        return Err(format!("Beklenen konum {received}."));
    }
    if received.saturating_add(chunk_len as u64) > size {
        return Err("Parça toplam dosya boyutunu aşıyor.".to_string());
    }
    Ok(())
}

pub(crate) fn upload_is_complete(received: u64, size: u64) -> bool {
    received == size
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadInitBody {
    filename: String,
    size: u64,
    #[serde(default)]
    collection_id: Option<String>,
}

async fn upload_init(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Json(body): Json<UploadInitBody>,
) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    if body.size > MAX_UPLOAD_BYTES {
        return err(
            StatusCode::BAD_REQUEST,
            "Dosya çok büyük: tek dosya sınırı 32 GB.",
        );
    }
    let dir = match upload_dir(&app) {
        Ok(d) => d,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let available = fs4::available_space(&dir).unwrap_or(u64::MAX);
    if body.size > available {
        return err(
            StatusCode::INSUFFICIENT_STORAGE,
            "Diskte yeterli yer yok. Yer açıp yeniden deneyin.",
        );
    }
    let filename = safe_upload_name(&body.filename);
    let target = {
        let _guard = UPLOAD_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        match crate::settings::unique_path_with(&dir.join(&filename), upload_claimed) {
            Ok(t) => t,
            Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        }
    };
    let part = upload_part_path(&target);
    match tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part)
        .await
    {
        Ok(f) => drop(f),
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Yükleme dosyası oluşturulamadı: {e}"),
            )
        }
    }
    let upload_id = uuid::Uuid::new_v4().simple().to_string();
    let collection_id = body
        .collection_id
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());
    let mut map = sessions().lock().await;
    let now = now_ms();
    sweep_sessions(&mut map, now);
    map.insert(
        upload_id.clone(),
        UploadSession {
            device_id: device.id,
            filename,
            target,
            part,
            size: body.size,
            received: 0,
            collection_id,
            updated_at: now,
        },
    );
    Json(json!({ "uploadId": upload_id })).into_response()
}

async fn upload_chunk(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(upload_id): UrlPath<String>,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    if body.len() > MAX_CHUNK_BYTES {
        return err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Parça çok büyük: tek istek sınırı 8 MB.",
        );
    }
    let Some(offset) = params.get("offset").and_then(|v| v.parse::<u64>().ok()) else {
        return err(StatusCode::BAD_REQUEST, "offset parametresi gerekli.");
    };
    let mut map = sessions().lock().await;
    let now = now_ms();
    sweep_sessions(&mut map, now);
    let Some(session) = map.get_mut(&upload_id) else {
        return err(
            StatusCode::NOT_FOUND,
            "Yükleme oturumu bulunamadı. Baştan başlayın.",
        );
    };
    if session.device_id != device.id {
        return err(StatusCode::FORBIDDEN, "Bu yükleme başka bir cihaza ait.");
    }
    if let Err(e) = chunk_offset_ok(session.received, offset, session.size, body.len()) {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": e, "received": session.received })),
        )
            .into_response();
    }
    // Bellek kaydı ile disk gerçeği ayrışmışsa (dosya silinmiş/kısalmış) üzerine
    // yazmak bozuk dosya üretir: istemciye baştan başlaması söylenir.
    let on_disk = tokio::fs::metadata(&session.part)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    if on_disk != session.received {
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "Parça dosyası beklenen konumda değil. Baştan başlayın.",
                "received": on_disk,
            })),
        )
            .into_response();
    }
    let mut file = match tokio::fs::OpenOptions::new()
        .append(true)
        .open(&session.part)
        .await
    {
        Ok(f) => f,
        Err(e) => {
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Parça yazılamadı: {e}"),
            )
        }
    };
    if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut file, &body).await {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Parça yazılamadı: {e}"),
        );
    }
    if let Err(e) = tokio::io::AsyncWriteExt::flush(&mut file).await {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Parça yazılamadı: {e}"),
        );
    }
    session.received += body.len() as u64;
    session.updated_at = now;
    Json(json!({ "received": session.received })).into_response()
}

async fn upload_head(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(upload_id): UrlPath<String>,
) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let map = sessions().lock().await;
    let Some(session) = map.get(&upload_id) else {
        return err(
            StatusCode::NOT_FOUND,
            "Yükleme oturumu bulunamadı. Baştan başlayın.",
        );
    };
    if session.device_id != device.id {
        return err(StatusCode::FORBIDDEN, "Bu yükleme başka bir cihaza ait.");
    }
    let mut resp = Json(json!({
        "received": session.received,
        "size": session.size,
    }))
    .into_response();
    let h = resp.headers_mut();
    if let Ok(v) = header::HeaderValue::from_str(&session.received.to_string()) {
        h.insert("x-upload-received", v);
    }
    if let Ok(v) = header::HeaderValue::from_str(&session.size.to_string()) {
        h.insert("x-upload-size", v);
    }
    resp
}

async fn upload_complete(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(upload_id): UrlPath<String>,
) -> Response {
    let device = match authorize(&app, &headers) {
        Ok(d) => d,
        Err(e) => return e,
    };
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let session = {
        let mut map = sessions().lock().await;
        sweep_sessions(&mut map, now_ms());
        let Some(session) = map.get(&upload_id) else {
            return err(
                StatusCode::NOT_FOUND,
                "Yükleme oturumu bulunamadı. Baştan başlayın.",
            );
        };
        if session.device_id != device.id {
            return err(StatusCode::FORBIDDEN, "Bu yükleme başka bir cihaza ait.");
        }
        if !upload_is_complete(session.received, session.size) {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "Yükleme tamamlanmadı.",
                    "received": session.received,
                    "size": session.size,
                })),
            )
                .into_response();
        }
        match map.remove(&upload_id) {
            Some(s) => s,
            None => return err(StatusCode::NOT_FOUND, "Yükleme oturumu bulunamadı."),
        }
    };

    let on_disk = tokio::fs::metadata(&session.part)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    if !upload_is_complete(on_disk, session.size) {
        let _ = tokio::fs::remove_file(&session.part).await;
        return err(
            StatusCode::CONFLICT,
            "Parça dosyası eksik ya da bozuk. Baştan başlayın.",
        );
    }
    let dir = session
        .target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."));
    let target = match tokio::fs::rename(&session.part, &session.target).await {
        Ok(()) => session.target.clone(),
        Err(e) => {
            // Adı bu arada bir indirme almış olabilir: üzerine yazma yok.
            match crate::settings::unique_path_with(&dir.join(&session.filename), upload_claimed) {
                Ok(next) if next != session.target => {
                    match tokio::fs::rename(&session.part, &next).await {
                        Ok(()) => next,
                        Err(_) => {
                            let _ = tokio::fs::remove_file(&session.part).await;
                            return err(
                                StatusCode::INTERNAL_SERVER_ERROR,
                                &format!("Dosya kaydedilemedi: {e}"),
                            );
                        }
                    }
                }
                _ => {
                    let _ = tokio::fs::remove_file(&session.part).await;
                    return err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &format!("Dosya kaydedilemedi: {e}"),
                    );
                }
            }
        }
    };
    let final_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| session.filename.clone());
    match register_saved_file(
        &app,
        &device,
        &target,
        &final_name,
        session.size,
        session.collection_id,
    )
    .await
    {
        Ok(saved) => Json(json!({ "id": saved.id, "itemId": saved.item_id })).into_response(),
        Err(e) => err(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Dosya kaydedildi ancak arşive yazılamadı: {e}"),
        ),
    }
}

/// Uygulama açılırken `Telefon/` altında kalan `.jv-part` dosyaları önceki
/// süreçten kalmıştır (oturumlar yalnız bellekte). Yalnız oturum ömrünü (24 saat)
/// aşanlar silinir: ikinci bir süreç/yarış sırasında süren yükleme kesilmesin.
pub(crate) fn cleanup_orphan_parts(app: &AppHandle) {
    let Ok(dir) = phone_dir(app) else {
        return;
    };
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().ends_with(".jv-part") {
            continue;
        }
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|at| {
                now.duration_since(at)
                    .map(|age| age.as_millis() as u64 > UPLOAD_SESSION_TTL_MS)
                    .unwrap_or(false)
            })
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

// ------------------------------------------------------ arşiv kaydı (items)

struct SavedFile {
    id: String,
    item_id: Option<String>,
}

/// Dosya diskte hazır: `downloads` satırı her zaman düşer, `items` arşiv kaydı
/// içerik özetiyle tekilleştirilir. Arşiv yazılamazsa dosya ve transfer durur;
/// yükleme başarısız sayılmaz (veri kaybı yok), yalnız `itemId` boş döner.
async fn register_saved_file(
    app: &AppHandle,
    device: &StoredDevice,
    target: &Path,
    filename: &str,
    size: u64,
    collection_id: Option<String>,
) -> Result<SavedFile, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    db_insert(
        app,
        &DownloadRowInput {
            id: id.clone(),
            url: "telefon://yukleme".to_string(),
            filename: filename.to_string(),
            destination_path: target.to_string_lossy().to_string(),
            file_size: size,
            downloaded_size: size,
            status: "completed".to_string(),
            source: Some(format!("telefon:{}", device.name)),
        },
    )
    .await?;

    let path = target.to_string_lossy().to_string();
    let source = format!("telefon:{}", device.name);
    // Süre yalnız video/ses için ölçülür; ffmpeg yoksa None kalır (uydurulmaz).
    let duration_ms = if matches!(kind_for_path(&path), "video" | "audio") {
        crate::convert::probe_duration_ms(app, &path).await
    } else {
        None
    };
    let item_id = match db(app).await {
        Ok(pool) => {
            match archive_upload(
                &pool,
                filename,
                &path,
                collection_id.as_deref(),
                &source,
                duration_ms,
            )
            .await
            {
                Ok(item_id) => Some(item_id),
                Err(e) => {
                    log::warn!("telefon arşiv kaydı düşmedi: {e}");
                    None
                }
            }
        }
        Err(e) => {
            log::warn!("telefon arşiv kaydı düşmedi: {e}");
            None
        }
    };

    if let Some(item_id) = item_id.clone() {
        if matches!(kind_for_path(&path), "video" | "image") {
            let app = app.clone();
            let source_path = path.clone();
            tauri::async_runtime::spawn(async move {
                let _ = ensure_thumb(&app, &item_id, Path::new(&source_path)).await;
            });
        }
    }

    Ok(SavedFile { id, item_id })
}

/// İçerik özetiyle arşiv kaydı: aynı dosya ikinci kez yüklenirse yeni kayıt
/// açılmaz, mevcut kayıt döner (masaüstünün URL tekilleştirmesiyle aynı fikir).
async fn archive_upload(
    pool: &sqlx::SqlitePool,
    filename: &str,
    path: &str,
    collection_id: Option<&str>,
    source: &str,
    duration_ms: Option<u64>,
) -> Result<String, String> {
    let hash_path = path.to_string();
    let hash = tokio::task::spawn_blocking(move || crate::dupes::hash_file(&hash_path))
        .await
        .map_err(|e| e.to_string())??;
    let title = Path::new(filename)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| filename.to_string());
    let collection = match collection_id {
        Some(id) if collection_exists(pool, id).await? => Some(id),
        _ => None,
    };
    archive_item(pool, &hash, &title, path, collection, source, duration_ms).await
}

async fn collection_exists(pool: &sqlx::SqlitePool, id: &str) -> Result<bool, String> {
    sqlx::query("SELECT 1 FROM collections WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map(|r| r.is_some())
        .map_err(|e| format!("Koleksiyon okunamadı: {e}"))
}

/// `archive_item` uygulamadan bağımsızdır: birim testi göç/DB beklemeden
/// tekilleştirmeyi doğrudan ölçer. Aynı içerik eşzamanlı yüklenirse
/// `BEGIN IMMEDIATE` yazma kilidi çağrıları sıraya sokar; `phone_uploads`
/// birincil anahtarı ikinci çağrıya mevcut kaydı verir.
pub(crate) async fn archive_item(
    pool: &sqlx::SqlitePool,
    hash: &str,
    title: &str,
    path: &str,
    collection_id: Option<&str>,
    source: &str,
    duration_ms: Option<u64>,
) -> Result<String, String> {
    let url = format!("telefon://dosya/{hash}");
    let mut conn = pool
        .acquire()
        .await
        .map_err(|e| format!("Arşiv bağlantısı alınamadı: {e}"))?;
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *conn)
        .await
        .map_err(|e| format!("Arşiv işlemi başlatılamadı: {e}"))?;
    let result = archive_item_locked(
        &mut conn,
        &url,
        hash,
        title,
        path,
        collection_id,
        source,
        duration_ms,
    )
    .await;
    match result {
        Ok(id) => match sqlx::query("COMMIT").execute(&mut *conn).await {
            Ok(_) => Ok(id),
            Err(e) => {
                let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
                Err(format!("Arşiv işlemi tamamlanamadı: {e}"))
            }
        },
        Err(e) => {
            let _ = sqlx::query("ROLLBACK").execute(&mut *conn).await;
            Err(e)
        }
    }
}

async fn archive_item_locked(
    conn: &mut sqlx::SqliteConnection,
    url: &str,
    hash: &str,
    title: &str,
    path: &str,
    collection_id: Option<&str>,
    source: &str,
    duration_ms: Option<u64>,
) -> Result<String, String> {
    /* Çöpe taşınmış (yumuşak silinmiş) satır tekilleştirmeye GİRMEZ: girerse
       yeni dosya diske yazılır ama kaydı açılmaz (yetim dosya) ve satır bayat
       local_path taşır (I-2). */
    if let Some(id) = sqlx::query_scalar::<_, String>(
        "SELECT i.id FROM phone_uploads p JOIN items i ON i.id = p.item_id \
         WHERE p.content_hash = ? AND i.deleted_at IS NULL LIMIT 1",
    )
    .bind(hash)
    .fetch_optional(&mut *conn)
    .await
    .map_err(|e| format!("Arşiv kaydı okunamadı: {e}"))?
    {
        return Ok(id);
    }
    /* Göç 15 backfill'i kaçırmış eski arşiv: URL'den yakala ve indeksi onar. */
    if let Some(id) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM items WHERE url = ? AND deleted_at IS NULL LIMIT 1",
    )
    .bind(url)
    .fetch_optional(&mut *conn)
    .await
    .map_err(|e| format!("Arşiv kaydı okunamadı: {e}"))?
    {
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO phone_uploads (content_hash, item_id) VALUES (?, ?)",
        )
        .bind(hash)
        .bind(&id)
        .execute(&mut *conn)
        .await;
        return Ok(id);
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let search = normalize_search_text(&[title, path]);
    sqlx::query(
        "INSERT INTO items (id, url, title, platform, search_text, collection_id, \
         local_path, download_status, source, duration_ms) \
         VALUES (?, ?, ?, 'other', ?, ?, ?, 'done', ?, ?)",
    )
    .bind(&id)
    .bind(url)
    .bind(title)
    .bind(&search)
    .bind(collection_id)
    .bind(path)
    .bind(source)
    .bind(duration_ms.map(|ms| ms as i64))
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Arşiv kaydı oluşturulamadı: {e}"))?;
    sqlx::query(
        "INSERT INTO phone_uploads (content_hash, item_id) VALUES (?, ?) \
         ON CONFLICT(content_hash) DO UPDATE SET item_id = excluded.item_id",
    )
    .bind(hash)
    .bind(&id)
    .execute(&mut *conn)
    .await
    .map_err(|e| format!("Arşiv tekilleştirme kaydı yazılamadı: {e}"))?;
    Ok(id)
}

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

/// Yükleme hedefi: `Telefon/` klasörünün çözümlenmiş hâli (kapı canonicalize
/// üzerinden çalışır; iki yükleme yolu da aynı kapıyı kullanır).
fn upload_dir(app: &AppHandle) -> Result<PathBuf, String> {
    phone_dir(app)?
        .canonicalize()
        .map_err(|e| format!("Telefon klasörü hazırlanamadı: {e}"))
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

async fn file(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = authorize_with(&app, &headers, query_token(&params)) {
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
    serve_file(&path, &row.filename, &headers, false).await
}

/// Dosyayı belleğe almadan akıtır. `inline` medya oynatıcı içindir; indirme
/// uçları `attachment` ile aynı davranışı korur. Range her iki modda 206 döner.
async fn serve_file(path: &Path, filename: &str, headers: &HeaderMap, inline: bool) -> Response {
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
            format!(
                "{}; filename=\"{}\"; filename*=UTF-8''{}",
                if inline { "inline" } else { "attachment" },
                ascii_filename(filename),
                rfc5987(filename)
            ),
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

/// Eski tarayıcılar `filename*` bilmez; düz `filename="..."` için güvenli ASCII ad.
fn ascii_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_' | ' ') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        "dosya".to_string()
    } else {
        trimmed.to_string()
    }
}

// ------------------------------------------------------------- klasör
//
// İndirme klasörünün canlı, SALT OKUNUR listesi. Kök `get_download_dir`'dir;
// DB'ye yazılmaz. Yol güvenliği tek kapıdan geçer: mutlak/sürücü/UNC ve `..`
// reddedilir, symlink izlenmez, canonicalize sonrası kökün altında kalınır.

/// Gizli ve yardımcı/yarım dosyalar çizilmez.
const SKIPPED_SUFFIXES: &[&str] = &[
    ".tools", ".part", ".jv-part", ".tmp", ".download", ".meta", ".jvmeta", ".ytdl",
];

fn folder_entry_skipped(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    SKIPPED_SUFFIXES
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

/// Göreli yolu bileşenlere ayırır; kaçış denemesi burada kapanır.
fn folder_parts(rel: &str) -> Result<Vec<String>, String> {
    let normalized = rel.trim().replace('\\', "/");
    if normalized.starts_with('/') {
        return Err("Geçersiz klasör yolu.".to_string());
    }
    let mut parts = Vec::new();
    for part in normalized.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return Err("Geçersiz klasör yolu.".to_string());
        }
        parts.push(part.to_string());
    }
    Ok(parts)
}

/// Kökün altındaki hedefi çözer. Her bileşen `symlink_metadata` ile yürünür:
/// symlink izlenmez (kök dışına kaçış burada kapanır).
fn safe_folder_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let parts = folder_parts(rel)?;
    let root = root
        .canonicalize()
        .map_err(|e| format!("İndirme klasörü okunamadı: {e}"))?;
    let mut current = root.clone();
    for part in &parts {
        current.push(part);
        let meta = std::fs::symlink_metadata(&current)
            .map_err(|_| "Yol bulunamadı.".to_string())?;
        if meta.file_type().is_symlink() {
            return Err("Geçersiz klasör yolu.".to_string());
        }
    }
    let target = current
        .canonicalize()
        .map_err(|_| "Yol bulunamadı.".to_string())?;
    if !target.starts_with(&root) {
        return Err("Geçersiz klasör yolu.".to_string());
    }
    Ok(target)
}

struct FolderEntry {
    name: String,
    relative: String,
    is_dir: bool,
    kind: &'static str,
    size: Option<u64>,
    modified: Option<u64>,
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

/// Windows'un "gizli" dosya özniteliği de gizli sayılır (nokta öneki gibi).
#[cfg(windows)]
fn is_fs_hidden(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & 0x2 != 0
}

#[cfg(not(windows))]
fn is_fs_hidden(_meta: &std::fs::Metadata) -> bool {
    false
}

fn scan_folder(
    dir: &Path,
    current_rel: &str,
    q: Option<&str>,
) -> Result<Vec<FolderEntry>, String> {
    let needle = q.map(|q| normalize_search_text(&[q])).unwrap_or_default();
    let mut entries = Vec::new();
    let read = std::fs::read_dir(dir).map_err(|e| format!("Klasör okunamadı: {e}"))?;
    for item in read.flatten() {
        let name = item.file_name().to_string_lossy().to_string();
        if folder_entry_skipped(&name) {
            continue;
        }
        let Ok(file_type) = item.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let is_dir = file_type.is_dir();
        if !is_dir && !file_type.is_file() {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if is_fs_hidden(&meta) {
            continue;
        }
        if !needle.is_empty() && !normalize_search_text(&[&name]).contains(&needle) {
            continue;
        }
        let relative = if current_rel.is_empty() {
            name.clone()
        } else {
            format!("{current_rel}/{name}")
        };
        entries.push(FolderEntry {
            name,
            kind: if is_dir {
                "folder"
            } else {
                kind_for_path(&relative)
            },
            relative,
            is_dir,
            size: if is_dir { None } else { Some(meta.len()) },
            modified: modified_ms(&meta),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

fn folder_bounds(offset: Option<i64>, limit: Option<i64>) -> (usize, usize) {
    let offset = offset.unwrap_or(0).max(0) as usize;
    let limit = limit.unwrap_or(200).clamp(1, 500) as usize;
    (offset, limit)
}

/// Sorgu değerleri için yalnız güvenli ASCII + `/` bırakır.
fn url_encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct FolderQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    offset: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

fn folder_root(app: &AppHandle) -> Result<PathBuf, String> {
    crate::settings::get_download_dir(app.clone()).map(PathBuf::from)
}

fn folder_path_error(e: &str) -> Response {
    let status = if e == "Geçersiz klasör yolu." {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::NOT_FOUND
    };
    err(status, e)
}

async fn folder(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Query(query): Query<FolderQuery>,
) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let root = match folder_root(&app) {
        Ok(root) => root,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let rel = query.path.unwrap_or_default();
    let dir = match safe_folder_path(&root, &rel) {
        Ok(path) => path,
        Err(e) => return folder_path_error(&e),
    };
    if !crate::paths::is_allowed(&app, &dir) {
        return err(StatusCode::BAD_REQUEST, "Geçersiz klasör yolu.");
    }
    if !dir.is_dir() {
        return err(StatusCode::NOT_FOUND, "Klasör bulunamadı.");
    }
    let parts = match folder_parts(&rel) {
        Ok(parts) => parts,
        Err(e) => return folder_path_error(&e),
    };
    let current_rel = parts.join("/");
    let parent = if parts.is_empty() {
        None
    } else {
        Some(parts[..parts.len() - 1].join("/"))
    };
    let entries = match scan_folder(&dir, &current_rel, query.q.as_deref()) {
        Ok(entries) => entries,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    let (offset, limit) = folder_bounds(query.offset, query.limit);
    let page: Vec<Value> = entries
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|entry| {
            let encoded = url_encode(&entry.relative);
            let mut value = json!({
                "name": entry.name,
                "path": entry.relative,
                "isDir": entry.is_dir,
                "kind": entry.kind,
                "size": entry.size,
                "modified": entry.modified,
            });
            if !entry.is_dir {
                value["streamUrl"] = json!(format!("/phone/folder/file?path={encoded}"));
                value["downloadUrl"] =
                    json!(format!("/phone/folder/file?path={encoded}&download=1"));
            }
            value
        })
        .collect();
    Json(json!({ "path": current_rel, "parent": parent, "entries": page })).into_response()
}

#[derive(Deserialize, Default)]
struct FolderFileQuery {
    #[serde(default)]
    path: String,
    #[serde(default)]
    download: Option<String>,
    #[serde(default)]
    token: Option<String>,
}

async fn folder_file(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Query(query): Query<FolderFileQuery>,
) -> Response {
    let token = query
        .token
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty());
    if let Err(e) = authorize_with(&app, &headers, token) {
        return e;
    }
    let root = match folder_root(&app) {
        Ok(root) => root,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let path = match safe_folder_path(&root, &query.path) {
        Ok(path) => path,
        Err(e) => return folder_path_error(&e),
    };
    if !crate::paths::is_allowed(&app, &path) {
        return err(StatusCode::BAD_REQUEST, "Geçersiz klasör yolu.");
    }
    if !path.is_file() {
        return err(StatusCode::NOT_FOUND, "Dosya bulunamadı.");
    }
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "dosya".to_string());
    let download = query.download.as_deref().map(str::trim) == Some("1");
    serve_file(&path, &filename, &headers, !download).await
}

// ------------------------------------------------------------- kütüphane

struct CategoryRow {
    id: String,
    name: String,
    parent_id: Option<String>,
}

struct LibraryRow {
    id: String,
    title: Option<String>,
    local_path: String,
    created_at: String,
    favorite: bool,
    duration_ms: Option<i64>,
}

#[derive(Serialize, Debug, Clone)]
struct TagView {
    id: String,
    name: String,
}

async fn taxonomy(State(app): State<AppHandle>, headers: HeaderMap) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    match db_taxonomy(&pool).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }
}

/// Bir kategorinin sayısı kendi kayıtları + tüm alt ağacıdır; her kategori
/// kendi doğrudan sayısını atalarına ekler. Döngü koruması bozuk veri içindir.
pub(crate) fn category_subtree_counts(
    cats: &[(String, Option<String>)],
    direct: &HashMap<String, i64>,
) -> HashMap<String, i64> {
    let parent_of: HashMap<&str, Option<&str>> = cats
        .iter()
        .map(|(id, parent)| (id.as_str(), parent.as_deref()))
        .collect();
    let mut totals: HashMap<String, i64> = HashMap::new();
    for (id, _) in cats {
        let n = direct.get(id).copied().unwrap_or(0);
        let mut cur = Some(id.as_str());
        let mut depth = 0;
        while let Some(node) = cur {
            *totals.entry(node.to_string()).or_default() += n;
            cur = parent_of.get(node).and_then(|p| *p);
            depth += 1;
            if depth > 16 {
                break;
            }
        }
    }
    totals
}

async fn db_taxonomy(pool: &sqlx::SqlitePool) -> Result<Value, String> {
    let rows = sqlx::query(
        "SELECT id, name, parent_id FROM categories ORDER BY name COLLATE NOCASE",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Kategoriler okunamadı: {e}"))?;
    let mut cats: Vec<CategoryRow> = Vec::with_capacity(rows.len());
    for r in rows {
        cats.push(CategoryRow {
            id: r.try_get("id").map_err(|e| e.to_string())?,
            name: r.try_get("name").map_err(|e| e.to_string())?,
            parent_id: r.try_get("parent_id").map_err(|e| e.to_string())?,
        });
    }
    let counts = sqlx::query(
        "SELECT ic.category_id AS id, COUNT(*) AS n FROM item_categories ic \
         JOIN items i ON i.id = ic.item_id \
         WHERE i.local_path IS NOT NULL AND i.local_path <> '' AND i.deleted_at IS NULL \
         GROUP BY ic.category_id",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Kategori sayıları okunamadı: {e}"))?;
    let direct: HashMap<String, i64> = counts
        .into_iter()
        .filter_map(|r| {
            let id: String = r.try_get("id").ok()?;
            let n: i64 = r.try_get("n").ok()?;
            Some((id, n))
        })
        .collect();

    // Üst kategori seçildiğinde alt ağacın tamamı kapsanır; sayı da öyle.
    let pair_list: Vec<(String, Option<String>)> = cats
        .iter()
        .map(|c| (c.id.clone(), c.parent_id.clone()))
        .collect();
    let totals = category_subtree_counts(&pair_list, &direct);
    let categories: Vec<Value> = cats
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "name": c.name,
                "parentId": c.parent_id,
                "count": totals.get(&c.id).copied().unwrap_or(0),
            })
        })
        .collect();

    let rows = sqlx::query(
        "SELECT c.id, c.name, (SELECT COUNT(*) FROM items i \
         WHERE i.collection_id = c.id AND i.local_path IS NOT NULL \
         AND i.local_path <> '' AND i.deleted_at IS NULL) AS n \
         FROM collections c ORDER BY c.name COLLATE NOCASE",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Koleksiyonlar okunamadı: {e}"))?;
    let collections: Vec<Value> = rows
        .into_iter()
        .filter_map(|r| {
            Some(json!({
                "id": r.try_get::<String, _>("id").ok()?,
                "name": r.try_get::<String, _>("name").ok()?,
                "count": r.try_get::<i64, _>("n").ok()?,
            }))
        })
        .collect();

    Ok(json!({ "categories": categories, "collections": collections }))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LibraryQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    category_id: Option<String>,
    #[serde(default)]
    collection_id: Option<String>,
    #[serde(default)]
    offset: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

async fn library(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Query(query): Query<LibraryQuery>,
) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    // Süre önbelleği boş kayıtları arka planda doldurur; istek beklemez.
    schedule_duration_backfill(app.clone());
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let (offset, limit) = page_bounds(query.offset, query.limit);
    let rows = match db_library(&pool, &query, offset, limit).await {
        Ok(r) => r,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let size = tokio::fs::metadata(&row.local_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        out.push(json!({
            "id": row.id,
            "title": row.title.clone().unwrap_or_else(|| "Adsız".to_string()),
            "kind": kind_for_path(&row.local_path),
            "size": size,
            "duration": row.duration_ms.map(|ms| ms as f64 / 1000.0),
            "favorite": row.favorite,
            "thumbUrl": format!("/phone/thumb/{}", row.id),
            "streamUrl": format!("/phone/media/{}", row.id),
            "createdAt": row.created_at,
        }));
    }
    Json(out).into_response()
}

async fn db_library(
    pool: &sqlx::SqlitePool,
    filter: &LibraryQuery,
    offset: i64,
    limit: i64,
) -> Result<Vec<LibraryRow>, String> {
    // Silinmiş kayıt (çöp) telefona da sızmaz: masaüstü ile aynı görünürlük (I-2).
    let mut sql = String::from(
        "SELECT i.id, i.title, i.local_path, i.created_at, i.favorite, i.duration_ms FROM items i \
         WHERE i.local_path IS NOT NULL AND i.local_path <> '' AND i.deleted_at IS NULL",
    );
    let mut binds: Vec<String> = Vec::new();
    if let Some(q) = filter.q.as_deref() {
        let normalized = normalize_search_text(&[q]);
        if !normalized.is_empty() {
            let pattern = format!("%{}%", escape_like(&normalized));
            sql.push_str(
                " AND (i.search_text LIKE ? ESCAPE '\\' OR LOWER(i.title) LIKE ? ESCAPE '\\' \
                 OR LOWER(i.source) LIKE ? ESCAPE '\\' OR LOWER(i.platform) LIKE ? ESCAPE '\\')",
            );
            for _ in 0..4 {
                binds.push(pattern.clone());
            }
        }
    }
    if let Some(kind) = filter.kind.as_deref() {
        if let Some(clause) = kind_sql(kind.trim()) {
            sql.push_str(" AND ");
            sql.push_str(&clause);
        }
    }
    if let Some(category_id) = filter
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
    {
        let ids = db_descendant_categories(pool, category_id).await?;
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = vec!["?"; ids.len()].join(", ");
        sql.push_str(&format!(
            " AND EXISTS (SELECT 1 FROM item_categories ic \
             WHERE ic.item_id = i.id AND ic.category_id IN ({placeholders}))"
        ));
        binds.extend(ids);
    }
    if let Some(collection_id) = filter
        .collection_id
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
    {
        sql.push_str(" AND i.collection_id = ?");
        binds.push(collection_id.to_string());
    }
    sql.push_str(" ORDER BY i.created_at DESC LIMIT ? OFFSET ?");
    let mut query = sqlx::query(&sql);
    for b in &binds {
        query = query.bind(b);
    }
    let rows = query
        .bind(limit)
        .bind(offset)
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Kütüphane okunamadı: {e}"))?;
    rows.into_iter()
        .map(|r| {
            Ok(LibraryRow {
                id: r.try_get("id").map_err(|e| e.to_string())?,
                title: r.try_get("title").map_err(|e| e.to_string())?,
                local_path: r.try_get("local_path").map_err(|e| e.to_string())?,
                created_at: r.try_get("created_at").map_err(|e| e.to_string())?,
                favorite: r.try_get::<i64, _>("favorite").unwrap_or(0) == 1,
                duration_ms: r.try_get("duration_ms").map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

async fn db_descendant_categories(
    pool: &sqlx::SqlitePool,
    category_id: &str,
) -> Result<Vec<String>, String> {
    let rows = sqlx::query(
        "WITH RECURSIVE sub(id) AS (\
           SELECT id FROM categories WHERE id = ? \
           UNION ALL \
           SELECT c.id FROM categories c JOIN sub s ON c.parent_id = s.id\
         ) SELECT id FROM sub",
    )
    .bind(category_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Kategori alt ağacı okunamadı: {e}"))?;
    Ok(rows
        .into_iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect())
}

async fn library_detail(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    match db_library_detail(&pool, &id).await {
        Ok(Some(v)) => Json(v).into_response(),
        Ok(None) => err(StatusCode::NOT_FOUND, "Kayıt bulunamadı."),
        Err(e) => err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }
}

// --------------------------------------------------------------- Gelen

struct InboxRow {
    id: String,
    item_id: String,
    title: Option<String>,
    local_path: String,
    duration_ms: Option<i64>,
    created_at: String,
}

/// PC'den gönderilenler: kutu satırı + kayıt join'i. Silinmiş kayıt ve
/// yerel dosyası olmayan kayıt sızmaz; dosya diskte yoksa satır yine döner.
async fn db_inbox(pool: &sqlx::SqlitePool) -> Result<Vec<InboxRow>, String> {
    let rows = sqlx::query(
        "SELECT o.id, o.item_id, i.title, i.local_path, i.duration_ms, o.created_at \
         FROM phone_outbox o JOIN items i ON i.id = o.item_id \
         WHERE i.deleted_at IS NULL AND i.local_path IS NOT NULL AND i.local_path <> '' \
         ORDER BY o.created_at DESC, o.rowid DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Gelen okunamadı: {e}"))?;
    rows.into_iter()
        .map(|r| {
            Ok(InboxRow {
                id: r.try_get("id").map_err(|e| e.to_string())?,
                item_id: r.try_get("item_id").map_err(|e| e.to_string())?,
                title: r.try_get("title").map_err(|e| e.to_string())?,
                local_path: r.try_get("local_path").map_err(|e| e.to_string())?,
                duration_ms: r.try_get("duration_ms").map_err(|e| e.to_string())?,
                created_at: r.try_get("created_at").map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

async fn db_dismiss_inbox(pool: &sqlx::SqlitePool, id: &str) -> Result<(), String> {
    let result = sqlx::query("DELETE FROM phone_outbox WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| format!("Gelen kaydı kaldırılamadı: {e}"))?;
    if result.rows_affected() == 0 {
        return Err("Gelen kaydı bulunamadı.".to_string());
    }
    Ok(())
}

fn inbox_title(row: &InboxRow) -> String {
    if let Some(title) = row.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        return title.to_string();
    }
    Path::new(&row.local_path)
        .file_stem()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| "Adsız".to_string())
}

async fn inbox(State(app): State<AppHandle>, headers: HeaderMap) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let rows = match db_inbox(&pool).await {
        Ok(rows) => rows,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let size = tokio::fs::metadata(&row.local_path)
            .await
            .ok()
            .map(|m| m.len());
        out.push(json!({
            "id": row.id,
            "itemId": row.item_id,
            "title": inbox_title(&row),
            "kind": kind_for_path(&row.local_path),
            "size": size,
            "duration": row.duration_ms.map(|ms| ms as f64 / 1000.0),
            "downloadUrl": format!("/phone/media/{}?download=1", row.item_id),
            "createdAt": row.created_at,
        }));
    }
    Json(out).into_response()
}

async fn inbox_dismiss(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    if let Err(e) = authorize(&app, &headers) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    match db_dismiss_inbox(&pool, &id).await {
        Ok(()) => Json(json!({ "dismissed": true })).into_response(),
        Err(e) if e == "Gelen kaydı bulunamadı." => err(StatusCode::NOT_FOUND, &e),
        Err(e) => err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }
}

// --------------------------------------------------- telefondan düzenleme
//
// Favori/etiket/sil uçları aynı cihaz token'ı, Host ve Origin kapılarından
// geçer. Silme P0-1 semantiğidir: yalnız `deleted_at` yazılır; kalıcı silme
// yoktur, dosya diskte kalır.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FavoriteBody {
    #[serde(default)]
    favorite: Option<bool>,
}

#[derive(Deserialize)]
struct TagBody {
    name: String,
}

async fn phone_edit_pool(app: &AppHandle, headers: &HeaderMap) -> Result<sqlx::SqlitePool, Response> {
    authorize(app, headers)?;
    require_enabled(app)?;
    db(app)
        .await
        .map_err(|e| err(StatusCode::SERVICE_UNAVAILABLE, &e))
}

fn edit_error(e: String) -> Response {
    if e == "Kayıt bulunamadı." {
        err(StatusCode::NOT_FOUND, &e)
    } else if e.starts_with("Etiket") {
        err(StatusCode::BAD_REQUEST, &e)
    } else {
        err(StatusCode::SERVICE_UNAVAILABLE, &e)
    }
}

async fn favorite(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Json(body): Json<FavoriteBody>,
) -> Response {
    let pool = match phone_edit_pool(&app, &headers).await {
        Ok(p) => p,
        Err(e) => return e,
    };
    match db_set_favorite(&pool, &id, body.favorite).await {
        Ok(favorite) => Json(json!({ "favorite": favorite })).into_response(),
        Err(e) => edit_error(e),
    }
}

async fn add_tag(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Json(body): Json<TagBody>,
) -> Response {
    let pool = match phone_edit_pool(&app, &headers).await {
        Ok(p) => p,
        Err(e) => return e,
    };
    match db_add_tag(&pool, &id, &body.name).await {
        Ok(tags) => Json(json!({ "tags": tags })).into_response(),
        Err(e) => edit_error(e),
    }
}

async fn remove_tag(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath((id, tag_id)): UrlPath<(String, String)>,
) -> Response {
    let pool = match phone_edit_pool(&app, &headers).await {
        Ok(p) => p,
        Err(e) => return e,
    };
    match db_remove_tag(&pool, &id, &tag_id).await {
        Ok(tags) => Json(json!({ "tags": tags })).into_response(),
        Err(e) => edit_error(e),
    }
}

async fn delete_item(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    let pool = match phone_edit_pool(&app, &headers).await {
        Ok(p) => p,
        Err(e) => return e,
    };
    match db_soft_delete(&pool, &id).await {
        Ok(()) => Json(json!({ "deleted": true })).into_response(),
        Err(e) => edit_error(e),
    }
}

async fn db_item_tags(
    pool: &sqlx::SqlitePool,
    item_id: &str,
) -> Result<Vec<TagView>, String> {
    let rows = sqlx::query(
        "SELECT t.id, t.name FROM tags t JOIN item_tags it ON it.tag_id = t.id \
         WHERE it.item_id = ? ORDER BY t.name COLLATE NOCASE",
    )
    .bind(item_id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Etiketler okunamadı: {e}"))?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            Some(TagView {
                id: r.try_get("id").ok()?,
                name: r.try_get("name").ok()?,
            })
        })
        .collect())
}

async fn db_set_favorite(
    pool: &sqlx::SqlitePool,
    item_id: &str,
    favorite: Option<bool>,
) -> Result<bool, String> {
    let result = match favorite {
        Some(value) => {
            sqlx::query(
                "UPDATE items SET favorite = ?, \
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
                 WHERE id = ? AND deleted_at IS NULL",
            )
            .bind(if value { 1 } else { 0 })
            .bind(item_id)
            .execute(pool)
            .await
        }
        None => {
            sqlx::query(
                "UPDATE items SET favorite = 1 - favorite, \
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
                 WHERE id = ? AND deleted_at IS NULL",
            )
            .bind(item_id)
            .execute(pool)
            .await
        }
    }
    .map_err(|e| format!("Favori değiştirilemedi: {e}"))?;
    if result.rows_affected() == 0 {
        return Err("Kayıt bulunamadı.".to_string());
    }
    let value: i64 = sqlx::query_scalar("SELECT favorite FROM items WHERE id = ?")
        .bind(item_id)
        .fetch_one(pool)
        .await
        .map_err(|e| format!("Favori okunamadı: {e}"))?;
    Ok(value == 1)
}

fn clean_tag_name(raw: &str) -> Result<String, String> {
    let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Etiket adı boş olamaz.".to_string());
    }
    if name.chars().count() > 40 {
        return Err("Etiket en fazla 40 karakter olabilir.".to_string());
    }
    Ok(name)
}

async fn db_add_tag(
    pool: &sqlx::SqlitePool,
    item_id: &str,
    raw: &str,
) -> Result<Vec<TagView>, String> {
    let name = clean_tag_name(raw)?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM items WHERE id = ? AND deleted_at IS NULL")
            .bind(item_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Kayıt okunamadı: {e}"))?;
    if exists.is_none() {
        return Err("Kayıt bulunamadı.".to_string());
    }
    let existing: Option<String> =
        sqlx::query_scalar("SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1")
            .bind(&name)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Etiket okunamadı: {e}"))?;
    let tag_id = match existing {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::new_v4().simple().to_string();
            sqlx::query("INSERT OR IGNORE INTO tags (id, name) VALUES (?, ?)")
                .bind(&id)
                .bind(&name)
                .execute(pool)
                .await
                .map_err(|e| format!("Etiket oluşturulamadı: {e}"))?;
            sqlx::query_scalar("SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1")
                .bind(&name)
                .fetch_one(pool)
                .await
                .map_err(|e| format!("Etiket okunamadı: {e}"))?
        }
    };
    sqlx::query("INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?, ?)")
        .bind(item_id)
        .bind(&tag_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Etiket bağlanamadı: {e}"))?;
    db_item_tags(pool, item_id).await
}

async fn db_remove_tag(
    pool: &sqlx::SqlitePool,
    item_id: &str,
    tag_id: &str,
) -> Result<Vec<TagView>, String> {
    let exists: Option<String> =
        sqlx::query_scalar("SELECT id FROM items WHERE id = ? AND deleted_at IS NULL")
            .bind(item_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Kayıt okunamadı: {e}"))?;
    if exists.is_none() {
        return Err("Kayıt bulunamadı.".to_string());
    }
    sqlx::query("DELETE FROM item_tags WHERE item_id = ? AND tag_id = ?")
        .bind(item_id)
        .bind(tag_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Etiket kaldırılamadı: {e}"))?;
    db_item_tags(pool, item_id).await
}

async fn db_soft_delete(pool: &sqlx::SqlitePool, item_id: &str) -> Result<(), String> {
    let result = sqlx::query(
        "UPDATE items SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') \
         WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(item_id)
    .execute(pool)
    .await
    .map_err(|e| format!("Kayıt çöpe taşınamadı: {e}"))?;
    if result.rows_affected() == 0 {
        let exists: Option<String> = sqlx::query_scalar("SELECT id FROM items WHERE id = ?")
            .bind(item_id)
            .fetch_optional(pool)
            .await
            .map_err(|e| format!("Kayıt okunamadı: {e}"))?;
        if exists.is_none() {
            return Err("Kayıt bulunamadı.".to_string());
        }
    }
    Ok(())
}

async fn db_library_detail(
    pool: &sqlx::SqlitePool,
    id: &str,
) -> Result<Option<Value>, String> {
    let Some(row) = sqlx::query(
        "SELECT i.id, i.url, i.title, i.note, i.platform, i.thumbnail, i.collection_id, \
         i.local_path, i.source, i.favorite, i.duration_ms, i.created_at, i.updated_at, \
         c.name AS collection_name \
         FROM items i LEFT JOIN collections c ON c.id = i.collection_id \
         WHERE i.id = ? AND i.deleted_at IS NULL",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("Kayıt okunamadı: {e}"))?
    else {
        return Ok(None);
    };
    let local_path: Option<String> = row.try_get("local_path").map_err(|e| e.to_string())?;
    let (size, extension, file_name, kind) = match local_path.as_deref() {
        Some(p) => {
            let path = Path::new(p);
            (
                tokio::fs::metadata(path).await.ok().map(|m| m.len()),
                path.extension().map(|e| e.to_string_lossy().to_string()),
                path.file_name().map(|n| n.to_string_lossy().to_string()),
                kind_for_path(p),
            )
        }
        None => (None, None, None, "other"),
    };
    let cats = sqlx::query(
        "SELECT c.id, c.name FROM item_categories ic JOIN categories c ON c.id = ic.category_id \
         WHERE ic.item_id = ? ORDER BY c.name COLLATE NOCASE",
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("Kayıt kategorileri okunamadı: {e}"))?;
    let categories: Vec<Value> = cats
        .into_iter()
        .filter_map(|r| {
            Some(json!({
                "id": r.try_get::<String, _>("id").ok()?,
                "name": r.try_get::<String, _>("name").ok()?,
            }))
        })
        .collect();
    let tags = db_item_tags(pool, id).await?;
    Ok(Some(json!({
        "id": row.try_get::<String,_>("id").map_err(|e| e.to_string())?,
        "url": row.try_get::<String,_>("url").map_err(|e| e.to_string())?,
        "title": row.try_get::<Option<String>,_>("title").map_err(|e| e.to_string())?,
        "note": row.try_get::<Option<String>,_>("note").map_err(|e| e.to_string())?,
        "platform": row.try_get::<String,_>("platform").map_err(|e| e.to_string())?,
        "thumbnail": row.try_get::<Option<String>,_>("thumbnail").map_err(|e| e.to_string())?,
        "collectionId": row.try_get::<Option<String>,_>("collection_id").map_err(|e| e.to_string())?,
        "collectionName": row.try_get::<Option<String>,_>("collection_name").map_err(|e| e.to_string())?,
        "source": row.try_get::<Option<String>,_>("source").map_err(|e| e.to_string())?,
        "favorite": row.try_get::<i64,_>("favorite").map_err(|e| e.to_string())? == 1,
        "duration": row.try_get::<Option<i64>,_>("duration_ms").map_err(|e| e.to_string())?
            .map(|ms| ms as f64 / 1000.0),
        "kind": kind,
        "size": size,
        "extension": extension,
        "fileName": file_name,
        "localPath": local_path,
        "categories": categories,
        "tags": tags,
        "thumbUrl": local_path.as_ref().map(|_| format!("/phone/thumb/{id}")),
        "streamUrl": local_path.as_ref().map(|_| format!("/phone/media/{id}")),
        "downloadUrl": local_path.as_ref().map(|_| format!("/phone/media/{id}?download=1")),
        "createdAt": row.try_get::<String,_>("created_at").map_err(|e| e.to_string())?,
        "updatedAt": row.try_get::<String,_>("updated_at").map_err(|e| e.to_string())?,
    })))
}

/// Küçük görsel önbelleği: `<app data>/phone_thumbs/<sha256(item id)>.jpg`.
/// Ad kimlikten türetilir; kimlikte `..` olsa bile yol kaçışı olmaz.
fn thumb_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("phone_thumbs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Önbellek klasörü açılamadı: {e}"))?;
    Ok(dir)
}

fn thumb_cache_name(item_id: &str) -> String {
    format!("{}.jpg", hash_token(item_id))
}

fn thumb_is_fresh(cache: &Path, source: &Path) -> bool {
    let cache_at = std::fs::metadata(cache).and_then(|m| m.modified()).ok();
    let source_at = std::fs::metadata(source).and_then(|m| m.modified()).ok();
    match (cache_at, source_at) {
        (Some(c), Some(s)) => c >= s,
        _ => false,
    }
}

/// Video karesi / görselin küçültülmüş hâli. ffmpeg yoksa görselde kaynağın
/// kendisi servis edilir (çağıran karar verir); video için 404 kalır.
async fn ensure_thumb(app: &AppHandle, item_id: &str, source: &Path) -> Result<PathBuf, String> {
    let kind = kind_for_path(&source.to_string_lossy());
    if !matches!(kind, "video" | "image") {
        return Err("Bu tür için küçük görsel yok.".to_string());
    }
    let cache = thumb_dir(app)?.join(thumb_cache_name(item_id));
    if thumb_is_fresh(&cache, source) {
        return Ok(cache);
    }
    let ffmpeg = crate::components::require_tool(app, "ffmpeg")
        .map_err(|_| "ffmpeg kurulu değil.".to_string())?;
    let tmp = thumb_dir(app)?.join(format!("{}.tmp.jpg", uuid::Uuid::new_v4().simple()));
    let args = vec![
        "-y".to_string(),
        "-i".to_string(),
        source.to_string_lossy().to_string(),
        "-frames:v".to_string(),
        "1".to_string(),
        "-vf".to_string(),
        "scale='min(480,iw)':-2".to_string(),
        "-q:v".to_string(),
        "4".to_string(),
        tmp.to_string_lossy().to_string(),
    ];
    if let Err(e) = crate::preview_media::run_ffmpeg(app, &ffmpeg, args).await {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Küçük görsel üretilemedi: {e}"));
    }
    if let Err(e) = tokio::fs::rename(&tmp, &cache).await {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Küçük görsel önbelleğe alınamadı: {e}"));
    }
    Ok(cache)
}

async fn item_local_path(pool: &sqlx::SqlitePool, id: &str) -> Result<Option<String>, String> {
    let row = sqlx::query("SELECT local_path FROM items WHERE id = ?")
        .bind(id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("Kayıt okunamadı: {e}"))?;
    Ok(row.and_then(|r| r.try_get::<Option<String>, _>("local_path").ok().flatten()))
}

async fn thumb(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = authorize_with(&app, &headers, query_token(&params)) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let Some(local) = (match item_local_path(&pool, &id).await {
        Ok(v) => v,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }) else {
        return err(StatusCode::NOT_FOUND, "Kayıt bulunamadı.");
    };
    let path = PathBuf::from(&local);
    if !path.is_file() {
        return err(StatusCode::NOT_FOUND, "Dosya diskte bulunamadı.");
    }
    if !crate::paths::is_allowed(&app, &path) {
        return err(StatusCode::FORBIDDEN, "Dosya izinli klasörde değil.");
    }
    let kind = kind_for_path(&local);
    match ensure_thumb(&app, &id, &path).await {
        Ok(cache) => serve_file(&cache, &format!("{id}.jpg"), &headers, true).await,
        // Görselin kendisi zaten görseldir: ffmpeg yoksa orijinal servis edilir.
        Err(_) if kind == "image" => serve_file(&path, "thumb", &headers, true).await,
        Err(_) => err(StatusCode::NOT_FOUND, "Küçük görsel üretilemedi."),
    }
}

async fn media(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    if let Err(e) = authorize_with(&app, &headers, query_token(&params)) {
        return e;
    }
    if let Err(e) = require_enabled(&app) {
        return e;
    }
    let pool = match db(&app).await {
        Ok(p) => p,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let Some(local) = (match item_local_path(&pool, &id).await {
        Ok(v) => v,
        Err(e) => return err(StatusCode::SERVICE_UNAVAILABLE, &e),
    }) else {
        return err(StatusCode::NOT_FOUND, "Kayıt bulunamadı.");
    };
    let path = PathBuf::from(&local);
    if !path.is_file() {
        return err(StatusCode::NOT_FOUND, "Dosya diskte bulunamadı.");
    }
    if !crate::paths::is_allowed(&app, &path) {
        return err(StatusCode::FORBIDDEN, "Dosya izinli klasörde değil.");
    }
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| id.clone());
    serve_file(&path, &filename, &headers, !is_download_request(&params)).await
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

// ---------------------------------------------------- süre önbelleği (arka plan)
//
// Kütüphane isteği ffprobe çalıştırmaz: süre yüklemede bir kez ölçülür, eski
// kayıtlar için tek seferlik arka plan taraması `duration_ms` boş satırları
// doldurur. ffmpeg yoksa ölçüm `None` kalır; süre uydurulmaz.

static DURATION_BACKFILL: AtomicBool = AtomicBool::new(false);

pub(crate) fn schedule_duration_backfill(app: AppHandle) {
    if DURATION_BACKFILL.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = backfill_durations(&app).await {
            log::warn!("telefon süre önbelleği tamamlanamadı: {e}");
        }
        DURATION_BACKFILL.store(false, Ordering::SeqCst);
    });
}

async fn backfill_durations(app: &AppHandle) -> Result<(), String> {
    let pool = db(app).await?;
    let rows = sqlx::query(
        "SELECT id, local_path FROM items \
         WHERE duration_ms IS NULL AND local_path IS NOT NULL AND local_path <> '' \
           AND deleted_at IS NULL LIMIT 200",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| format!("Süre taranacak kayıtlar okunamadı: {e}"))?;
    for row in rows {
        let Ok(id) = row.try_get::<String, _>("id") else {
            continue;
        };
        let Ok(path) = row.try_get::<String, _>("local_path") else {
            continue;
        };
        if !matches!(kind_for_path(&path), "video" | "audio") {
            continue;
        }
        let Some(ms) = crate::convert::probe_duration_ms(app, &path).await else {
            continue;
        };
        let _ = sqlx::query("UPDATE items SET duration_ms = ? WHERE id = ?")
            .bind(ms as i64)
            .bind(&id)
            .execute(&pool)
            .await;
    }
    Ok(())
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
    /// mDNS yayını açıksa kararlı ad; kapalıysa `null` (QR IP'ye düşer).
    mdns_host: Option<String>,
    /// Yayın kurulamadıysa Türkçe neden; başarılıysa `null`.
    mdns_error: Option<String>,
}

fn status(app: &AppHandle) -> AccessStatus {
    let enabled = is_enabled(app);
    let (mdns_host, mdns_error) = if enabled && mdns_active() {
        (Some(MDNS_HOST.to_string()), None)
    } else if enabled {
        (None, mdns_error())
    } else {
        (None, None)
    };
    AccessStatus {
        enabled,
        lan_url: if enabled { lan_url(app) } else { None },
        device_count: read_devices(app).len(),
        mdns_host,
        mdns_error,
    }
}

#[tauri::command]
pub fn phone_access_status(app: AppHandle) -> Result<AccessStatus, String> {
    Ok(status(&app))
}

#[tauri::command]
pub fn phone_access_set_enabled(app: AppHandle, enabled: bool) -> Result<AccessStatus, String> {
    write_enabled(&app, enabled)?;
    // Yayın dinleyiciden önce kurulur; QR hemen mDNS adını gösterebilsin.
    sync_mdns(&app, enabled);
    notify_access_changed(&app);
    if enabled {
        schedule_duration_backfill(app.clone());
    }
    Ok(status(&app))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairInfo {
    url: String,
    code: String,
    expires_at: u64,
    qr_svg: String,
    /// Adres mDNS adı mı (true) yoksa IP yedeği mi (false)?
    mdns: bool,
}

#[tauri::command]
pub fn phone_access_pair_info(app: AppHandle) -> Result<PairInfo, String> {
    if !is_enabled(&app) {
        return Err(
            "Telefon erişimi kapalı. Önce Ayarlar → Telefon erişimi bölümünden açın.".to_string(),
        );
    }
    // Ayarlar açıldıktan hemen sonra çağrılabilir: yayını burada da tazele.
    sync_mdns(&app, true);
    let is_mdns = mdns_active();
    let url = pair_base_url(&app).ok_or_else(|| {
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
        mdns: is_mdns,
    })
}

/// Masaüstü canlı tazeleme: kod üretmeden durumu okur. Eşleşme tüketilince
/// `codeActive` false'a düşer; `lastPairedDevice` son eşleşen cihazdır.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairStatus {
    code_active: bool,
    expires_at: Option<u64>,
    last_paired_device: Option<DeviceView>,
}

#[tauri::command]
pub fn phone_access_pair_status(app: AppHandle) -> Result<PairStatus, String> {
    let pair = PAIR.lock().unwrap_or_else(|e| e.into_inner());
    let (code_active, expires_at) = match pair.current.as_ref() {
        Some(c) if valid_now(c, SystemTime::now()) => {
            (true, Some(format_epoch_ms(c.expires_at)))
        }
        _ => (false, None),
    };
    drop(pair);
    let last_paired_device = read_devices(&app)
        .into_iter()
        .max_by_key(|d| d.created_at)
        .map(|d| DeviceView {
            id: d.id,
            name: d.name,
            created_at: d.created_at,
            last_seen_at: d.last_seen_at,
        });
    Ok(PairStatus {
        code_active,
        expires_at,
        last_paired_device,
    })
}

#[tauri::command]
pub fn phone_access_rename_device(
    app: AppHandle,
    device_id: String,
    name: String,
) -> Result<DeviceView, String> {
    let name = clean_device_name(&name);
    let _guard = DEVICES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut devices = read_devices(&app);
    let Some(device) = devices.iter_mut().find(|d| d.id == device_id) else {
        return Err("Cihaz bulunamadı.".to_string());
    };
    device.name = name;
    let view = DeviceView {
        id: device.id.clone(),
        name: device.name.clone(),
        created_at: device.created_at,
        last_seen_at: device.last_seen_at,
    };
    write_devices(&app, &devices)?;
    Ok(view)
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

// --------------------------------------------------- PC → telefon Gelen

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxState {
    can_send: bool,
    reason: Option<String>,
}

/// Gönderim kapısı: erişim açık + kayıt arşivde + yerel dosya diskte ve izinli
/// kökte. `None` gönderilebilir demektir; `Some(neden)` pasif düğmenin nedenidir.
async fn outbox_reason(app: &AppHandle, item_id: &str) -> Result<Option<String>, String> {
    if !is_enabled(app) {
        return Ok(Some(
            "Telefon erişimi kapalı. Ayarlar → Telefon erişimi'nden aç.".to_string(),
        ));
    }
    let pool = db(app).await?;
    let row = sqlx::query("SELECT local_path, deleted_at FROM items WHERE id = ?")
        .bind(item_id)
        .fetch_optional(&pool)
        .await
        .map_err(|e| format!("Kayıt okunamadı: {e}"))?;
    let Some(row) = row else {
        return Ok(Some("Kayıt bulunamadı.".to_string()));
    };
    let deleted_at: Option<String> = row.try_get("deleted_at").map_err(|e| e.to_string())?;
    if deleted_at.is_some() {
        return Ok(Some("Kayıt çöpte; Telefona gönderilemez.".to_string()));
    }
    let local: Option<String> = row.try_get("local_path").map_err(|e| e.to_string())?;
    let Some(local) = local.filter(|p| !p.trim().is_empty()) else {
        return Ok(Some("Yerel dosya yok. Önce indir.".to_string()));
    };
    let path = PathBuf::from(&local);
    if !path.is_file() {
        return Ok(Some("Dosya diskte bulunamadı.".to_string()));
    }
    if !crate::paths::is_allowed(app, &path) {
        return Ok(Some("Dosya izinli klasörde değil.".to_string()));
    }
    Ok(None)
}

#[tauri::command]
pub async fn phone_outbox_state(app: AppHandle, item_id: String) -> Result<OutboxState, String> {
    let reason = outbox_reason(&app, &item_id).await?;
    Ok(OutboxState {
        can_send: reason.is_none(),
        reason,
    })
}

#[tauri::command]
pub async fn phone_outbox_send(app: AppHandle, item_id: String) -> Result<(), String> {
    if let Some(reason) = outbox_reason(&app, &item_id).await? {
        return Err(reason);
    }
    let pool = db(&app).await?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    // Aynı kayıt için bekleyen tek satır: yeniden gönderim kopya üretmez.
    sqlx::query(
        "INSERT INTO phone_outbox (id, item_id) \
         SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM phone_outbox WHERE item_id = ?)",
    )
    .bind(&id)
    .bind(&item_id)
    .bind(&item_id)
    .execute(&pool)
    .await
    .map_err(|e| format!("Gelen kaydı yazılamadı: {e}"))?;
    Ok(())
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
    fn lan_ip_prefers_private_and_override() {
        let lan = |s: &str| IpAddr::V4(s.parse::<Ipv4Addr>().unwrap());
        let candidates = vec![lan("100.64.0.5"), lan("192.168.1.20"), lan("10.0.0.7")];
        assert_eq!(
            pick_lan_ip(None, Some(lan("100.64.0.5")), &candidates),
            Some(lan("192.168.1.20")),
            "varsayılan rota özel değilse en iyi özel aday seçilmeli"
        );
        assert_eq!(
            pick_lan_ip(None, Some(lan("10.0.0.7")), &candidates),
            Some(lan("10.0.0.7")),
            "varsayılan rota özel ise o tercih edilmeli"
        );
        assert_eq!(
            pick_lan_ip(Some(lan("192.168.1.99")), Some(lan("10.0.0.7")), &candidates),
            Some(lan("192.168.1.99")),
            "elle geçersiz kılma her şeyi ezer"
        );
        assert_eq!(pick_lan_ip(None, None, &[]), None);
    }

    #[test]
    fn lan_override_rejects_unusable_addresses() {
        assert_eq!(
            parse_lan_override(Some("192.168.1.50")),
            Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 50)))
        );
        assert_eq!(parse_lan_override(Some("127.0.0.1")), None);
        assert_eq!(parse_lan_override(Some("0.0.0.0")), None);
        assert_eq!(parse_lan_override(Some("169.254.1.1")), None);
        assert_eq!(parse_lan_override(Some("bozuk")), None);
        assert_eq!(parse_lan_override(None), None);
    }

    #[test]
    fn settings_keep_lan_ip_when_only_enabled_changes() {
        let settings = PhoneAccess {
            enabled: true,
            lan_ip: Some("192.168.1.50".to_string()),
        };
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains("\"lanIp\""), "dosya alanı lanIp olmalı: {json}");
        let back: PhoneAccess = serde_json::from_str(&json).unwrap();
        assert_eq!(back.lan_ip.as_deref(), Some("192.168.1.50"));
        assert!(back.enabled);
    }

    #[test]
    fn host_gate_accepts_every_local_interface_when_enabled() {
        let ips = vec![
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)),
            IpAddr::V4(Ipv4Addr::new(10, 0, 0, 7)),
        ];
        assert!(host_allowed_any("192.168.1.20:48120", true, &ips));
        assert!(host_allowed_any("10.0.0.7:48120", true, &ips));
        assert!(!host_allowed_any("10.0.0.8:48120", true, &ips));
        assert!(!host_allowed_any("evil.example:48120", true, &ips));
        assert!(!host_allowed_any("10.0.0.7:48120", false, &ips));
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

    // --- kütüphane v2 -----------------------------------------------------

    #[test]
    fn mdns_host_enters_allowlist_only_when_access_is_on() {
        let lan: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
        assert!(
            host_allowed("jointvault.local:48120", true, Some(lan)),
            "mDNS adı açıkken Host kapısından geçmeli"
        );
        assert!(
            !host_allowed("jointvault.local:48120", false, Some(lan)),
            "erişim kapalıyken mDNS adı reddedilmeli"
        );
        assert!(
            !host_allowed("evil.local:48120", true, Some(lan)),
            "DNS rebinding: yabancı ad hâlâ reddedilir"
        );
    }

    #[test]
    fn search_text_folds_turkish_like_desktop() {
        assert_eq!(normalize_search_text(&["İstanbul Şehri"]), "istanbul sehri");
        assert_eq!(normalize_search_text(&["IŞIK"]), "isik");
        assert_eq!(normalize_search_text(&["Çağrı  Özeti"]), "cagri ozeti");
        assert_eq!(normalize_search_text(&["café.jpg"]), "cafe.jpg");
        assert_eq!(normalize_search_text(&["  "]), "");
        assert_eq!(escape_like("100%_x"), "100\\%\\_x");
    }

    #[test]
    fn kinds_follow_file_extensions() {
        assert_eq!(kind_for_path("C:\\a\\film.MP4"), "video");
        assert_eq!(kind_for_path("a.mkv"), "video");
        assert_eq!(kind_for_path("a.m4a"), "audio");
        assert_eq!(kind_for_path("a.jpeg"), "image");
        assert_eq!(kind_for_path("a.zip"), "other");
        assert_eq!(kind_for_path("uzantisiz"), "other");
        assert!(kind_sql("video").unwrap().contains("%.mp4'"));
        assert!(kind_sql("other").unwrap().starts_with("NOT ("));
        assert!(kind_sql("bilinmeyen").is_none());
    }

    #[test]
    fn library_pagination_is_clamped() {
        assert_eq!(page_bounds(None, None), (0, 48));
        assert_eq!(page_bounds(Some(-5), Some(0)), (0, 1));
        assert_eq!(page_bounds(Some(10), Some(500)), (10, 100));
        assert_eq!(page_bounds(Some(20), Some(24)), (20, 24));
    }

    #[test]
    fn folder_paths_reject_absolute_drive_unc_and_parent() {
        assert_eq!(
            folder_parts("alt/klasör").unwrap(),
            vec!["alt".to_string(), "klasör".to_string()]
        );
        assert_eq!(folder_parts("").unwrap(), Vec::<String>::new());
        assert!(folder_parts("..").is_err());
        assert!(folder_parts("a/../b").is_err());
        assert!(folder_parts("/etc/passwd").is_err());
        assert!(folder_parts("C:\\Windows\\win.ini").is_err());
        assert!(folder_parts("\\\\server\\share").is_err());
        assert_eq!(folder_bounds(None, None), (0, 200));
        assert_eq!(folder_bounds(Some(-1), Some(0)), (0, 1));
        assert_eq!(folder_bounds(Some(10), Some(9999)), (10, 500));
    }

    #[test]
    fn folder_skips_hidden_and_partial_names() {
        assert!(folder_entry_skipped(".gizli"));
        assert!(folder_entry_skipped(".tools"));
        assert!(folder_entry_skipped("klip.mp4.part"));
        assert!(folder_entry_skipped("klip.mp4.jv-part"));
        assert!(folder_entry_skipped("a.tmp"));
        assert!(folder_entry_skipped("a.download"));
        assert!(folder_entry_skipped("a.meta"));
        assert!(folder_entry_skipped("a.jvmeta"));
        assert!(folder_entry_skipped("a.ytdl"));
        assert!(!folder_entry_skipped("tatil.mp4"));
        assert!(!folder_entry_skipped("Şarkı.mp3"));
    }

    #[test]
    fn folder_scan_lists_live_dir_with_turkish_search() {
        let dir = std::env::temp_dir().join(format!(
            "jv-folder-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("alt klasör")).unwrap();
        std::fs::write(dir.join("Şarkı.mp3"), b"a").unwrap();
        std::fs::write(dir.join("yemek tarifi.txt"), b"b").unwrap();
        std::fs::write(dir.join("klip.mp4.part"), b"c").unwrap();
        std::fs::write(dir.join(".gizli"), b"d").unwrap();

        let all = scan_folder(&dir, "", None).unwrap();
        let names: Vec<&str> = all.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names.first().copied(),
            Some("alt klasör"),
            "klasörler önce gelmeli: {names:?}"
        );
        assert!(names.contains(&"Şarkı.mp3"));
        assert!(names.contains(&"yemek tarifi.txt"));
        assert!(!names.contains(&"klip.mp4.part"));
        assert!(!names.contains(&".gizli"));

        let found = scan_folder(&dir, "", Some("sarki")).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "Şarkı.mp3");
        assert_eq!(found[0].kind, "audio");
        assert_eq!(found[0].relative, "Şarkı.mp3");

        let nested = scan_folder(&dir.join("alt klasör"), "alt klasör", None).unwrap();
        assert!(nested.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_path_stays_under_root_and_rejects_escape() {
        let root = std::env::temp_dir().join(format!(
            "jv-root-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("alt")).unwrap();
        std::fs::write(root.join("alt").join("not.txt"), b"x").unwrap();

        let resolved = safe_folder_path(&root, "alt/not.txt").unwrap();
        assert!(resolved.ends_with(Path::new("alt").join("not.txt")));
        assert!(safe_folder_path(&root, "").unwrap().is_dir());
        assert!(safe_folder_path(&root, "../disari").is_err());
        assert!(safe_folder_path(&root, "yok").is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn folder_file_serves_under_root_with_range() {
        let root = std::env::temp_dir().join(format!(
            "jv-serve-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("klasör")).unwrap();
        let path = root.join("klasör").join("klip.mp4");
        std::fs::write(&path, vec![9u8; 500]).unwrap();

        let resolved = safe_folder_path(&root, "klasör/klip.mp4").unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, "bytes=10-19".parse().unwrap());
        let resp = serve_file(&resolved, "klip.mp4", &headers, false).await;
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        let disposition = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(disposition.starts_with("attachment;"));
        assert_eq!(resp.headers().get(header::CONTENT_RANGE).unwrap(), "bytes 10-19/500");
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(body.len(), 10);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn inbox_hides_deleted_items_and_dismiss_missing_is_404() {
        let pool = test_pool().await;
        let id = seed_item(&pool, "i-inbox", "https://inbox").await;
        sqlx::query("INSERT INTO phone_outbox (id, item_id) VALUES ('o1', ?)")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();

        let rows = db_inbox(&pool).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].item_id, id);
        assert_eq!(inbox_title(&rows[0]), "i-inbox");

        db_soft_delete(&pool, &id).await.unwrap();
        assert!(db_inbox(&pool).await.unwrap().is_empty(), "çöpteki kayıt Gelen'de olmamalı");

        assert!(db_dismiss_inbox(&pool, "yok").await.is_err(), "olmayan satır 404");
        assert!(db_dismiss_inbox(&pool, "o1").await.is_ok());
        assert!(db_dismiss_inbox(&pool, "o1").await.is_err(), "ikinci kaldırma 404");
    }

    #[test]
    fn taxonomy_counts_include_the_whole_subtree() {
        let cats = vec![
            ("p".to_string(), None),
            ("c".to_string(), Some("p".to_string())),
            ("g".to_string(), Some("c".to_string())),
            ("bos".to_string(), Some("p".to_string())),
        ];
        let direct = HashMap::from([("c".to_string(), 2), ("g".to_string(), 3)]);
        let totals = category_subtree_counts(&cats, &direct);
        assert_eq!(totals.get("p"), Some(&5), "üst + alt + torun");
        assert_eq!(totals.get("c"), Some(&5));
        assert_eq!(totals.get("g"), Some(&3));
        assert_eq!(totals.get("bos"), Some(&0));
    }

    #[test]
    fn chunks_must_be_sequential_and_within_total_size() {
        assert!(chunk_offset_ok(0, 0, 10, 4).is_ok());
        assert!(chunk_offset_ok(4, 4, 10, 6).is_ok());
        assert!(chunk_offset_ok(4, 3, 10, 1).is_err(), "sıra atlanamaz");
        assert!(chunk_offset_ok(8, 8, 10, 3).is_err(), "boyut aşılamaz");
        assert!(upload_is_complete(10, 10));
        assert!(!upload_is_complete(9, 10));
    }

    #[test]
    fn thumb_cache_name_never_escapes_its_directory() {
        let name = thumb_cache_name("../../etc/passwd");
        assert!(!name.contains('/') && !name.contains('\\'));
        assert!(name.ends_with(".jpg"));
        assert_eq!(name, thumb_cache_name("../../etc/passwd"), "ad kararlı");
    }

    #[test]
    fn thumb_cache_is_fresh_after_source() {
        let dir = std::env::temp_dir().join(format!("jv-thumb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("video.mp4");
        let cache = dir.join("thumb.jpg");
        std::fs::write(&source, b"video").unwrap();
        assert!(!thumb_is_fresh(&cache, &source), "önbellek yokken taze değil");
        std::fs::write(&cache, b"jpg").unwrap();
        assert!(thumb_is_fresh(&cache, &source), "kaynakla aynı ya da yeni");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn media_content_types_are_derived_from_extension() {
        assert_eq!(content_type(Path::new("a.MP4")), "video/mp4");
        assert_eq!(content_type(Path::new("a.m4a")), "audio/mp4");
        assert_eq!(content_type(Path::new("a.webp")), "image/webp");
        assert_eq!(content_type(Path::new("a.bin")), "application/octet-stream");
    }

    #[test]
    fn query_token_is_trimmed_and_optional() {
        let mut params = HashMap::new();
        assert_eq!(query_token(&params), None);
        params.insert("token".to_string(), "   ".to_string());
        assert_eq!(query_token(&params), None);
        params.insert("token".to_string(), " abc ".to_string());
        assert_eq!(query_token(&params), Some("abc"), "medya token'ı kırpılır");
    }

    /// Birim testi göç beklemeden çalışır: items tablosu üretim şemasının
    /// relevant kolonlarını taşır (göç 13 sonrası `deleted_at` dahil).
    async fn create_test_schema(pool: &sqlx::SqlitePool) {
        sqlx::query(
            "CREATE TABLE items (id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT, \
             platform TEXT NOT NULL DEFAULT 'other', search_text TEXT, collection_id TEXT, \
             local_path TEXT, download_status TEXT NOT NULL DEFAULT 'none', source TEXT, \
             favorite INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER, deleted_at TEXT, \
             created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE)")
            .execute(pool)
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE item_tags (item_id TEXT NOT NULL, tag_id TEXT NOT NULL, \
             PRIMARY KEY (item_id, tag_id))",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE phone_uploads (content_hash TEXT PRIMARY KEY, item_id TEXT NOT NULL)",
        )
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE phone_outbox (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, \
             created_at TEXT NOT NULL DEFAULT '')",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    async fn test_pool() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("bellek veritabanı açılmalı");
        create_test_schema(&pool).await;
        pool
    }

    /// Yarış testi iki bağlantı ister; `sqlite::memory:` bağlantı başına ayrı
    /// veritabanı açar, bu yüzden paylaşılan geçici dosya kullanılır.
    async fn test_pool_shared() -> (sqlx::SqlitePool, PathBuf) {
        let path = std::env::temp_dir().join(format!(
            "jv-phone-race-{}-{}.db",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let opts = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .busy_timeout(Duration::from_secs(5));
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(2)
            .connect_with(opts)
            .await
            .expect("geçici veritabanı açılmalı");
        create_test_schema(&pool).await;
        (pool, path)
    }

    async fn seed_item(pool: &sqlx::SqlitePool, id: &str, url: &str) -> String {
        sqlx::query(
            "INSERT INTO items (id, url, platform, local_path, created_at, updated_at) \
             VALUES (?, ?, 'other', ?, '', '')",
        )
        .bind(id)
        .bind(url)
        .bind(format!("C:\\Telefon\\{id}.mp4"))
        .execute(pool)
        .await
        .unwrap();
        id.to_string()
    }

    #[tokio::test]
    async fn favorite_toggle_is_idempotent() {
        let pool = test_pool().await;
        let id = seed_item(&pool, "i-fav", "https://a").await;
        assert!(db_set_favorite(&pool, &id, Some(true)).await.unwrap());
        assert!(db_set_favorite(&pool, &id, Some(true)).await.unwrap());
        assert!(!db_set_favorite(&pool, &id, None).await.unwrap());
        assert!(
            db_set_favorite(&pool, "yok", Some(true)).await.is_err(),
            "olmayan kayıt hata vermeli"
        );
    }

    #[tokio::test]
    async fn tags_add_trim_and_remove() {
        let pool = test_pool().await;
        let id = seed_item(&pool, "i-tag", "https://b").await;
        let tags = db_add_tag(&pool, &id, "  Seyahat  ").await.unwrap();
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].name, "Seyahat");
        let again = db_add_tag(&pool, &id, "seyahat").await.unwrap();
        assert_eq!(again.len(), 1, "aynı etiket büyük/küçük harf farkıyla çoğalmaz");
        assert!(db_add_tag(&pool, &id, "   ").await.is_err(), "boş etiket reddedilmeli");
        let left = db_remove_tag(&pool, &id, &tags[0].id).await.unwrap();
        assert!(left.is_empty(), "kaldırılan etiket listeden düşmeli");
    }

    #[tokio::test]
    async fn phone_soft_delete_hides_item_from_library() {
        let pool = test_pool().await;
        let id = seed_item(&pool, "i-del", "https://c").await;
        db_soft_delete(&pool, &id).await.unwrap();
        db_soft_delete(&pool, &id).await.unwrap();
        let deleted: Option<String> = sqlx::query_scalar("SELECT deleted_at FROM items WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert!(deleted.is_some(), "silme deleted_at yazmalı");
        let rows = db_library(&pool, &LibraryQuery::default(), 0, 48)
            .await
            .unwrap();
        assert!(rows.iter().all(|r| r.id != id), "çöpteki kayıt listede olmamalı");
        assert!(db_soft_delete(&pool, "yok").await.is_err());
    }

    #[tokio::test]
    async fn archive_dedupes_same_content_and_keeps_one_row() {
        let pool = test_pool().await;

        let first = archive_item(
            &pool,
            "hash-a",
            "video",
            "C:\\Telefon\\video.mp4",
            None,
            "telefon:test",
            None,
        )
        .await
        .unwrap();
        let again = archive_item(
            &pool,
            "hash-a",
            "video (2)",
            "C:\\Telefon\\video (2).mp4",
            None,
            "telefon:test",
            None,
        )
        .await
        .unwrap();
        assert_eq!(first, again, "aynı içerik yeni kayıt açmamalı");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM items")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 1);

        let other = archive_item(
            &pool,
            "hash-b",
            "başka",
            "C:\\Telefon\\baska.jpg",
            None,
            "telefon:test",
            None,
        )
        .await
        .unwrap();
        assert_ne!(first, other, "farklı içerik ayrı kayıt");
    }

    #[tokio::test]
    async fn concurrent_same_content_upload_keeps_one_row() {
        let (pool, path) = test_pool_shared().await;
        let (a, b) = tokio::join!(
            archive_item(
                &pool,
                "hash-race",
                "a",
                "C:\\Telefon\\a.mp4",
                None,
                "telefon:test",
                None,
            ),
            archive_item(
                &pool,
                "hash-race",
                "b",
                "C:\\Telefon\\b.mp4",
                None,
                "telefon:test",
                None,
            ),
        );
        assert_eq!(
            a.unwrap(),
            b.unwrap(),
            "iki eşzamanlı çağrı aynı kaydı döndürmeli"
        );
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM items")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 1, "aynı içerik tek satır bırakmalı");
        pool.close().await;
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    async fn archive_item_stores_duration_ms() {
        let pool = test_pool().await;
        let id = archive_item(
            &pool,
            "hash-sure",
            "klip",
            "C:\\Telefon\\klip.mp4",
            None,
            "telefon:test",
            Some(65_000),
        )
        .await
        .unwrap();
        let ms: Option<i64> = sqlx::query_scalar("SELECT duration_ms FROM items WHERE id = ?")
            .bind(&id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(ms, Some(65_000), "ölçülen süre önbelleğe yazılmalı");
    }

    #[tokio::test]
    async fn db_library_reads_duration_and_favorite() {
        let pool = test_pool().await;
        let id = archive_item(
            &pool,
            "hash-liste",
            "klip",
            "C:\\Telefon\\klip.mp4",
            None,
            "telefon:test",
            Some(12_500),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE items SET favorite = 1 WHERE id = ?")
            .bind(&id)
            .execute(&pool)
            .await
            .unwrap();
        let rows = db_library(&pool, &LibraryQuery::default(), 0, 48)
            .await
            .unwrap();
        let row = rows.iter().find(|r| r.id == id).expect("kayıt listede");
        assert_eq!(row.duration_ms, Some(12_500));
        assert!(row.favorite, "favori bayrağı listede okunmalı");
    }

    #[test]
    fn download_flag_only_accepts_one() {
        let mut params = HashMap::new();
        assert!(!is_download_request(&params));
        params.insert("download".to_string(), "0".to_string());
        assert!(!is_download_request(&params));
        params.insert("download".to_string(), "1".to_string());
        assert!(is_download_request(&params), "download=1 attachment demeli");
    }

    #[tokio::test]
    async fn serve_file_streams_attachment_with_range() {
        let dir = std::env::temp_dir().join(format!("jv-range-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("klip.mp4");
        std::fs::write(&path, vec![7u8; 1000]).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, "bytes=100-199".parse().unwrap());

        let resp = serve_file(&path, "klip.mp4", &headers, false).await;

        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        let disposition = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(
            disposition.starts_with("attachment;"),
            "indirme yanıtı attachment olmalı: {disposition}"
        );
        assert_eq!(resp.headers().get(header::ACCEPT_RANGES).unwrap(), "bytes");
        assert_eq!(
            resp.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 100-199/1000"
        );
        let body = axum::body::to_bytes(resp.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(body.len(), 100, "yalnız istenen aralık akmalı");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn archive_item_ignores_trashed_rows_for_dedup() {
        /* I-2: masaüstünde çöpe taşınmış URL telefonda yeniden yüklenince
           çöpteki SATIRA yakalanmamalı — yakalanırsa yeni dosya diske yazılır
           ama kaydı açılmaz (yetim dosya) ve satır bayat local_path taşır. */
        let pool = test_pool().await;
        let first = archive_item(
            &pool,
            "hash-a",
            "video",
            "C:\\Telefon\\video.mp4",
            None,
            "telefon:test",
            None,
        )
        .await
        .unwrap();
        // Masaüstünde çöpe taşınır (yumuşak silme).
        sqlx::query("UPDATE items SET deleted_at = '2026-12-01T10:00:00.000Z' WHERE id = ?")
            .bind(&first)
            .execute(&pool)
            .await
            .unwrap();

        let fresh = archive_item(
            &pool,
            "hash-a",
            "video (yeniden)",
            "C:\\Telefon\\video (yeniden).mp4",
            None,
            "telefon:test",
            None,
        )
        .await
        .unwrap();
        assert_ne!(first, fresh, "çöpteki satır tekilleştirmeye girmemeli");
        let trashed: Option<String> =
            sqlx::query_scalar("SELECT deleted_at FROM items WHERE id = ?")
                .bind(&first)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert!(trashed.is_some(), "çöpteki satır yerinde kalmalı");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM items")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 2, "aynı içerik çöpteyken YENİ kayıt açılmalı");
    }
}
