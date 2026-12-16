//! Click-through display of validated annotations owned by the Fluely service.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Runtime, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

#[derive(Clone, Deserialize, Serialize)]
pub struct ScreenMark {
    id: String,
    monitor: String,
    kind: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    text: Option<String>,
    points: Option<Vec<(u32, u32)>>,
}

impl ScreenMark {
    fn valid(&self) -> bool {
        (1..=40).contains(&self.id.len())
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            && self
                .monitor
                .parse::<u32>()
                .is_ok_and(|id| id.to_string() == self.monitor)
            && self.width > 0
            && self.height > 0
            && self.x.saturating_add(self.width) <= 1000
            && self.y.saturating_add(self.height) <= 1000
            && matches!(
                self.kind.as_str(),
                "note" | "box" | "ellipse" | "line" | "arrow" | "path"
            )
            && (self.kind != "path" || self.points.is_some())
            && self.points.as_ref().is_none_or(|points| {
                (2..=64).contains(&points.len())
                    && points.iter().all(|(x, y)| *x <= 1000 && *y <= 1000)
            })
            && self.text.as_ref().is_none_or(|text| text.len() <= 10_000)
            && (self.kind != "note"
                || self
                    .text
                    .as_ref()
                    .is_some_and(|text| !text.trim().is_empty()))
    }
}

#[derive(Default)]
pub struct ScreenMarksState(Mutex<HashMap<String, Vec<ScreenMark>>>);

pub fn has_marks<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    label.starts_with("screen-marks-")
        && app
            .state::<ScreenMarksState>()
            .0
            .lock()
            .is_ok_and(|marks| marks.contains_key(label))
}

#[tauri::command]
pub fn get_screen_marks(app: AppHandle, window: WebviewWindow) -> Result<Vec<ScreenMark>, String> {
    if !window.label().starts_with("screen-marks-") {
        return Err("Only a screen annotation window can read its marks".into());
    }
    Ok(app
        .state::<ScreenMarksState>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .get(window.label())
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
pub async fn set_screen_marks(
    app: AppHandle,
    window: WebviewWindow,
    marks: Vec<ScreenMark>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can update screen annotations".into());
    }
    if marks.len() > 32 || marks.iter().any(|mark| !mark.valid()) {
        return Err("Invalid screen annotations".into());
    }
    if !marks.is_empty() {
        crate::sleep::ensure_awake(&app)?;
    }
    let displays = if marks.is_empty() {
        Vec::new()
    } else {
        tauri::async_runtime::spawn_blocking(|| {
            xcap::Monitor::all()
                .map(|monitors| {
                    monitors
                        .into_iter()
                        .map(|monitor| {
                            (
                                format!("screen-marks-{}", monitor.id()),
                                (monitor.x(), monitor.y(), monitor.width(), monitor.height()),
                            )
                        })
                        .collect::<Vec<_>>()
                })
                .map_err(|err| err.to_string())
        })
        .await
        .map_err(|err| err.to_string())??
    };
    let grouped = marks.into_iter().fold(
        HashMap::<String, Vec<ScreenMark>>::new(),
        |mut by_monitor, mark| {
            by_monitor
                .entry(format!("screen-marks-{}", mark.monitor))
                .or_default()
                .push(mark);
            by_monitor
        },
    );
    let (done, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = done.send(present(&handle, grouped, displays));
    })
    .map_err(|err| err.to_string())?;
    receive.await.map_err(|err| err.to_string())?
}

type Display = (String, (i32, i32, u32, u32));

fn present(
    app: &AppHandle,
    mut grouped: HashMap<String, Vec<ScreenMark>>,
    displays: Vec<Display>,
) -> Result<(), String> {
    if !grouped.is_empty() {
        crate::sleep::ensure_awake(app)?;
    }
    grouped.retain(|label, _| displays.iter().any(|(display, _)| display == label));
    let state = app.state::<ScreenMarksState>();
    *state.0.lock().map_err(|err| err.to_string())? = grouped.clone();
    for (label, window) in app.webview_windows() {
        if label.starts_with("screen-marks-") && !grouped.contains_key(&label) {
            window.destroy().map_err(|err| err.to_string())?;
        }
    }
    for (label, (x, y, width, height)) in displays {
        let Some(marks) = grouped.get(&label) else {
            continue;
        };
        let overlay = if let Some(window) = app.get_webview_window(&label) {
            window
        } else {
            let builder =
                WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
                    .title("Fluely")
                    .transparent(true)
                    .decorations(false)
                    .always_on_top(true)
                    .content_protected(true)
                    .skip_taskbar(true)
                    .shadow(false)
                    .resizable(false)
                    .visible(false)
                    .focused(false)
                    .focusable(false);
            let builder = if let Some(directory) = crate::app_paths::webview_dir()? {
                builder.data_directory(directory)
            } else {
                builder
            };
            builder.build().map_err(|err| err.to_string())?
        };
        overlay
            .set_position(PhysicalPosition::new(x, y))
            .map_err(|err| err.to_string())?;
        overlay
            .set_size(PhysicalSize::new(width, height))
            .map_err(|err| err.to_string())?;
        if let Err(error) = crate::shell::apply_window_policy(app, &label) {
            let _ = overlay.destroy();
            return Err(error);
        }
        app.emit_to(label.as_str(), "fluely-screen-marks", marks)
            .map_err(|err| err.to_string())?;
        if !crate::shell::shell_hidden(app) {
            overlay.show().map_err(|err| err.to_string())?;
        }
    }
    Ok(())
}
