use axum::{extract::{Query, State}, http::{HeaderMap, StatusCode}, routing::{get, post}, Json, Router};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

#[derive(Deserialize, Serialize)]
struct Item {
    url: String,
    title: Option<String>,
    thumbnail: Option<String>,
    site: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct CollectBody {
    items: Vec<Item>,
    mode: Option<String>,
    kind: Option<String>,
    quality: Option<String>,
    /// Yalnız `mode: "download"` için: onay diyaloğu açılmadan, uygulamanın
    /// varsayılan kalitesiyle hemen indir. Eklentinin "sormadan indir" menüsü
    /// bu bayrağı gönderir.
    #[serde(default)]
    silent: Option<bool>,
}

#[derive(Deserialize, Serialize)]
struct CookiesBody {
    content: String,
}

/// Tarayıcının devrettiği indirme. IDM'in "download takeover"ı: eklenti
/// tarayıcı indirmesini iptal edip URL'yi, `Referer`i ve **o adresin
/// çerezlerini** buraya verir. Çerez olmadan oturum gerektiren sunucular 403
/// döner — bu yüzden alan zorunludur (boş olabilir).
#[derive(Deserialize, Serialize, Clone)]
struct DownloadRequest {
    url: String,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    referer: Option<String>,
    #[serde(default)]
    cookie: Option<String>,
    #[serde(default)]
    user_agent: Option<String>,
}

/// Sabit zamanlı karşılaştırma: düz `==` ilk farklı baytta çıkar, yani yanıt
/// süresi token'ın kaç karakterinin doğru olduğunu sızdırabilir. Burada tüm
/// baytlar her zaman karşılaştırılır.
pub(crate) fn ct_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Köprü isteğini yetkilendir — ÜÇ kapı birlikte.
///
/// 1. **Host yerel olmalı.** Yabancı bir alan adı bu adrese çözülürse (DNS
///    rebinding) istek reddedilir. Telefon erişimi açıkken LAN host'u da
///    listeye girer; kapalıyken yalnız 127.0.0.1/localhost.
/// 2. **`Origin` varsa eklenti olmalı.** Bir WEB SAYFASI bu adrese istek atarsa
///    tarayıcı `Origin` başlığını ekler ve sayfa kaynaklı istekler reddedilir.
///    `Origin`'in YOKLUĞU reddedilmez: eklentiler bu başlığı göndermeyebilir,
///    yokluğu reddetmek eklentiyi kırardı.
/// 3. **Token sabit zamanlı** karşılaştırılır (bkz. `ct_eq`).
///
/// Telefonun cihaz token'ı bu kapıdan geçemez: dosyadaki köprü token'ıyla
/// eşleşmez. Kapsam ayrımının bir yarısı budur (diğeri `phone::authorize`).
fn authorize(app: &tauri::AppHandle, headers: &HeaderMap) -> bool {
    if !crate::phone::host_ok(app, headers) {
        return false;
    }

    if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
        if !crate::phone::is_extension_origin(origin) {
            return false;
        }
    }

    let expected = app
        .path()
        .app_data_dir()
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("bridge_token")).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let got = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim);
    let ok = match (expected, got) {
        (Some(e), Some(g)) => ct_eq(&e, g),
        _ => false,
    };
    if ok {
        // "Son temas" göstergesi (Ayarlar → Eklenti) tek burada tazelenir: üç
        // yolun (collect/formats/cookies) hepsi bu kapıdan geçer.
        crate::pairing::mark_last_seen(app);
    }
    ok
}

fn unauthorized() -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({ "error": "unauthorized" })),
    )
}

pub async fn run_bridge(app: tauri::AppHandle) {
    // Dinleyici adresi "Telefon erişimi" ayarına bağlıdır: kapalıyken yalnız
    // loopback, açıkken LAN. Ayar değişince sunucu kibarca kapanır ve yeni
    // adresten yeniden açılır — uygulama yeniden başlatılmaz.
    let mut changes = crate::phone::access_changes(&app);
    loop {
        let enabled = *changes.borrow_and_update();
        // mDNS yayını dinleyiciyle birlikte açılır/kapanır; idempotenttir.
        crate::phone::sync_mdns(&app, enabled);
        if enabled {
            crate::phone::schedule_duration_backfill(app.clone());
        }
        let addr = if enabled {
            std::net::SocketAddr::from(([0, 0, 0, 0], crate::phone::BRIDGE_PORT))
        } else {
            std::net::SocketAddr::from(([127, 0, 0, 1], crate::phone::BRIDGE_PORT))
        };
        let Ok(listener) = tokio::net::TcpListener::bind(addr).await else {
            // Port bir önceki dinleyiciden henüz bırakılmamış olabilir.
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            continue;
        };
        let router = Router::new()
            .route("/collect", post(collect))
            .route("/download", post(capture_download))
            .route("/formats", get(formats))
            .route("/cookies", post(receive_cookies))
            .merge(crate::phone::router())
            .with_state(app.clone());
        let mut shutdown = changes.clone();
        let serve = axum::serve(listener, router).with_graceful_shutdown(async move {
            // Bağlanılan durumdan farklı bir değer görülene kadar bekle; böylece
            // bağlanma ile abone olma arasındaki yarışta değişiklik kaçmaz.
            loop {
                if *shutdown.borrow_and_update() != enabled {
                    break;
                }
                if shutdown.changed().await.is_err() {
                    break;
                }
            }
        });
        let _ = serve.await;
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
}

// GET /formats?url=... — linkin gerçek video yükseklikleri (eklenti kalite menüsü).
// Aynı Bearer token kontrolü; yt-dlp -J çıktısından yükseklikleri ayıklar.
async fn formats(
    State(app): State<tauri::AppHandle>,
    headers: HeaderMap,
    Query(params): Query<std::collections::HashMap<String, String>>,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorize(&app, &headers) {
        return unauthorized();
    }
    let Some(url) = params.get("url").cloned() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "missing url" })),
        );
    };
    match crate::download::list_formats(app, serde_json::json!({ "url": url })).await {
        Ok(opts) => {
            let mut heights: Vec<u32> = opts
                .iter()
                .filter(|o| o.vcodec != "none")
                .filter_map(|o| o.height)
                .collect();
            heights.sort_unstable();
            heights.dedup();
            (StatusCode::OK, Json(serde_json::json!({ "heights": heights })))
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        ),
    }
}

async fn collect(
    State(app): State<tauri::AppHandle>,
    headers: HeaderMap,
    Json(body): Json<CollectBody>,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorize(&app, &headers) {
        return unauthorized();
    }
    let n = body.items.len();
    if body.mode.as_deref() == Some("download") {
        // Sayfa içeriği indirmesi de tarayıcıdan gelir: uygulama öne gelmeli
        // ki açılan diyalog görünsün.
        raise_if_configured(&app);
        let _ = app.emit("x-sync-download", &body);
    } else {
        let _ = app.emit("x-sync-collect", &body);
    }
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "accepted": n })),
    )
}

/// `POST /download` — tarayıcının devrettiği indirmeyi kuyruğa alır.
///
/// Arayüz dinler ve işi başlatır; burada dosya sistemi ya da indirme motoru
/// çağrılmaz. Böylece eklenti "uygulama kabul etti mi" sorusunun yanıtını
/// **tek ve hızlı** bir yerden alır (2xx = evet, tarayıcı indirmesini iptal
/// edebilirim).
async fn capture_download(
    State(app): State<tauri::AppHandle>,
    headers: HeaderMap,
    Json(body): Json<DownloadRequest>,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorize(&app, &headers) {
        return unauthorized();
    }
    let url = body.url.trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "invalid url" })),
        );
    }
    raise_if_configured(&app);
    let payload = DownloadRequest { url, ..body };
    let _ = app.emit("turbo-capture-download", &payload);
    (
        StatusCode::ACCEPTED,
        Json(serde_json::json!({ "accepted": true })),
    )
}

/// Tarayıcıdan gelen indirmede pencereyi öne getir (ayardan kapatılabilir).
/// IDM'in indirme penceresinin karşılığı: iş burada koşuyor ve görünmesi gerekir.
fn raise_if_configured(app: &tauri::AppHandle) {
    if crate::settings::download_settings(app).raise_on_capture {
        crate::tray::raise_main_window(app);
    }
}

async fn receive_cookies(
    State(app): State<tauri::AppHandle>,
    headers: HeaderMap,
    Json(body): Json<CookiesBody>,
) -> (StatusCode, Json<serde_json::Value>) {
    if !authorize(&app, &headers) {
        return unauthorized();
    }
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        if std::fs::write(dir.join("cookies.txt"), &body.content).is_ok() {
            let _ = app.emit("cookies-updated", ());
            return (
                StatusCode::OK,
                Json(serde_json::json!({ "status": "ok", "message": "cookies saved" })),
            );
        }
    }
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": "could not write cookies.txt" })),
    )
}
