# JointVault Collector — Gizlilik Politikası

Yürürlük: 8 Aralık 2026

JointVault Collector ("eklenti"), X/Instagram/YouTube listelerini ve tarayıcı
indirmelerini yalnızca kullanıcının kendi bilgisayarında çalışan JointVault
uygulamasına aktarır. **Geliştirici hiçbir kişisel veri toplamaz, sunucu işletmez
ve veriyi üçüncü taraflarla paylaşmaz.**

## Yerel çalışma

- Eklentinin tek ağ hedefi `http://127.0.0.1:48120` adresindeki yerel JointVault
  köprüsüdür. Uzak sunucu, bulut, hesap, telemetri veya reklam yoktur.
- Eşleşme anahtarı yalnız bu bilgisayarda, `chrome.storage.local` içinde saklanır
  ve yalnız yerel uygulamaya gönderilir.

## Saklanan bilgiler

Eklenti, çalışması için yalnızca yerel depoda şunları tutar:

- Köprü adresi ve eşleşme anahtarı (`endpoint`, `token`).
- Eklenti tercihleri: tarayıcıdan devralma (`capture`), sağ tık menüleri (`menus`),
  kaynak koklama (`sniff`), son devralma özeti (`lastCapture`).
- Uygulama kapalıyken toplanan kayıtların kuyruğu (`jv_outbox`).
- İzin bildirimi durumu (`extPermissionsNotice`).
- İzin modeli sürümü (`permissionsModel`); yalnız güncelleme bildiriminin bir kez gösterilmesi için.
- Sekme başına koklanan kaynak listesi (`chrome.storage.session`); sayfa
  yenilenince/tarayıcı kapanınca silinir.

## Çerezler

- Çerezler yalnızca kullanıcı **"Çerezleri Aktar"** düğmesini çalıştırınca veya
  devralınan bir indirme oturum gerektiriyorsa okunur.
- Okunan çerezler yalnız `127.0.0.1:48120` adresindeki yerel uygulamaya gönderilir;
  geliştiriciye veya başka bir sunucuya gitmez, eklenti tarafından kalıcı olarak
  saklanmaz.
- Çerez izni isteğe bağlıdır; verilmezse çerez aktarımı ve oturumlu devralma
  çalışmaz, diğer özellikler çalışmaya devam eder.

## Gezinme verisi

- Sayfa kaynağı koklama yalnız kullanıcı ilgili anahtarı açınca etkinleşir.
- Yalnız yanıt başlıkları (`Content-Type`, `Content-Length`) okunur; sayfa içeriği,
  form verisi, parola veya klavye girdisi okunmaz.
- Bulunan kaynaklar sekme başına oturum deposunda tutulur; sayfa yenilenince
  silinir.

## İzinler

| İzin | Amaç |
|---|---|
| `activeTab`, `scripting` | Yalnız kullanıcının açtığı sekmede toplama/panel. |
| `storage`, `alarms` | Yerel tercihler, kuyruk ve kuyruk aktarımı. |
| `http://127.0.0.1:48120/*` | Yerel JointVault köprüsü. |
| `downloads`, `cookies` | Yalnız "tüm sitelerde devral" veya çerez aktarımı açılınca. |
| `webRequest` | Yalnız kaynak koklama açılınca. |
| `contextMenus` | Yalnız sağ tık menüleri açılınca. |
| `*://*/*` | Yalnız devralma/koklama açılınca; her sitedeki indirmeyi devralma ve yanıt başlığını okuma. |

## Veri silme

Eklentiyi kaldırmak veya tarayıcıda eklenti verilerini temizlemek, yerel depodaki
tüm eklenti verilerini siler. JointVault arşivi ve indirilen dosyalar kullanıcının
kendi diskinde kalır; bunlar bu politikaya değil JointVault uygulamasına aittir.

## Değişiklikler ve iletişim

Politika değişirse bu dosya güncellenir ve mağaza kaydındaki URL aynı kalır.
Sorular için: <https://github.com/serhattomak/joint/issues>

Bu politikanın yayın adresi:
`https://github.com/serhattomak/joint/blob/master/jointvault/docs/eklenti-gizlilik.md`
