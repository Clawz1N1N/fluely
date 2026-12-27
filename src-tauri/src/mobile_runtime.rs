//! Source Android entry path. Desktop hooks are deliberately excluded.

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fluely_mobile::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_keychain::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:pluely.db", crate::db::migrations())
                .build(),
        )
        .manage(crate::live::LiveState::default())
        .manage(crate::providers::ProvidersState::default())
        .manage(crate::chat_preferences::ChatPreferencesState::default())
        .manage(crate::telegram::Relay::default())
        .manage(crate::chat_sessions::ChatSessionsState::default())
        .invoke_handler(tauri::generate_handler![
            crate::live::start_live,
            crate::live::stop_live,
            crate::live::ask_live,
            crate::telegram::telegram_destination,
            crate::telegram::telegram_configure,
            crate::telegram::telegram_send,
            crate::telegram::telegram_pair_start,
            crate::telegram::telegram_pair_check,
            crate::telegram::telegram_mirror_status,
            crate::telegram::telegram_mirror_active,
            crate::telegram::telegram_set_mirror,
            crate::telegram_saved::telegram_saved_status,
            crate::telegram_saved::telegram_saved_login,
            crate::telegram_saved::telegram_saved_code,
            crate::telegram_saved::telegram_saved_password,
            crate::telegram_saved::telegram_saved_logout,
            crate::get_app_version,
            crate::locale::get_system_locale,
            crate::providers::list_providers,
            crate::providers::upsert_provider,
            crate::providers::save_provider_models,
            crate::providers::remove_provider,
            crate::providers::pick_provider,
            crate::providers::report_provider_result,
            crate::providers::reserve_provider_tokens,
            crate::providers::get_providers_status,
            crate::document_files::convert_legacy_document,
            crate::chat_preferences::get_chat_preferences,
            crate::chat_preferences::update_chat_preferences,
            crate::chat_preferences::migrate_chat_preferences,
            crate::structured::parse_structured,
            crate::chat_sessions::create_chat_session,
            crate::chat_sessions::get_chat_session,
            crate::chat_sessions::list_chat_sessions,
            crate::chat_sessions::append_chat_session_event,
            crate::chat_sessions::rename_chat_session,
            crate::chat_sessions::delete_chat_session,
            crate::chat_sessions::read_chat_media
        ])
        .setup(|app| {
            crate::providers::initialize(app.handle()).map_err(std::io::Error::other)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Run Fluely for Android");
}
