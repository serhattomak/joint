use std::time::Duration;

const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/serhattomak/joint/releases/latest";

/// GitHub notsuz sürümde `"body": null` gönderebilir; arayüz boş metin bekler.
fn null_to_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value: Option<String> = serde::Deserialize::deserialize(deserializer)?;
    Ok(value.unwrap_or_default())
}

/// GitHub `releases/latest` yanıtının arayüze giden alt kümesi.
/// GitHub alanları snake_case, TS tarafı camelCase okur.
#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestRelease {
    #[serde(rename(serialize = "tag", deserialize = "tag_name"))]
    tag: String,
    #[serde(rename(serialize = "url", deserialize = "html_url"))]
    url: String,
    #[serde(rename(deserialize = "body"), default, deserialize_with = "null_to_string")]
    notes: String,
    #[serde(rename(serialize = "publishedAt", deserialize = "published_at"), default)]
    published_at: String,
}

/// HTTP durumunu arayüz durumuna çevirir. 404 "yayın yok"tur, hata değil;
/// diğer başarısız durumlar ve bozuk gövde hatadır.
fn parse_latest_release(status: u16, body: &str) -> Result<Option<LatestRelease>, String> {
    if status == 404 {
        return Ok(None);
    }
    if !(200..300).contains(&status) {
        return Err(format!("GitHub yanıtı: HTTP {status}"));
    }
    let release: LatestRelease = serde_json::from_str(body)
        .map_err(|e| format!("Sürüm yanıtı okunamadı: {e}"))?;
    if release.tag.trim().is_empty() {
        return Err("Sürüm etiketi boş.".to_string());
    }
    Ok(Some(release))
}

/// Son yayınlanmış sürümü GitHub'dan okur. Ağ/API hatası `Err`, yayın yoksa
/// `Ok(None)` döner; arayüz ikisini ayrı gösterir.
#[tauri::command]
pub async fn check_latest_release() -> Result<Option<LatestRelease>, String> {
    let client = reqwest::Client::builder()
        .user_agent("JointVault")
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("İstemci kurulamadı: {e}"))?;
    let response = client
        .get(LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub'a ulaşılamadı: {e}"))?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|e| format!("GitHub yanıtı okunamadı: {e}"))?;
    parse_latest_release(status, &body)
}

#[cfg(test)]
mod tests {
    use super::{parse_latest_release, LatestRelease};

    const BODY: &str = r#"{
        "tag_name": "v1.6.0",
        "html_url": "https://github.com/serhattomak/joint/releases/tag/v1.6.0",
        "body": "Yenilikler",
        "published_at": "2026-12-01T00:00:00Z"
    }"#;

    #[test]
    fn parses_latest_release() {
        let release = parse_latest_release(200, BODY).unwrap().unwrap();
        assert_eq!(
            release,
            LatestRelease {
                tag: "v1.6.0".to_string(),
                url: "https://github.com/serhattomak/joint/releases/tag/v1.6.0".to_string(),
                notes: "Yenilikler".to_string(),
                published_at: "2026-12-01T00:00:00Z".to_string(),
            }
        );
    }

    #[test]
    fn missing_release_is_none_not_error() {
        assert!(parse_latest_release(404, "{}").unwrap().is_none());
    }

    #[test]
    fn server_error_is_error() {
        assert!(parse_latest_release(500, "").is_err());
    }

    #[test]
    fn malformed_body_is_error() {
        assert!(parse_latest_release(200, "bu json değil").is_err());
    }

    #[test]
    fn empty_tag_is_error() {
        assert!(parse_latest_release(200, r#"{"tag_name":"","html_url":""}"#).is_err());
    }

    #[test]
    fn null_body_becomes_empty_notes() {
        let release = parse_latest_release(
            200,
            r#"{"tag_name":"v1.6.0","html_url":"https://x","body":null}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(release.notes, "", "notsuz sürüm boş metin olmalı");
    }
}
