mod collect;
mod convert;
mod conversion;
mod download;
mod dupes;
mod gif;
mod health;
mod merge;
mod pairing;
mod paths;
mod phone;
mod preview;
mod preview_media;
mod settings;
mod silence;
mod tray;
mod update;
mod whisper;
mod ai;
mod analyze;
mod backup;
mod components;
mod component_download;
mod turbo_download;
mod sync;
mod scraper;
mod hardware;
mod similarity;
mod storage;

use tauri::Manager;
use tauri_plugin_window_state::StateFlags;

fn window_state_flags() -> StateFlags {
    // Görünürlük geri yüklenmez: `--autostart` ile gizli başlayan pencere
    // sonraki açılışta kendiliğinden görünmemeli.
    StateFlags::all() - StateFlags::VISIBLE
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_sql::Builder::default().build())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
      // İkinci çalıştırma: mevcut pencereyi öne getir, yeni süreç açılmasın.
      tray::raise_main_window(app);
    }))
    // Windows açılışında `--autostart` ile başlar; setup penceresi gizler.
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      Some(vec!["--autostart"]),
    ))
    .plugin(
      tauri_plugin_window_state::Builder::default()
        .with_state_flags(window_state_flags())
        .build(),
    )
    .manage(conversion::ConversionState::default())
    .invoke_handler(tauri::generate_handler![
      preview::fetch_preview,
      preview_media::media_probe,
      preview_media::media_probe_cleanup,
      preview_media::preview_media_read_text,
      pairing::get_pairing_token,
      pairing::regenerate_pairing_token,
      pairing::extension_info,
      phone::phone_access_status,
      phone::phone_access_set_enabled,
      phone::phone_access_pair_info,
      phone::phone_access_pair_status,
      phone::phone_access_devices,
      phone::phone_access_rename_device,
      phone::phone_access_revoke,
      phone::phone_outbox_state,
      phone::phone_outbox_send,
      settings::get_download_dir,
      tray::show_main_window,
      update::check_latest_release,
      similarity::dedupe_candidates,
      storage::scan_storage,
    settings::app_data_path,
    backup::database_path,
    backup::backups_path,
    backup::list_backups,
    backup::delete_backup,
    backup::restore_backup,
    backup::reset_database,
    components::components_status,
    components::components_path,
    component_download::component_download,
    component_download::component_cancel,
    component_download::component_download_probe,
      settings::set_download_dir,
      settings::write_text_file,
      settings::export_backup,
      settings::get_close_behavior,
      settings::set_close_behavior,
      settings::get_launch_at_startup,
      settings::set_launch_at_startup,
      settings::get_download_settings,
      settings::set_download_settings,
      settings::unique_path,
      download::download_media,
      download::cancel_media_download,
      download::list_formats,
      convert::convert_media,
      conversion::convert_file,
      conversion::media_job_cancel,
      conversion::conversion_pdf_tool,
      conversion::conversion_inspect,
      conversion::conversion_scan_dir,
      merge::merge_media,
      gif::make_gif,
      silence::trim_silence,
      whisper::whisper_status,
      whisper::download_model,
      whisper::download_whisper_engine,
      whisper::transcribe,
      whisper::embed_subtitle,
      whisper::extract_subtitle,
      health::health_check,
      dupes::scan_files,
      dupes::delete_file,
      dupes::scan_dir,
      ai::ai_status,
      ai::ai_save_config,
      ai::ai_stop_server,
      ai::ai_download_engine,
      ai::ai_download_model,
      ai::ai_embed,
      ai::ai_chat_stream,
      ai::ai_chat_cancel,
      ai::ai_suggest_tags,
      ai::ai_summarize,
      ai::ai_warmup,
      ai::ai_categorize_and_tag,
      ai::ai_categorize_batch,
      analyze::analyze_media,
      turbo_download::turbo_probe_url,
      turbo_download::turbo_start_download,
      turbo_download::turbo_pause_download,
      turbo_download::turbo_cancel_download,
      sync::sync_get_config,
      sync::sync_save_config,
      sync::sync_check_browser,
      sync::sync_scan_platform,
      sync::sync_has_cookies_file,
      sync::sync_upload_cookies,
      sync::sync_clear_cookies_file,
      scraper::scrape_item_content,
      scraper::cache_article_images,
      scraper::cache_thumbnail
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      tray::setup_tray(app.handle())?;
      // Autostart ile açıldıysa pencere görünmesin; uygulama çekmecede bekler.
      if std::env::args().any(|a| a == "--autostart") {
        if let Some(window) = app.get_webview_window("main") {
          let _ = window.hide();
        }
      }
      // İndirme motoru: önceki oturumdan sızmış kuyruk kapısı/kontrol kayıtları
      // temizlenir, sonra ayarlardan hız sınırı + eşzamanlılık uygulanır.
      turbo_download::reset_runtime_state();
      settings::apply_download_settings(app.handle());
      /*
       * Varlık protokolü kapsamı: statik kökler dar tutuldu (Faz 9), ama İNDİRME
       * KLASÖRÜ kullanıcı tarafından herhangi bir sürücüde seçilebilir — statik
       * kapsamla ifade edilemez. Çalışma zamanında eklenmezse seçilen klasördeki
       * medya önizlemesi sessizce kırılır (log'da "asset protocol not configured
       * to allow the path" olarak görülür). Bu yüzden burada ve klasör
       * değiştiğinde eklenir.
       */
      if let Ok(dir) = settings::get_download_dir(app.handle().clone()) {
        let _ = app.asset_protocol_scope().allow_directory(&dir, true);
      }
      // Önceki süreçten kalan parçalı yükleme artıkları (oturumlar bellekte).
      phone::cleanup_orphan_parts(app.handle());
      tauri::async_runtime::spawn(collect::run_bridge(app.handle().clone()));
      // Telefon işlerinin ilerlemesi DB'ye bu dinleyiciden yazılır (masaüstü
      // İndirme Yöneticisi kapalıyken de telefon listesi canlı kalır).
      phone::start_listeners(app.handle().clone());
      ai::start_watchdog(app.handle().clone());
      ai::warmup_ai_on_startup(app.handle().clone());
      Ok(())
    })
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::Destroyed = event {
        ai::cleanup_ai_servers();
      }
      tray::on_window_close(window.app_handle(), window, event)
    })
    .build(tauri::generate_context!())
    .expect("error while running tauri application")
    .run(|_app, event| {
      // Çıkışta AI çocuk süreçleri öldürülür. `Destroyed` olayı her kapanışta
      // gelmiyor (trayden çıkış, zorla sonlandırma); temizlenmeyen llama-server
      // süreçleri bir sonraki açılışta RAM/VRAM'i ikinci kez tüketiyordu.
      if let tauri::RunEvent::Exit = event {
        ai::cleanup_ai_servers();
      }
    });
}

#[cfg(test)]
mod tests {
    use super::window_state_flags;
    use tauri_plugin_window_state::StateFlags;

    #[test]
    fn restores_size_position_and_maximize_but_not_visibility() {
        let flags = window_state_flags();
        assert!(flags.contains(StateFlags::SIZE), "boyut korunmalı");
        assert!(flags.contains(StateFlags::POSITION), "konum korunmalı");
        assert!(flags.contains(StateFlags::MAXIMIZED), "maximize korunmalı");
        assert!(
            !flags.contains(StateFlags::VISIBLE),
            "görünürlük geri yüklenmemeli: autostart gizli açılışı ezilmemeli"
        );
    }
}
