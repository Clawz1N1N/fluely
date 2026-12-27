use tauri::{
  plugin::{Builder, TauriPlugin},
  Manager, Runtime,
};

pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

// mod commands;
#[cfg(desktop)]
mod commands;
// Native integrations can access the same store without forwarding tokens to webviews.
#[cfg(desktop)]
pub use commands::{read_item, remove_item, save_item};
#[cfg(mobile)]
#[path = "commands_mobile.rs"]
mod commands;
mod error;
mod models;

pub use error::{Error, Result};

#[cfg(desktop)]
use desktop::Keychain;
#[cfg(mobile)]
use mobile::Keychain;

/// Extensions to [`tauri::App`], [`tauri::AppHandle`] and [`tauri::Window`] to access the Keychain APIs.
pub trait KeychainExt<R: Runtime> {
  fn get_item(&self) -> &Keychain<R>;
  fn save_item(&self) -> &Keychain<R>;
  fn remove_item(&self) -> &Keychain<R>;
}

impl<R: Runtime, T: Manager<R>> crate::KeychainExt<R> for T {
  fn get_item(&self) -> &Keychain<R> {
    self.state::<Keychain<R>>().inner()
  }
  fn save_item(&self) -> &Keychain<R> {
    self.state::<Keychain<R>>().inner()
  }
  fn remove_item(&self) -> &Keychain<R> {
    self.state::<Keychain<R>>().inner()
  }
}

/// Initializes the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
	
	// .invoke_handler(tauri::generate_handler![commands::keychain])
  Builder::new("keychain")
    .invoke_handler(tauri::generate_handler![commands::get_item, commands::save_item, commands::remove_item])
    .setup(|app, api| {
      #[cfg(mobile)]
      let keychain = mobile::init(app, api)?;
      #[cfg(desktop)]
      let keychain = desktop::init(app, api)?;
      app.manage(keychain);
      Ok(())
    })
    .build()
}
