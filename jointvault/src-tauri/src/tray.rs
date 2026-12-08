use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};

#[derive(Debug, PartialEq, Eq)]
enum TrayAction {
    Show,
    SaveClipboard,
    PauseDownloads,
    Quit,
}

fn menu_action(id: &str) -> Option<TrayAction> {
    match id {
        "show" => Some(TrayAction::Show),
        "clipboard-save" => Some(TrayAction::SaveClipboard),
        "pause-downloads" => Some(TrayAction::PauseDownloads),
        "quit" => Some(TrayAction::Quit),
        _ => None,
    }
}

// ponytail: sistem tepsisi + kapatınca gizle — arka plan servisi bu ikisi.
// Çıkış sadece tray menüsünden (çift çalışmayı önler, single-instance yok).
pub fn setup_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "JointVault'u Göster", true, None::<&str>)?;
    let save = MenuItem::with_id(app, "clipboard-save", "Panodan Kaydet", true, None::<&str>)?;
    let pause = MenuItem::with_id(
        app,
        "pause-downloads",
        "İndirmeleri Duraklat",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;
    let first_separator = PredefinedMenuItem::separator(app)?;
    let second_separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[&show, &first_separator, &save, &pause, &second_separator, &quit],
    )?;
    let icon = app
        .default_window_icon()
        .cloned()
        .expect("pencere ikonu yok");
    TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match menu_action(event.id.as_ref()) {
            Some(TrayAction::Show) => show_main(app),
            // Hızlı eylemler yeni bir hat değildir: ön yüz mevcut pano/kaydetme
            // ve paused hattını dinler (bkz. TrayActions).
            Some(TrayAction::SaveClipboard) => {
                let _ = app.emit("jv-tray-clipboard-save", ());
            }
            Some(TrayAction::PauseDownloads) => {
                let _ = app.emit("jv-tray-pause-downloads", ());
            }
            Some(TrayAction::Quit) => app.exit(0),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Ana pencereyi öne getirir. Tepsi tıklaması, tek örnek kilidi ve **tarayıcıdan
/// devralınan indirme** buradan geçer.
///
/// Neden `set_focus` tek başına yetmez: Windows ön planı kısıtlar — son girdiyi
/// almayan bir süreç `SetForegroundWindow` ile öne geçemez, yalnız görev
/// çubuğunda yanar. Tarayıcıdan gelen istekte girdi Chrome'da olduğu için tam
/// olarak o durumdayız. Pencere kısa süreliğine "her zaman üstte" yapılıp geri
/// alınır; bu kısıtı aşar ve kalıcı bir davranış değişikliği bırakmaz.
pub(crate) fn raise_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        if let Some(w) = handle.get_webview_window("main") {
            let _ = w.set_always_on_top(false);
        }
    });
}

fn show_main(app: &tauri::AppHandle) {
    raise_main_window(app);
}

/// Ön yüzden çağrılabilir: arka plan bildirimine tıklanınca pencereyi öne
/// getirir (tep side gizliyken `setFocus` tek başına Windows ön plan kısıtına
/// takılır; `raise_main_window` kısa süreli always-on-top ile bunu aşar).
#[tauri::command]
pub fn show_main_window(app: tauri::AppHandle) {
    raise_main_window(&app);
}

/// Pencere [X] ile kapatılınca gizlensin mi? Telefon erişimi açıkken pencere
/// kapatılsa bile uygulama tepside çalışmaya devam eder: telefon sunucusu
/// pencere olmadan da ayakta kalmalıdır (kapatma tercihinden bağımsız).
pub(crate) fn should_hide_on_close(close_is_quit: bool, phone_enabled: bool) -> bool {
    phone_enabled || !close_is_quit
}

pub fn on_window_close(app: &tauri::AppHandle, window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if !should_hide_on_close(
            crate::settings::close_is_quit(app),
            crate::phone::is_enabled(app),
        ) {
            return; // kapatmaya izin ver — uygulama tamamen çıkar
        }
        let _ = window.hide();
        api.prevent_close();
    }
}

#[cfg(test)]
mod tests {
    use super::{menu_action, should_hide_on_close, TrayAction};

    #[test]
    fn maps_menu_ids_to_actions() {
        assert_eq!(menu_action("show"), Some(TrayAction::Show));
        assert_eq!(menu_action("clipboard-save"), Some(TrayAction::SaveClipboard));
        assert_eq!(menu_action("pause-downloads"), Some(TrayAction::PauseDownloads));
        assert_eq!(menu_action("quit"), Some(TrayAction::Quit));
        assert_eq!(menu_action("bilinmeyen"), None);
    }

    #[test]
    fn phone_access_keeps_app_in_tray_even_when_close_is_quit() {
        assert!(should_hide_on_close(true, true));
        assert!(should_hide_on_close(false, false));
        assert!(!should_hide_on_close(true, false));
    }
}
