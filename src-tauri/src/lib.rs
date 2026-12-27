// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[cfg(desktop)]
mod capture;
mod app_paths;
mod live;
#[cfg(desktop)]
mod startup;
mod db;
mod chat_sessions;
mod document_files;
#[cfg(desktop)]
mod shortcuts;
#[cfg(desktop)]
mod shell;
#[cfg(desktop)]
mod overlay_layout;
mod shell_store;
#[cfg(desktop)]
mod continuous;
#[cfg(desktop)]
mod screen_marks;
#[cfg(desktop)]
mod subscription;
mod telegram;
mod telegram_saved;
mod telegram_store;
#[cfg(desktop)]
mod vision;
#[cfg(desktop)]
mod sleep;
#[cfg(desktop)]
mod ui_automation;
mod providers;
mod chat_preferences;
#[cfg(desktop)]
mod repository_link;
mod structured;
mod structured_core;
#[cfg(desktop)]
mod tts;
#[cfg(desktop)]
mod stt;
#[cfg(desktop)]
mod local_engines;
#[cfg(desktop)]
pub use local_engines::gguf_asr_worker_mode;
#[cfg(desktop)]
mod microphone;
#[cfg(desktop)]
mod audio_levels;
#[cfg(desktop)]
mod audio_segment;
#[cfg(desktop)]
mod app_icon;
#[cfg(desktop)]
mod file_picker;
#[cfg(desktop)]
mod identity;
mod locale;
#[cfg(desktop)]
mod window;
#[cfg(desktop)]
use std::sync::{Arc, Mutex};
#[cfg(desktop)]
use tauri::Manager;
#[cfg(desktop)]
use tokio::task::JoinHandle;
#[cfg(desktop)]
mod speaker;
#[cfg(desktop)]
use capture::CaptureState;
#[cfg(desktop)]
use speaker::VadConfig;

#[cfg(desktop)]
#[derive(Default)]
pub struct AudioState {
    stream_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    vad_config: Arc<Mutex<VadConfig>>,
    is_capturing: Arc<Mutex<bool>>,
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(desktop)]
fn shortcut_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};

                            let action_id = {
                                let state = app.state::<shortcuts::RegisteredShortcuts>();
                                let registered = match state.shortcuts.lock() {
                                    Ok(guard) => guard,
                                    Err(poisoned) => {
                                        eprintln!("Mutex poisoned in handler, recovering...");
                                        poisoned.into_inner()
                                    }
                                };

                                registered.iter().find_map(|(action_id, shortcut_str)| {
                                    if let Ok(s) = shortcut_str.parse::<Shortcut>() {
                                        if &s == shortcut {
                                            return Some(action_id.clone());
                                        }
                                    }
                                    None
                                })
                            };

                            if let Some(action_id) = action_id {
                                match event.state() {
                                    ShortcutState::Pressed => {
                                        if let Some(direction) =
                                            action_id.strip_prefix("move_window_")
                                        {
                                            shortcuts::start_move_window(app, direction);
                                        } else {
                                            eprintln!("Shortcut triggered: {}", action_id);
                                            shortcuts::handle_shortcut_action(app, &action_id);
                                        }
                                    }
                                    ShortcutState::Released => {
                                        if let Some(direction) =
                                            action_id.strip_prefix("move_window_")
                                        {
                                            shortcuts::stop_move_window(app, direction);
                                        }
                                    }
                                }
                            }
                        })
                        .build()
}

#[cfg(desktop)]
fn run_desktop() {
    if let Err(error)=app_paths::configure_process_profile(){startup::report(&error);return;}
    let builder = tauri::Builder::default()
        .plugin(shortcut_plugin())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:pluely.db", db::migrations())
                .build(),
        )
        .manage(live::LiveState::default())
        .manage(AudioState::default())
        .manage(local_engines::LocalEngineState::default())
        .manage(microphone::MicrophoneState::default())
        .manage(audio_segment::SegmentState::default())
        .manage(sleep::SleepState::default())
        .manage(identity::IdentityState::default())
        .manage(app_icon::AppIconState::default())
        .manage(telegram::Relay::default())
        .manage(chat_sessions::ChatSessionsState::default())
        .manage(document_files::DroppedDocumentsState::default())
        .manage(CaptureState::default())
        .manage(shortcuts::WindowVisibility {
            is_hidden: Mutex::new(false),
        })
        .manage(shortcuts::RegisteredShortcuts::default())
        .manage(shortcuts::MoveWindowState::default())
        .manage(shell::ShellState::default())
        .manage(continuous::ContinuousState::default())
        .manage(screen_marks::ScreenMarksState::default())
        .manage(subscription::SubscriptionState::default())
        .manage(vision::VisionState::default())
        .manage(providers::ProvidersState::default())
        .manage(chat_preferences::ChatPreferencesState::default())
        .manage(tts::TtsState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_keychain::init())
        .plugin(tauri_plugin_shell::init()) // Add shell plugin
        .invoke_handler(tauri::generate_handler![
            live::start_live,live::stop_live,live::ask_live,
            locale::get_system_locale,
            app_icon::get_app_icon_status,
            document_files::convert_legacy_document,
            document_files::read_dropped_documents,
            app_icon::save_app_icon,
            app_icon::restore_default_app_icon,
            chat_sessions::create_chat_session,
            chat_sessions::list_chat_sessions,
            chat_sessions::get_chat_session,
            chat_sessions::append_chat_session_event,
            chat_sessions::rename_chat_session,
            chat_sessions::delete_chat_session,
            chat_sessions::read_chat_media,
            repository_link::open_repository,
            local_engines::get_local_engine_configs,
            local_engines::transcribe_gguf_asr_audio,
            stt::list_system_stt_languages,
            sleep::get_sleep_settings,
            sleep::save_sleep_settings,
            sleep::set_sleep_mode,
            sleep::list_alarm_outputs,
            sleep::play_sleep_alarm,
            sleep::test_sleep_alarm,
            sleep::stop_sleep_alarm,
            sleep::pick_sleep_track,
            local_engines::save_local_engine_config,
            local_engines::get_local_engine_status,
            local_engines::start_local_engine,
            local_engines::stop_local_engine,
            local_engines::restart_local_engine,
            local_engines::test_local_engine,
            local_engines::install_local_engine,
            local_engines::install_recommended_local_model,
            local_engines::catalog::install_catalog_model,
            local_engines::catalog::cancel_catalog_download,
            microphone::list_microphone_devices,
            microphone::get_microphone_status,
            microphone::start_microphone,
            audio_segment::flush_audio_segment,
            continuous::discard_capture_channel,
            subscription::subscription_models,
            subscription::subscription_limits,
            microphone::stop_microphone,
            file_picker::pick_local_engine_file,
            identity::get_identity_status,
            identity::save_identity_config,
            identity::restart_identity,
            get_app_version,
            window::set_window_height,
            window::open_dashboard,
            window::open_dashboard_page,
            window::toggle_dashboard,
            window::move_window,
            capture::capture_to_base64,
            capture::start_screen_capture,
            capture::capture_selected_area,
            capture::close_overlay_window,
            shortcuts::check_shortcuts_registered,
            shortcuts::get_registered_shortcuts,
            shortcuts::update_shortcuts,
            shortcuts::validate_shortcut_key,
            shortcuts::set_app_icon_visibility,
            shortcuts::set_always_on_top,
            shortcuts::exit_app,
            speaker::start_system_audio_capture,
            speaker::stop_system_audio_capture,
            speaker::manual_stop_continuous,
            speaker::check_system_audio_access,
            speaker::request_system_audio_access,
            speaker::get_vad_config,
            speaker::update_vad_config,
            speaker::get_capture_status,
            speaker::get_audio_sample_rate,
            shell::get_window_display_affinity,
            shell::move_shell_window,
            shell::set_ui_mode,
            shell::get_ui_mode,
            shell::set_shimmer,
            shell::set_shimmer_speed,
            shell::set_answer_opacity,
            shell::set_shell_opacity,
            shell::set_shell_appearance,
            shell::get_answer_interaction,
            shell::toggle_answer_interaction_window,
            shell::reset_shell_layout,
            shell::find_shell_buttons,
            shell::get_shell_settings,
            shell::get_layout_monitors,
            shell::set_custom_layout,
            shell::set_status_visibility,
            shell::toggle_all_windows,
            shell::toggle_answer_window,
            shell::show_answer_window,
            shell::present_answer_window,
            shell::close_answer_window,
            shell::set_answer_editing,
            shell::answer_ask,
            continuous::get_capture_settings,
            continuous::update_capture_settings,
            continuous::continuous_add_question,
            continuous::continuous_add_transcript,
            continuous::continuous_add_audio,
            continuous::start_continuous,
            continuous::stage_screen_frame,
            continuous::schedule_capture_tick,
            continuous::stop_continuous,
            continuous::continuous_request_done,
            continuous::capture_now,
            continuous::capture_for_answer,
            continuous::send_audio_context,
            continuous::send_screen_context,
            screen_marks::set_screen_marks,
            screen_marks::get_screen_hud,
            screen_marks::set_screen_hud,
            screen_marks::get_screen_marks,
            subscription::chatgpt_subscription_status,
            subscription::sign_in_chatgpt_subscription,
            subscription::ask_chatgpt_subscription,
            subscription::google_subscription_status,
            subscription::ask_google_subscription,
            subscription::warm_subscription,
            subscription::cancel_subscription,
            telegram::telegram_destination,
            telegram::telegram_configure,
            telegram::telegram_send,
            telegram::telegram_pair_start,
            telegram::telegram_pair_check,
            telegram::telegram_mirror_status,
            telegram::telegram_mirror_active,
            telegram::telegram_set_mirror,
            telegram_saved::telegram_saved_status,
            telegram_saved::telegram_saved_login,
            telegram_saved::telegram_saved_code,
            telegram_saved::telegram_saved_password,
            telegram_saved::telegram_saved_logout,
            continuous::flush_continuous,
            continuous::continuous_set_audio_pending,
            vision::get_vision_settings,
            vision::update_vision_settings,
            vision::build_screen_context,
            providers::list_providers,
            providers::upsert_provider,
            providers::save_provider_models,
            providers::remove_provider,
            providers::pick_provider,
            providers::report_provider_result,
            providers::reserve_provider_tokens,
            chat_preferences::get_chat_preferences,
            chat_preferences::update_chat_preferences,
            chat_preferences::migrate_chat_preferences,
            providers::set_global_daily_limit,
            providers::set_global_limits,
            providers::get_global_limits,
            providers::set_neutral_mode,
            providers::get_providers_status,
            structured::parse_structured,
            tts::get_tts_settings,
            tts::update_tts_settings,
            tts::set_tts_enabled,
            tts::synthesize_piper,
            stt::transcribe_system_audio,
            speaker::get_input_devices,
            speaker::get_output_devices,
        ])
        .setup(|app| {
            // A portable profile also isolates WebView2/localStorage. The main
            // window is created manually because WindowConfig has no data-dir.
            if let Some(directory) = app_paths::webview_dir()? {
                let config = app.config().app.windows.iter().find(|window| window.label == "main")
                    .ok_or("Main window config unavailable")?.clone();
                tauri::WebviewWindowBuilder::from_config(app, &config)?.data_directory(directory).build()?;
            }
            // Keep the legacy webview hidden until it becomes the service host.
            window::setup_service_window(app)?;
            providers::initialize(app.handle())?;
            let app_handle = app.handle();
            if app_handle.get_webview_window("dashboard").is_none() {
                if let Err(e) = window::create_dashboard_window(app_handle) {
                    eprintln!("Failed to pre-create dashboard window on startup: {}", e);
                }
            }

            #[cfg(desktop)]
            {
                use tauri_plugin_autostart::MacosLauncher;

                #[allow(deprecated, unexpected_cfgs)]
                if let Err(e) = app.handle().plugin(tauri_plugin_autostart::init(
                    MacosLauncher::LaunchAgent,
                    Some(vec![]),
                )) {
                    eprintln!("Failed to initialize autostart plugin: {}", e);
                }
            }

            // Build the custom overlay shell windows.
            if let Err(e) = shell::init_shell(app.handle()) {
                return Err(format!("Failed to initialize shell windows: {e}").into());
            }
            app_icon::apply_windows(app.handle())?;
            if let Err(e) = shortcuts::setup_global_shortcuts(app.handle()) {
                eprintln!("Failed to setup global shortcuts: {}", e);
            }
            Ok(())
        });

    // Add macOS-specific permissions plugin
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_macos_permissions::init());

    let mut context = tauri::generate_context!();
    match identity::bootstrap(&context.config().identifier){
        Ok(true)=>return,
        Ok(false)=>{},
        Err(error)=>eprintln!("Fluely executable alias: {error}"),
    }
    let webview_directory=match app_paths::webview_dir(){Ok(directory)=>directory,Err(error)=>{startup::report(&error);return;}};
    if webview_directory.is_some() {
        for window in &mut context.config_mut().app.windows { if window.label == "main" { window.create = false; } }
    }
    let application=match builder.build(context){Ok(app)=>app,Err(error)=>{startup::report(&error.to_string());return;}};
    application.run(|app,event|{
        if matches!(event,tauri::RunEvent::Exit){
            app.state::<sleep::SleepState>().shutdown();
            app.state::<microphone::MicrophoneState>().shutdown();
            app.state::<local_engines::LocalEngineState>().shutdown();
        }
    });
}

#[cfg(target_os = "android")]
mod mobile_runtime;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)] run_desktop();
    #[cfg(target_os = "android")] mobile_runtime::run();
}
