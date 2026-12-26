//! Incremental speech endpoints for coordinated capture. A pause can start STT
//! while the other sources keep recording until their shared send deadline.
use std::time::{Duration, Instant};

const PRE_ROLL: usize = 12; // 240 ms
const QUIET: usize = 18; // 360 ms
const MIN_VOICE: usize = 3; // 60 ms

pub(super) struct Endpoint {
    frame: usize,
    rms: f32,
    peak: f32,
    scanned: usize,
    first: usize,
    last: usize,
    voiced: usize,
    received: Instant,
}

impl Endpoint {
    pub(super) fn new(rate: u32, thresholds: Option<(f32, f32)>, now: Instant) -> Self {
        let (rms, peak) = thresholds.unwrap_or((0.012, f32::INFINITY));
        Self {
            frame: rate as usize / 50,
            rms,
            peak,
            scanned: 0,
            first: 0,
            last: 0,
            voiced: 0,
            received: now,
        }
    }

    /// Inspect each complete 20 ms frame once, even with partial device buffers.
    pub(super) fn append(&mut self, samples: &mut Vec<f32>, input: &[f32], now: Instant) -> bool {
        if !input.is_empty() {
            self.received = now;
            samples.extend_from_slice(input);
        }
        if samples.len() > self.scanned {
            for frame in samples[self.scanned..].chunks_exact(self.frame) {
                let (rms, peak) = metrics(frame);
                if rms > self.rms || peak > self.peak {
                    if self.voiced == 0 {
                        self.first = self.scanned.saturating_sub(PRE_ROLL * self.frame);
                    }
                    self.voiced += 1;
                    self.last = self.scanned + self.frame;
                }
                self.scanned += self.frame;
            }
        }
        // Bound quiet buffers while retaining the lead-in to the next word.
        if self.voiced == 0 && self.scanned >= 50 * self.frame {
            let drop = self.scanned - PRE_ROLL * self.frame;
            samples.drain(..drop);
            self.scanned -= drop;
        }
        if self.voiced == 0 {
            return false;
        }
        // Loopback can stop producing frames when playback pauses.
        let quiet_frames = (self.scanned - self.last) / self.frame;
        let remaining = Duration::from_millis(20 * QUIET.saturating_sub(quiet_frames) as u64);
        now.saturating_duration_since(self.received) >= remaining
            || self.scanned >= 30 * 50 * self.frame
    }

    pub(super) fn take(&mut self, buffer: &mut Vec<f32>) -> Vec<f32> {
        // A coordinated drain can race the start of the next utterance.
        if self.voiced < MIN_VOICE && self.scanned - self.last < QUIET * self.frame {
            return Vec::new();
        }
        self.finish(buffer)
    }

    pub(super) fn finish(&mut self, buffer: &mut Vec<f32>) -> Vec<f32> {
        let segment = if self.voiced >= MIN_VOICE {
            buffer.drain(..self.first);
            std::mem::take(buffer)
        } else {
            buffer.clear();
            Vec::new()
        };
        self.first = 0;
        self.last = 0;
        self.voiced = 0;
        self.scanned = 0;
        segment
    }
}

pub(crate) fn metrics(chunk: &[f32]) -> (f32, f32) {
    let mut sum = 0.0f32;
    let mut peak = 0.0f32;
    for &value in chunk {
        peak = peak.max(value.abs());
        sum += value * value;
    }
    ((sum / chunk.len() as f32).sqrt(), peak)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_stt_at_pause_preserving_lead_in_and_short_hesitation() {
        let now = Instant::now();
        let mut endpoint = Endpoint::new(16_000, None, now);
        let mut samples = Vec::new();
        for _ in 0..500 {
            assert!(!endpoint.append(&mut samples, &[0.0; 320], now));
            assert!(samples.len() < 16_000);
        }
        for chunk in [0.22f32; 3200].chunks(123) {
            assert!(!endpoint.append(&mut samples, chunk, now));
        }
        assert!(!endpoint.append(&mut samples, &[0.0; 320 * 17], now));
        assert!(!endpoint.append(&mut samples, &[0.2; 320 * 5], now));
        assert!(endpoint.append(&mut samples, &[0.0; 320 * 18], now));
        let result = endpoint.take(&mut samples);
        assert_eq!(result.len(), 320 * (12 + 10 + 17 + 5 + 18));
        assert_eq!(result[320 * 12], 0.22);
        assert!(endpoint.take(&mut samples).is_empty());
    }

    #[test]
    fn idle_playback_includes_actual_silence_in_deadline() {
        let now = Instant::now();
        let mut endpoint = Endpoint::new(48_000, Some((0.012, 0.035)), now);
        let mut samples = Vec::new();
        let mut speech = vec![0.0; 960 * 3];
        for frame in speech.chunks_mut(960) {
            frame[0] = 0.05;
        }
        assert!(!endpoint.append(&mut samples, &speech, now));
        assert!(!endpoint.append(&mut samples, &[0.0; 960 * 5], now));
        assert!(!endpoint.append(&mut samples, &[], now + Duration::from_millis(259)));
        assert!(endpoint.append(&mut samples, &[], now + Duration::from_millis(260)));
        assert_eq!(endpoint.take(&mut samples).len(), 960 * 8);
        assert!(!endpoint.append(&mut samples, &[], now + Duration::from_secs(10)));
    }

    #[test]
    fn new_onset_survives_early_drain_while_previous_phrase_is_processed() {
        for rate in [16_000u32, 48_000] {
            let now = Instant::now();
            let mut ep = Endpoint::new(rate, None, now);
            let frame = (rate / 50) as usize;
            let mut pcm = Vec::new();
            ep.append(&mut pcm, &vec![0.2; frame * 5], now);
            assert!(ep.append(&mut pcm, &vec![0.; frame * 18], now));
            assert_eq!(ep.take(&mut pcm).len(), frame * 23);
            ep.append(&mut pcm, &vec![0.3; frame * 2 + 10], now);
            assert!(ep.take(&mut pcm).is_empty());
            ep.append(&mut pcm, &vec![0.4; frame * 5], now);
            let second = ep.take(&mut pcm);
            assert_eq!(second.len(), frame * 7 + 10);
            assert_eq!(second[0], 0.3);
            assert_eq!(second[frame * 7], 0.4);
        }
    }

    #[test]
    fn timer_and_button_do_not_duplicate_speech_or_send_clicks() {
        let now = Instant::now();
        let mut endpoint = Endpoint::new(16_000, None, now);
        let mut samples = Vec::new();
        assert!(!endpoint.append(&mut samples, &[0.3; 320], now));
        assert!(endpoint.take(&mut samples).is_empty());
        let utterance = vec![0.2; 16_000 * 6];
        assert!(!endpoint.append(&mut samples, &utterance, now));
        assert_eq!(endpoint.take(&mut samples).len(), utterance.len() + 320);
        assert!(endpoint.take(&mut samples).is_empty());
        let max = vec![0.23; 16_000 * 30];
        assert!(endpoint.append(&mut samples, &max, now));
        assert_eq!(endpoint.take(&mut samples), max);
    }
}
