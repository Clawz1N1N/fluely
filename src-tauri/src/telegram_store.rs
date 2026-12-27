//! Credential access for native Telegram clients. No plaintext fallback.
use tauri::{AppHandle, WebviewWindow};
#[cfg(mobile)]
use tauri_plugin_keychain::{KeychainExt, KeychainRequest};

pub fn settings_window(window: &WebviewWindow) -> bool {
    window.label() == if cfg!(mobile) { "main" } else { "dashboard" }
}
pub fn read(_app: &AppHandle, key: String) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        tauri_plugin_keychain::read_item(key)
    }
    #[cfg(mobile)]
    {
        _app.get_item()
            .get_item(KeychainRequest {
                key: Some(key),
                password: None,
            })
            .map(|v| v.password)
            .map_err(|_| "store".into())
    }
}
pub fn save(_app: &AppHandle, key: String, password: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        tauri_plugin_keychain::save_item(key, password)
    }
    #[cfg(mobile)]
    {
        _app.save_item()
            .save_item(KeychainRequest {
                key: Some(key),
                password: Some(password),
            })
            .map(|_| ())
            .map_err(|_| "store".into())
    }
}
pub fn remove(_app: &AppHandle, key: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        tauri_plugin_keychain::remove_item(key)
    }
    #[cfg(mobile)]
    {
        _app.remove_item()
            .remove_item(KeychainRequest {
                key: Some(key),
                password: None,
            })
            .map(|_| ())
            .map_err(|_| "store".into())
    }
}
