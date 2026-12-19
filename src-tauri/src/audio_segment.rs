//! Timed transcription uses the same drains for timer ticks and button presses.
//! A worker owns its recording. Dropping it discards the unsubmitted tail.
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc, Mutex, Weak,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

static INTERVAL_SECS: AtomicU32 = AtomicU32::new(5);

pub(crate) fn set_interval(seconds: u64) {
    INTERVAL_SECS.store(seconds.clamp(2, 30) as u32, Ordering::Relaxed);
}

#[derive(Default)]
pub struct SegmentState {
    mic: Slot,
    system: Slot,
}

#[derive(Default)]
struct Slot(Mutex<Weak<Recording>>);

pub(crate) struct Recording {
    owner: String,
    rate: u32,
    pending: Mutex<Pending>,
    // Playback uses the configured RMS and peak thresholds, mic uses RMS only.
    playback: Option<(f32, f32)>,
}

struct Pending {
    started: Instant,
    samples: Vec<f32>,
}

impl Pending {
    fn drain(&mut self, now: Instant) -> Vec<f32> {
        self.started = now;
        std::mem::take(&mut self.samples)
    }

    fn append(
        &mut self,
        samples: &[f32],
        rate: u32,
        seconds: u32,
        now: Instant,
    ) -> Option<Vec<f32>> {
        self.samples.extend_from_slice(samples);
        // Loopback stops producing frames when the last player goes quiet.
        // Check elapsed time as well as sample count to drain its last words.
        let due = self.samples.len() >= (rate * seconds) as usize
            || now.duration_since(self.started) >= Duration::from_secs(seconds.into());
        due.then(|| self.drain(now))
    }
}

impl SegmentState {
    pub fn microphone(&self, owner: &str, rate: u32) -> Arc<Recording> {
        self.mic.start(owner, rate, None)
    }

    pub fn playback(
        &self,
        owner: &str,
        rate: u32,
        config: &crate::speaker::VadConfig,
    ) -> Arc<Recording> {
        self.system.start(
            owner,
            rate,
            Some((config.sensitivity_rms, config.peak_threshold)),
        )
    }

    pub fn stop_playback(&self) {
        // Aborting the async task may take a while to release the sound device.
        *self.system.0.lock().unwrap() = Weak::new();
    }

    pub fn stop_microphone(&self) {
        *self.mic.0.lock().unwrap() = Weak::new();
    }
}

impl Slot {
    fn start(&self, owner: &str, rate: u32, playback: Option<(f32, f32)>) -> Arc<Recording> {
        let recording = Arc::new(Recording {
            owner: owner.to_owned(),
            rate,
            pending: Mutex::new(Pending {
                started: Instant::now(),
                samples: Vec::new(),
            }),
            playback,
        });
        *self.0.lock().unwrap() = Arc::downgrade(&recording);
        recording
    }

    fn current(&self, owner: &str) -> Result<Option<Arc<Recording>>, String> {
        let recording = self.0.lock().unwrap().upgrade();
        if recording.as_ref().is_some_and(|r| r.owner != owner) {
            return Err("Recording belongs to another window".into());
        }
        Ok(recording)
    }
}

impl Recording {
    pub fn push(&self, app: &AppHandle, samples: &[f32]) {
        let seconds = INTERVAL_SECS.load(Ordering::Relaxed);
        let segment =
            self.pending
                .lock()
                .unwrap()
                .append(samples, self.rate, seconds, Instant::now());
        if let Some(segment) = segment {
            if let Err(message) = self.emit(app, segment) {
                let _ = app.emit_to(self.owner.as_str(), "audio-encoding-error", message);
            }
        }
    }

    fn has_voice(&self, samples: &[f32]) -> bool {
        let (rms, peak) = self.playback.unwrap_or((0.012, f32::INFINITY));
        // Require 60 ms of voice across 20 ms frames. Keep pauses within a
        // segment, but never send silence or isolated clicks for transcription.
        let voiced = samples
            .chunks_exact(self.rate as usize / 50)
            .filter(|frame| {
                let (level, highest) = crate::speaker::calculate_audio_metrics(frame);
                level > rms || highest > peak
            })
            .take(3)
            .count();
        voiced == 3
    }

    fn flush(&self, app: &AppHandle) -> Result<bool, String> {
        let segment = self.pending.lock().unwrap().drain(Instant::now());
        self.emit(app, segment)
    }

    fn emit(&self, app: &AppHandle, samples: Vec<f32>) -> Result<bool, String> {
        if !self.has_voice(&samples) {
            return Ok(false);
        }
        let state = app.state::<SegmentState>();
        let (event, slot, samples) = if self.playback.is_some() {
            (
                "speech-detected",
                &state.system,
                crate::speaker::normalize_audio_level(&samples, 0.1),
            )
        } else {
            ("microphone-input", &state.mic, samples)
        };
        let data = crate::speaker::samples_to_wav_b64(self.rate, &samples)?;
        // A stop or restart while encoding must not deliver stale audio.
        let active = slot.0.lock().unwrap();
        if !std::ptr::eq(active.as_ptr(), self) {
            return Ok(false);
        }
        app.emit_to(self.owner.as_str(), event, data)
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub async fn flush_audio_segment(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, SegmentState>,
    channel: String,
) -> Result<bool, String> {
    let slot = match channel.as_str() {
        "[mic]" => &state.mic,
        "[system]" => &state.system,
        _ => return Err("Unknown audio channel".into()),
    };
    match slot.current(window.label())? {
        Some(recording) => recording.flush(&app),
        None => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timer_and_button_drain_once_and_continue_on_a_fresh_interval() {
        let now = Instant::now();
        let mut pending = Pending {
            started: now,
            samples: Vec::new(),
        };
        let first = vec![0.2; 16_000 * 5];
        assert_eq!(pending.append(&first, 16_000, 5, now), Some(first));
        let click = now + Duration::from_secs(4);
        assert!(pending.append(&[0.3; 2_345], 16_000, 5, click).is_none());
        assert_eq!(pending.drain(click), vec![0.3; 2_345]);
        assert!(pending.drain(click).is_empty());
        assert!(pending
            .append(&[0.4; 8_000], 16_000, 5, click + Duration::from_secs(1))
            .is_none());
        // A settings update takes effect while recording, including during silence.
        assert_eq!(
            pending.append(&[], 16_000, 2, click + Duration::from_secs(2)),
            Some(vec![0.4; 8_000])
        );
    }

    #[test]
    fn playback_drains_on_schedule_when_wasapi_goes_idle() {
        let now = Instant::now();
        let mut pending = Pending {
            started: now,
            samples: Vec::new(),
        };
        let samples = vec![0.2; 48_000];
        assert!(pending.append(&samples, 48_000, 5, now).is_none());
        assert!(pending
            .append(&[], 48_000, 5, now + Duration::from_millis(4999))
            .is_none());
        assert_eq!(
            pending.append(&[], 48_000, 5, now + Duration::from_secs(5)),
            Some(samples)
        );
    }

    #[test]
    fn mute_invalidates_only_its_channel_and_restart_starts_empty() {
        let state = SegmentState::default();
        let old = state.microphone("main", 16_000);
        let playback = state.playback("main", 48_000, &Default::default());
        old.pending.lock().unwrap().samples.push(0.25);
        playback.pending.lock().unwrap().samples.push(0.5);
        assert!(state.mic.current("other").is_err());
        state.stop_microphone();
        assert!(state.mic.current("main").unwrap().is_none());
        let mic = state.microphone("main", 16_000);
        assert!(mic.pending.lock().unwrap().samples.is_empty());
        assert_eq!(
            state
                .system
                .current("main")
                .unwrap()
                .unwrap()
                .pending
                .lock()
                .unwrap()
                .samples,
            [0.5]
        );
        state.stop_playback();
        assert!(state.system.current("main").unwrap().is_none());
        assert!(state.mic.current("main").unwrap().is_some());
        drop(mic);
        assert!(state.mic.current("main").unwrap().is_none());
    }

    #[test]
    fn both_sources_filter_silence_and_clicks_without_losing_short_answers() {
        let state = SegmentState::default();
        for input in [
            state.microphone("main", 16_000),
            state.playback("main", 44_100, &Default::default()),
        ] {
            let mut samples = vec![0.0; input.rate as usize];
            assert!(!input.has_voice(&samples));
            samples[0] = 0.5;
            assert!(!input.has_voice(&samples));
            samples.extend(vec![0.1; input.rate as usize / 5]);
            assert!(input.has_voice(&samples));
        }
    }
}
