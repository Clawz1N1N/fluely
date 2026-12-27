//! Continuous capture queues context and emits one acknowledged batch to main.
use base64::Engine;
use image::{GenericImageView, ImageEncoder};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use xcap::Monitor;

#[path = "continuous_batch.rs"]
mod batch_core;
use batch_core::{capture_due, BatchQueue, DispatchKind, FrameSamples, RunGeneration};
pub(crate) use batch_core::{MAX_AUDIO_BYTES, MAX_AUDIO_CLIPS};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CaptureSettings {
    pub mode: String,
    pub interval: u64,
    /// "primary", "all", or xcap's numeric monitor ID.
    pub monitor: String,
    pub max_frames: usize,
    pub max_long_side: u32,
    pub jpeg_quality: u8,
    pub dedup_threshold: f32,
    pub max_wait_secs: u64,
    pub microphone: bool,
    pub system_audio: bool,
}

impl Default for CaptureSettings {
    fn default() -> Self {
        Self {
            mode: "interval".into(),
            interval: 5,
            monitor: "primary".into(),
            max_frames: 3,
            max_long_side: 1024,
            jpeg_quality: 70,
            dedup_threshold: 0.05,
            max_wait_secs: 15,
            microphone: true,
            system_audio: true,
        }
    }
}

impl CaptureSettings {
    fn normalized(mut self) -> Result<Self, String> {
        if !matches!(self.mode.as_str(), "manual" | "interval" | "after_speech") {
            return Err(format!("Unknown capture mode: {}", self.mode));
        }
        if !self.dedup_threshold.is_finite() {
            return Err("Dedup threshold must be finite".into());
        }
        self.interval = self.interval.clamp(2, 3600);
        self.max_wait_secs = self.max_wait_secs.clamp(2, 3600);
        self.max_long_side = self.max_long_side.clamp(256, 4096);
        self.jpeg_quality = self.jpeg_quality.clamp(1, 100);
        self.dedup_threshold = self.dedup_threshold.clamp(0.0, 1.0);
        self.max_frames = self.max_frames.clamp(1, 10);
        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Frame {
    pub monitor: String,
    pub jpeg_base64: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct TranscriptSegment {
    pub channel: String,
    pub text: String,
}

#[derive(Serialize)]
struct BatchContext<'a> {
    request_id: u64,
    frames: &'a [Frame],
    transcript: &'a [TranscriptSegment],
    audio: &'a [batch_core::AudioClip],
    questions: &'a [String],
    client_ids: &'a [String],
    // Compatibility for consumers migrating from the single-question payload.
    question: Option<String>,
}

pub struct ContinuousState {
    pub settings: Mutex<CaptureSettings>,
    loaded: AtomicBool,
    run: RunGeneration,
    lifecycle: Mutex<()>,
    capture: Mutex<()>,
    previous: Mutex<HashMap<u32, FrameSamples>>,
    pending: Mutex<BatchQueue<Frame, TranscriptSegment>>,
    tick: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for ContinuousState {
    fn default() -> Self {
        Self {
            settings: Mutex::new(CaptureSettings::default()),
            loaded: AtomicBool::new(false),
            run: RunGeneration::default(),
            lifecycle: Mutex::new(()),
            capture: Mutex::new(()),
            previous: Mutex::new(HashMap::new()),
            pending: Mutex::new(BatchQueue::default()),
            tick: Mutex::new(None),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, String> {
    mutex
        .lock()
        .map_err(|_| "Continuous capture state lock was poisoned".into())
}

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    crate::app_paths::data_dir(app)
        .map(|path| path.join("capture_settings.json"))
        .map_err(|error| format!("Capture settings directory: {error}"))
}

#[tauri::command]
pub fn get_capture_settings(app: AppHandle) -> Result<CaptureSettings, String> {
    let state = app.state::<ContinuousState>();
    let mut settings = lock(&state.settings)?;
    if !state.loaded.load(Ordering::SeqCst) {
        match std::fs::read(settings_path(&app)?) {
            Ok(bytes) => {
                *settings = serde_json::from_slice::<CaptureSettings>(&bytes)
                    .map_err(|error| format!("Load capture settings: {error}"))?
                    .normalized()?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Read capture settings: {error}")),
        }
        crate::audio_segment::set_interval(settings.interval);
        state.loaded.store(true, Ordering::SeqCst);
    }
    Ok(settings.clone())
}

#[tauri::command]
pub fn update_capture_settings(app: AppHandle, settings: CaptureSettings) -> Result<(), String> {
    let settings = settings.normalized()?;
    let state = app.state::<ContinuousState>();
    let mut current = lock(&state.settings)?;
    let bytes = serde_json::to_vec_pretty(&settings)
        .map_err(|error| format!("Serialize capture settings: {error}"))?;
    crate::shell_store::replace_file(&settings_path(&app)?, &bytes)
        .map_err(|error| format!("Save capture settings: {error}"))?;
    crate::audio_segment::set_interval(settings.interval);
    *current = settings;
    drop(current);
    let _=app.emit_to("main","capture-settings-changed",());
    state.loaded.store(true, Ordering::SeqCst);
    Ok(())
}

fn downscale(img: image::DynamicImage, limit: u32) -> image::DynamicImage {
    let (width, height) = img.dimensions();
    let long = width.max(height);
    if long <= limit {
        return img;
    }
    let scale = limit as f32 / long as f32;
    img.resize(
        (width as f32 * scale).max(1.0) as u32,
        (height as f32 * scale).max(1.0) as u32,
        image::imageops::FilterType::Triangle,
    )
}

fn encode_jpeg(img: &image::RgbaImage, quality: u8) -> Result<Vec<u8>, String> {
    let rgb: image::RgbImage = image::buffer::ConvertBuffer::convert(img);
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
        .write_image(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ColorType::Rgb8.into(),
        )
        .map_err(|error| format!("JPEG encode failed: {error}"))?;
    Ok(bytes)
}

/// A live session pins one display, never silently expands to all screens.
pub fn live_frame(app:&AppHandle, monitor:&str) -> Result<String,String> {
    crate::sleep::ensure_awake(app)?;
    let state=app.state::<ContinuousState>();
    let _capture=lock(&state.capture)?;
    let screen=select_monitors(monitor)?.remove(0);
    let image=screen.capture_image().map_err(|e|format!("Screen capture: {e}"))?;
    let image=image::DynamicImage::ImageRgba8(image);
    let rgb=if image.width().max(image.height())>1280 {image.thumbnail(1280,1280).into_rgb8()} else {image.into_rgb8()};
    let mut jpeg=Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg,78)
        .encode_image(&rgb).map_err(|e|e.to_string())?;
    crate::sleep::ensure_awake(app)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(jpeg))
}
pub fn live_monitor(app:&AppHandle)->Result<String,String>{
    let setting=get_capture_settings(app.clone())?.monitor;
    Ok(select_monitors(if setting=="all" {"primary"} else {&setting})?[0].id().to_string())
}

fn select_monitors(setting: &str) -> Result<Vec<Monitor>, String> {
    let all = Monitor::all().map_err(|error| format!("Enumerate monitors: {error}"))?;
    if all.is_empty() {
        return Err("No monitors available".into());
    }
    if setting == "all" {
        return Ok(all);
    }
    let numeric_id = setting
        .strip_prefix("monitor:")
        .unwrap_or(setting)
        .parse::<u32>()
        .ok();
    let selected = all
        .into_iter()
        .find(|monitor| {
            if setting == "primary" {
                monitor.is_primary()
            } else if let Some(id) = numeric_id {
                monitor.id() == id
            } else {
                monitor.name() == setting
            }
        })
        .ok_or_else(|| format!("Selected monitor is unavailable: {setting}"))?;
    Ok(vec![selected])
}

fn generation_is_active(state: &ContinuousState, token: u64) -> bool {
    state.run.is_active(token)
}

fn capture_frames(app: &AppHandle, force: bool, token: Option<u64>) -> Result<(), String> {
    crate::sleep::ensure_awake(app)?;
    let settings = get_capture_settings(app.clone())?;
    let state = app.state::<ContinuousState>();
    let _capture = lock(&state.capture)?;
    crate::sleep::ensure_awake(app)?;
    if token.is_some_and(|token| !generation_is_active(&state, token)) {
        return Ok(());
    }
    let (changed, new_previous) = {
        let mut previous = lock(&state.previous)?;
        read_frames(&settings, force, &mut previous)?
    };
    let _lifecycle = lock(&state.lifecycle)?;
    crate::sleep::ensure_awake(app)?;
    if token.is_some_and(|token| !generation_is_active(&state, token)) {
        return Ok(());
    }
    lock(&state.previous)?.extend(new_previous);
    lock(&state.pending)?.frames(changed, settings.max_frames, Instant::now());
    Ok(())
}

fn read_frames(settings: &CaptureSettings, force: bool, previous: &mut HashMap<u32, FrameSamples>)
    -> Result<(Vec<Frame>, Vec<(u32, FrameSamples)>), String> {
    let monitors = select_monitors(&settings.monitor)?;
    let mut changed = Vec::new();
    let mut new_previous = Vec::new();
    // Remove disconnected monitors so the cache is bounded by attached displays.
    previous.retain(|id, _| monitors.iter().any(|monitor| monitor.id() == *id));
    for monitor in monitors {
        let image = monitor
            .capture_image()
            .map_err(|error| format!("Capture monitor {}: {error}", monitor.id()))?;
        let rgba = downscale(
            image::DynamicImage::ImageRgba8(image),
            settings.max_long_side,
        )
        .into_rgba8();
        let raw = FrameSamples::new(rgba.width(),rgba.height(),rgba.as_raw());
        let differs = previous.get(&monitor.id()).is_none_or(|last| {
            let diff = last.difference(&raw);
            diff > 0.0 && diff >= settings.dedup_threshold
        });
        if force || differs {
            let jpeg = encode_jpeg(&rgba, settings.jpeg_quality)?;
            changed.push(Frame {
                monitor: monitor.id().to_string(),
                jpeg_base64: base64::engine::general_purpose::STANDARD.encode(jpeg),
                width: rgba.width(),
                height: rgba.height(),
            });
            new_previous.push((monitor.id(), raw));
        }
    }
    Ok((changed, new_previous))
}

#[tauri::command]
pub fn continuous_add_question(app: AppHandle, question: String, client_id:Option<String>, images:Option<Vec<String>>) -> Result<(), String> {
    crate::sleep::ensure_awake(&app)?;
    if question.trim().is_empty(){return Err("Question is empty".into());}
    if question.trim().len()>1_572_864{return Err("Question and document text exceed 1.5 MiB".into());}
    if client_id.as_ref().is_some_and(|id|id.len()>128) {return Err("Client ID is too long".into());}
    let settings=get_capture_settings(app.clone())?;
    let mut frames=Vec::new();
    if let Some(images)=images {
        if images.len()>8{return Err("At most 8 image attachments can be sent".into());}
        for encoded in images {
            if encoded.len()>24*1024*1024 {return Err("Attached image exceeds 24 MiB".into());}
            let raw=base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"Invalid image encoding")?;
            let mut reader=image::ImageReader::new(std::io::Cursor::new(raw)).with_guessed_format().map_err(|_|"Invalid attached image")?;
            let mut limits=image::Limits::default();limits.max_image_width=Some(16384);limits.max_image_height=Some(16384);limits.max_alloc=Some(128*1024*1024);reader.limits(limits);
            let image=reader.decode().map_err(|_|"Invalid attached image or image dimensions exceed the decoding limit")?;
            let image=downscale(image,settings.max_long_side).into_rgba8();
            frames.push(Frame{monitor:"attachment".into(),width:image.width(),height:image.height(),
                jpeg_base64:base64::engine::general_purpose::STANDARD.encode(encode_jpeg(&image,settings.jpeg_quality)?)});
        }
    }
    let state = app.state::<ContinuousState>();
    // Keep a fresh scene and the question in one dispatch, even on a static
    // desktop whose cached visual observations have expired. The counted
    // barrier also protects against the periodic capture worker dispatching
    // between frame ingestion and question ingestion.
    struct Barrier<'a>(&'a ContinuousState);
    impl Drop for Barrier<'_>{fn drop(&mut self){if let Ok(mut pending)=self.0.pending.lock(){let _=pending.audio(false);}}}
    let token=state.run.active_token();
    let barrier=if token.is_some(){lock(&state.pending)?.audio(true)?;Some(Barrier(&state))}else{None};
    if let Some(token)=token{capture_frames(&app,true,Some(token))?;}
    {
        let mut pending=lock(&state.pending)?;
        crate::sleep::ensure_awake(&app)?;
        pending.question_with_attachments(question,frames,Instant::now())?;
        if let Some(id)=client_id {pending.client(id);}
    }
    drop(barrier);
    try_send_batch(&app)
}

#[tauri::command]
pub fn continuous_add_transcript(
    app: AppHandle,
    channel: String,
    text: String,
    expected_epoch:Option<String>,
) -> Result<(), String> {
    let epoch=crate::sleep::audio_epoch(&app);
    if expected_epoch.is_some_and(|expected|expected!=epoch.to_string()){return Ok(());}
    if crate::sleep::is_sleeping(&app)&&!matches!(channel.as_str(),"[system]"|"system"){return Ok(());}
    if !matches!(channel.as_str(), "[mic]" | "[system]" | "mic" | "system") {
        return Err(format!("Unknown transcript channel: {channel}"));
    }
    if text.trim().is_empty() {
        return Ok(());
    }
    if text.len() > 32_768 {
        return Err("Transcript segment exceeds 32768 bytes".into());
    }
    let state = app.state::<ContinuousState>();
    let mut pending=lock(&state.pending)?;
    if epoch!=crate::sleep::audio_epoch(&app){return Ok(());}
    pending.transcript(TranscriptSegment { channel, text }, Instant::now());
    Ok(())
}

// Native recording already applies VAD. Check the transport boundaries too,
// including declared lengths, before forwarding any audio to a provider.
pub(crate) fn validate_wav(data: &str) -> Result<(), String> {
    if data.len() > 8_000_000 {
        return Err("Audio clip exceeds 8 MB encoded".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "Invalid audio encoding")?;
    if bytes.len() < 44 || bytes[4..8] != ((bytes.len() - 8) as u32).to_le_bytes() {
        return Err("Invalid WAV length".into());
    }
    let reader = hound::WavReader::new(std::io::Cursor::new(&bytes))
        .map_err(|_| "Invalid WAV header")?;
    let spec = reader.spec();
    let samples = reader.duration();
    if spec.channels != 1 || spec.sample_format != hound::SampleFormat::Int
        || spec.bits_per_sample != 16 || !(8_000..=192_000).contains(&spec.sample_rate)
        || samples == 0 || samples > spec.sample_rate * 60
    {
        return Err("Expected a mono PCM16 WAV of at most 60 seconds".into());
    }
    let pcm = &bytes[reader.into_inner().position() as usize..];
    if pcm.len() != samples as usize * 2 || pcm.iter().all(|byte| *byte == 0) {
        return Err("Invalid or silent WAV recording".into());
    }
    Ok(())
}

#[tauri::command]
pub fn continuous_add_audio(
    app: AppHandle,
    window: tauri::WebviewWindow,
    channel: String,
    data: String,
    expected_epoch: Option<serde_json::Value>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can stage audio".into());
    }
    if !matches!(channel.as_str(), "[mic]" | "[system]") {
        return Err("Invalid audio channel".into());
    }
    crate::sleep::ensure_awake(&app)?;
    let epoch = crate::sleep::audio_epoch(&app);
    if let Some(value) = expected_epoch {
        let expected = value.as_u64().or_else(|| value.as_str()?.parse().ok());
        if expected != Some(epoch) {
            return Err("Audio belongs to an earlier capture session".into());
        }
    }
    validate_wav(&data)?;
    let state = app.state::<ContinuousState>();
    let mut pending = lock(&state.pending)?;
    crate::sleep::ensure_awake(&app)?;
    if epoch != crate::sleep::audio_epoch(&app) {
        return Err("Audio belongs to an earlier capture session".into());
    }
    pending.stage_clip(channel, data, Instant::now())
}

/// Counted STT barrier: each started transcription pairs true with one false.
/// Releasing resumes only an already due batch or a queued explicit question.
#[tauri::command]
pub fn continuous_set_audio_pending(app: AppHandle, pending: bool) -> Result<(), String> {
    let state = app.state::<ContinuousState>();
    lock(&state.pending)?.audio(pending)?;
    if !pending { try_send_batch_inner(&app, false)?; }
    Ok(())
}

#[tauri::command]
pub fn capture_now(app: AppHandle) -> Result<(), String> {
    capture_frames(&app, true, None)?;
    try_send_batch(&app)
}

#[tauri::command]
pub async fn capture_for_answer(app: AppHandle, window: tauri::WebviewWindow) -> Result<Vec<Frame>, String> {
    if window.label() != "main" { return Err("Only the Fluely service can capture screen context".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        crate::sleep::ensure_awake(&app)?;
        let settings = get_capture_settings(app.clone())?;
        let state = app.state::<ContinuousState>();
        let _capture = lock(&state.capture)?;
        let (frames, _) = read_frames(&settings, true, &mut HashMap::new())?;
        crate::sleep::ensure_awake(&app)?;
        Ok(frames)
    }).await.map_err(|err| err.to_string())?
}

#[tauri::command]
pub async fn send_screen_context(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Capture into the queue and select it before a periodic dispatch can take it.
        let state = app.state::<ContinuousState>();
        let settings = get_capture_settings(app.clone())?;
        let _capture = lock(&state.capture)?;
        crate::sleep::ensure_awake(&app)?;
        let (frames, _) = read_frames(&settings, true, &mut HashMap::new())?;
        let _lifecycle = lock(&state.lifecycle)?;
        crate::sleep::ensure_awake(&app)?;
        let mut queue = lock(&state.pending)?;
        queue.force_screen(frames, settings.max_frames, Instant::now());
        drop(queue);
        try_send_batch_inner(&app, false)
    }).await.map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn send_audio_context(app: AppHandle) -> Result<(), String> {
    crate::sleep::ensure_awake(&app)?;
    let state = app.state::<ContinuousState>();
    lock(&state.pending)?.force(DispatchKind::Audio);
    try_send_batch_inner(&app, false)
}

#[tauri::command]
pub fn flush_continuous(app: AppHandle, combined: Option<bool>) -> Result<(), String> {
    if combined == Some(true) { return try_send_batch(&app); }
    let settings = get_capture_settings(app.clone())?;
    let state = app.state::<ContinuousState>();
    // A segmented recording already waited one interval before STT. Never
    // make the transcript wait for another screenshot or a second timer.
    let due = {
        let queue=lock(&state.pending)?;
        queue.has_audio() || queue.max_wait_elapsed(Instant::now(), Duration::from_secs(settings.max_wait_secs))
    };
    try_send_batch_inner(&app, due || crate::sleep::is_sleeping(&app))
}

fn report_loop_error(app: &AppHandle, error: &str) {
    eprintln!("Continuous capture: {error}");
    if let Err(emit_error) = app.emit_to("main", "continuous-error", error) {
        eprintln!("Report continuous capture error: {emit_error}");
    }
}

#[tauri::command]
pub fn start_continuous(app: AppHandle, coordinated: Option<bool>) -> Result<(), String> {
    get_capture_settings(app.clone())?;
    let state = app.state::<ContinuousState>();
    let _lifecycle = lock(&state.lifecycle)?;
    crate::sleep::ensure_awake(&app)?;
    let Some(token) = state.run.start() else {
        return Ok(());
    };
    if coordinated == Some(true) { return Ok(()); }
    let app2 = app.clone();
    if let Err(error) = std::thread::Builder::new()
        .name("continuous-capture".into())
        .spawn(move || {
            let mut last_capture = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(200));
                let state = app2.state::<ContinuousState>();
                if !generation_is_active(&state, token) {
                    break;
                }
                let result = (|| -> Result<(), String> {
                    let settings = get_capture_settings(app2.clone())?;
                    if capture_due(&settings.mode, last_capture.elapsed(), settings.interval) {
                        last_capture = Instant::now();
                        capture_frames(&app2, false, Some(token))?;
                        if settings.mode == "interval" {
                            let _lifecycle = lock(&state.lifecycle)?;
                            if generation_is_active(&state, token) {
                                try_send_batch(&app2)?;
                            }
                        }
                    }
                    let max_wait_elapsed = {
                        let pending = lock(&state.pending)?;
                        pending.max_wait_elapsed(
                            Instant::now(),
                            Duration::from_secs(settings.max_wait_secs),
                        )
                    };
                    if settings.mode == "after_speech" && max_wait_elapsed {
                        let _lifecycle = lock(&state.lifecycle)?;
                        if generation_is_active(&state, token) {
                            try_send_batch(&app2)?;
                        }
                    }
                    Ok(())
                })();
                if let Err(error) = result {
                    report_loop_error(&app2, &error);
                }
            }
        })
    {
        state.run.stop();
        return Err(format!("Start capture thread: {error}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn stage_screen_frame(app: AppHandle, window: tauri::WebviewWindow, force: bool) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the Fluely service can stage a screen frame".into()); }
    let Some(token) = app.state::<ContinuousState>().run.active_token() else { return Ok(()); };
    tauri::async_runtime::spawn_blocking(move || capture_frames(&app, force, Some(token)))
        .await.map_err(|e|e.to_string())?
}

/// Hidden webviews may throttle JS timers. One cancellable native wakeup
/// serves all enabled sources and carries the exact deadline shown by both views.
#[tauri::command]
pub fn schedule_capture_tick(app: AppHandle, window: tauri::WebviewWindow, deadline: Option<u64>) -> Result<(), String> {
    if window.label() != "main" { return Err("Only the Fluely service can schedule capture".into()); }
    let state = app.state::<ContinuousState>();
    let mut tick = lock(&state.tick)?;
    if let Some(old) = tick.take() { old.abort(); }
    if let Some(at) = deadline {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
            .map_err(|e|e.to_string())?.as_millis() as u64;
        let delay = Duration::from_millis(at.saturating_sub(now).min(3_600_000));
        *tick = Some(tauri::async_runtime::spawn(async move {
            tokio::time::sleep(delay).await;
            let _ = window.emit("capture-tick", at);
        }));
    }
    Ok(())
}

#[tauri::command]
pub fn discard_capture_channel(app:AppHandle,channel:String)->Result<(),String>{
    if !matches!(channel.as_str(),"[mic]"|"[system]"|"screen"){return Err("Invalid capture channel".into());}
    let state=app.state::<ContinuousState>();
    lock(&state.pending)?.discard_source(&channel,|item|item.channel!=channel);
    Ok(())
}

#[tauri::command]
pub fn stop_continuous(app: AppHandle) -> Result<(), String> {
    let state = app.state::<ContinuousState>();
    let _lifecycle = lock(&state.lifecycle)?;
    state.run.stop();
    lock(&state.pending)?.discard_source("screen",|_|true);
    // A worker may be waiting for OS capture consent. Never block Stop on it.
    if let Ok(mut previous)=state.previous.try_lock(){previous.clear();}
    Ok(())
}
pub fn discard_pending_context(app:&AppHandle)->Result<Vec<String>,String>{
    let state=app.state::<ContinuousState>();
    // Match capture_frames lock order and wait for the last native capture
    // commit before clearing context. STT barriers and active ACK stay intact.
    let _capture=lock(&state.capture)?;let _lifecycle=lock(&state.lifecycle)?;
    lock(&state.previous)?.clear();
    let result=lock(&state.pending)?.discard_context();Ok(result)
}

pub fn try_send_batch(app: &AppHandle) -> Result<(), String> {
    try_send_batch_inner(app, true)
}

fn try_send_batch_inner(app: &AppHandle, include_automatic: bool) -> Result<(), String> {
    let state = app.state::<ContinuousState>();
    let mut queue = lock(&state.pending)?;
    // A concurrent sleep transition clears the queue while preserving ACKs.
    if queue.has_clips() && crate::sleep::ensure_awake(app).is_err() {
        return Ok(());
    }
    let Some(batch) = queue.dispatch_with_policy(include_automatic) else {
        return Ok(());
    };
    let payload = BatchContext {
        request_id: batch.request_id,
        frames: &batch.frames,
        transcript: &batch.transcript,
        audio: &batch.audio,
        questions: &batch.questions,
        client_ids: &batch.client_ids,
        question: if batch.questions.is_empty() {
            None
        } else {
            Some(batch.questions.join("\n\n"))
        },
    };
    if let Err(error) = app.emit_to("main", "continuous-batch", &payload) {
        queue.restore(batch, Instant::now());
        return Err(format!("Deliver continuous batch to main: {error}"));
    }
    Ok(())
}

#[tauri::command]
pub fn continuous_request_done(app: AppHandle, request_id: u64) -> Result<(), String> {
    let state = app.state::<ContinuousState>();
    lock(&state.pending)?.acknowledge(request_id)?;
    try_send_batch_inner(&app, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_native_voice_and_reject_corrupt_or_silent_audio() {
        let wave = |samples: &[f32]| crate::speaker::samples_to_wav_b64(16_000, samples).unwrap();
        let valid = wave(&[0.2; 1600]);
        assert!(validate_wav(&valid).is_ok());
        assert!(validate_wav(&wave(&[0.0; 1600])).is_err());
        assert!(validate_wav("%%%").is_err());
        assert!(validate_wav(&valid[..valid.len() - 4]).is_err());
        let codec = base64::engine::general_purpose::STANDARD;
        let mut truncated = codec.decode(&valid).unwrap();
        truncated.truncate(truncated.len() - 4);
        let riff = ((truncated.len() - 8) as u32).to_le_bytes();
        truncated[4..8].copy_from_slice(&riff);
        assert!(validate_wav(&codec.encode(truncated)).is_err());
    }

    #[test]
    fn old_capture_settings_restore_with_new_defaults() {
        let settings: CaptureSettings =
            serde_json::from_str(r#"{"mode":"interval","interval":5}"#).unwrap();
        assert_eq!(settings.max_wait_secs, 15);
        assert!(settings.microphone && settings.system_audio);
        assert_eq!(settings.normalized().unwrap().mode, "interval");
    }

    #[test]
    fn invalid_settings_do_not_enter_loop() {
        let settings = CaptureSettings {mode:"unknown".into(),..Default::default()};
        assert!(settings.normalized().is_err());
    }

    #[test]
    fn downscale_preserves_aspect_ratio() {
        let scaled = downscale(image::DynamicImage::new_rgba8(2000, 1000), 1024);
        assert_eq!(scaled.dimensions(), (1024, 512));
    }
}
