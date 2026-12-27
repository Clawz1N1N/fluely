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
            && (self.monitor == "primary"
                || self
                    .monitor
                    .parse::<u32>()
                    .is_ok_and(|id| id.to_string() == self.monitor))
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

#[derive(Clone, Deserialize, Serialize)]
pub struct ScreenHud {
    main: String,
    side: String,
    figure: Option<(String, String)>,
}

#[derive(Default)]
pub struct ScreenMarksState {
    marks: Mutex<HashMap<String, Vec<ScreenMark>>>,
    hud: Mutex<Option<(String, ScreenHud)>>,
    updates: tokio::sync::Mutex<()>,
}

impl ScreenMarksState {
    fn hud_label(&self) -> Option<String> {
        self.hud
            .lock()
            .ok()?
            .as_ref()
            .map(|(label, _)| label.clone())
    }
}

pub fn has_marks<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    if !label.starts_with("screen-marks-") {
        return false;
    }
    let state = app.state::<ScreenMarksState>();
    state.hud_label().as_deref() == Some(label)
        || state
            .marks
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
        .marks
        .lock()
        .map_err(|e| e.to_string())?
        .get(window.label())
        .cloned()
        .unwrap_or_default())
}

#[tauri::command]
pub fn get_screen_hud(app: AppHandle, window: WebviewWindow) -> Result<Option<ScreenHud>, String> {
    let state = app.state::<ScreenMarksState>();
    let current = state.hud.lock().map_err(|e| e.to_string())?;
    Ok(current
        .as_ref()
        .filter(|(label, _)| label == window.label())
        .map(|(_, hud)| hud.clone()))
}

async fn displays() -> Result<Vec<Display>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        xcap::Monitor::all()
            .map(|mut monitors| {
                monitors.sort_by_key(|monitor| !monitor.is_primary());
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
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn set_screen_hud(
    app: AppHandle,
    window: WebviewWindow,
    hud: Option<ScreenHud>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can update on-screen answers".into());
    }
    let state = app.state::<ScreenMarksState>();
    let _serial = state.updates.lock().await;
    let previous = state.hud_label();
    if hud.is_some() {
        crate::sleep::ensure_awake(&app)?;
    }
    // The first token creates the overlay. Later deltas reuse its WebView and geometry.
    let label = if let Some(label) = previous
        .as_ref()
        .filter(|id| app.get_webview_window(id).is_some())
    {
        label.clone()
    } else if hud.is_some() {
        let displays = displays().await?;
        let label = displays.first().ok_or("No primary display")?.0.clone();
        let mut grouped = state.marks.lock().map_err(|e| e.to_string())?.clone();
        grouped.entry(label.clone()).or_default();
        dispatch(&app, grouped, displays).await?;
        label
    } else {
        return Ok(());
    };
    if hud.is_some() {
        crate::sleep::ensure_awake(&app)?;
    }
    *state.hud.lock().map_err(|e| e.to_string())? = hud.clone().map(|h| (label.clone(), h));
    app.emit_to(label.as_str(), "fluely-screen-hud", &hud)
        .map_err(|e| e.to_string())?;
    if hud.is_none() && !has_marks(&app, &label) {
        if let Some(overlay) = app.get_webview_window(&label) {
            overlay.destroy().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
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
    let state = app.state::<ScreenMarksState>();
    let _serial = state.updates.lock().await;
    if !marks.is_empty() {
        crate::sleep::ensure_awake(&app)?;
    }
    let displays = if marks.is_empty() {
        Vec::new()
    } else {
        displays().await?
    };
    let primary = displays.first().map(|d| d.0.as_str()).unwrap_or_default();
    let grouped = marks.into_iter().fold(
        HashMap::<String, Vec<ScreenMark>>::new(),
        |mut by_monitor, mark| {
            by_monitor
                .entry(if mark.monitor == "primary" {
                    primary.to_owned()
                } else {
                    format!("screen-marks-{}", mark.monitor)
                })
                .or_default()
                .push(mark);
            by_monitor
        },
    );
    dispatch(&app, grouped, displays).await
}

async fn dispatch(
    app: &AppHandle,
    grouped: HashMap<String, Vec<ScreenMark>>,
    displays: Vec<Display>,
) -> Result<(), String> {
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
    *state.marks.lock().map_err(|err| err.to_string())? = grouped
        .iter()
        .filter(|(_, marks)| !marks.is_empty())
        .map(|(label, marks)| (label.clone(), marks.clone()))
        .collect();
    let hud = state.hud_label();
    for (label, window) in app.webview_windows() {
        if label.starts_with("screen-marks-") && !grouped.contains_key(&label) {
            if hud.as_ref() == Some(&label) {
                app.emit_to(
                    label.as_str(),
                    "fluely-screen-marks",
                    Vec::<ScreenMark>::new(),
                )
                .map_err(|e| e.to_string())?;
            } else {
                window.destroy().map_err(|err| err.to_string())?;
            }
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
