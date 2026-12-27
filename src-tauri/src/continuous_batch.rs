//! The production batching and raw-frame comparison core. No native dependencies.
use std::{collections::VecDeque, time::{Duration, Instant}};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum DispatchKind { Combined, Audio, Screen }

pub fn capture_due(mode: &str, elapsed: Duration, interval: u64) -> bool {
    matches!(mode, "interval" | "after_speech") && elapsed >= Duration::from_secs(interval.max(2))
}

#[derive(Default)]
pub struct RunGeneration {
    running: std::sync::atomic::AtomicBool,
    generation: std::sync::atomic::AtomicU64,
}

impl RunGeneration {
    pub fn active_token(&self) -> Option<u64> {
        use std::sync::atomic::Ordering;
        let token = self.generation.load(Ordering::SeqCst);
        self.is_active(token).then_some(token)
    }
    // The caller serializes start/stop with its lifecycle lock.
    pub fn start(&self) -> Option<u64> {
        use std::sync::atomic::Ordering;
        if self.running.load(Ordering::SeqCst) {
            return None;
        }
        let token = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.running.store(true, Ordering::SeqCst);
        Some(token)
    }
    pub fn stop(&self) {
        use std::sync::atomic::Ordering;
        self.running.store(false, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
    }
    pub fn is_active(&self, token: u64) -> bool {
        use std::sync::atomic::Ordering;
        self.running.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == token
    }
}

/// Retain only the same RGB samples the change detector actually compares.
pub struct FrameSamples {
    width: u32,
    height: u32,
    rgb: Vec<[u8; 3]>,
}

impl FrameSamples {
    pub fn new(width: u32, height: u32, rgba: &[u8]) -> Self {
        let stride = width as usize * 4;
        let mut rgb = Vec::new();
        if stride != 0 && stride.checked_mul(height as usize) == Some(rgba.len()) {
            rgb.reserve(width.div_ceil(8) as usize * height.div_ceil(8) as usize);
            for row in rgba.chunks_exact(stride).step_by(8) {
                rgb.extend(row.chunks_exact(4).step_by(8).map(|p| [p[0],p[1],p[2]]));
            }
        }
        Self { width, height, rgb }
    }
    pub fn difference(&self, other: &Self) -> f32 {
        if self.width != other.width || self.height != other.height
            || self.rgb.is_empty() || self.rgb.len() != other.rgb.len() {
            return 1.0;
        }
        let changed = self.rgb.iter().zip(&other.rgb)
            .filter(|(a,b)| (0..3).any(|i| a[i].abs_diff(b[i]) > 16)).count();
        changed as f32 / self.rgb.len() as f32
    }
}

// Keep the core testable with plain rustc. Only the desktop event needs serde.
#[cfg_attr(desktop, derive(serde::Serialize))]
pub struct AudioClip {
    pub id: String,
    pub channel: String,
    pub data: String,
}

pub const MAX_AUDIO_CLIPS: usize = 32;
pub const MAX_AUDIO_BYTES: usize = 24 * 1024 * 1024;

pub struct Dispatch<F, T> {
    pub request_id: u64,
    pub frames: Vec<F>,
    attachment_count:usize,
    kind: DispatchKind,
    pub transcript: Vec<T>,
    pub audio: Vec<AudioClip>,
    pub questions: Vec<String>,
    pub client_ids: Vec<String>,
}

pub struct BatchQueue<F, T> {
    frames: Vec<F>,
    attachments:Vec<F>,
    transcript: Vec<T>,
    clips: Vec<AudioClip>,
    next_clip_id: u64,
    questions: Vec<String>,
    client_ids: Vec<String>,
    first_pending: Option<Instant>,
    in_flight: Option<u64>,
    next_request_id: u64,
    audio_pending: usize,
    combined_due: bool,
    forced: VecDeque<DispatchKind>,
}

impl<F, T> Default for BatchQueue<F, T> {
    fn default() -> Self {
        Self {
            frames: vec![],
            attachments:vec![],
            transcript: vec![],
            clips: vec![],
            next_clip_id: 1,
            questions: vec![],
            client_ids: vec![],
            first_pending: None,
            in_flight: None,
            next_request_id: 1,
            audio_pending: 0,
            combined_due: false,
            forced: VecDeque::new(),
        }
    }
}

impl<F, T> BatchQueue<F, T> {
    pub fn discard_context(&mut self) -> Vec<String> {
        self.frames.clear();
        self.attachments.clear();
        self.transcript.clear();
        self.clips.clear();
        self.questions.clear();
        self.first_pending = None;
        self.forced.clear();
        self.combined_due = false;
        // Keep in_flight, next_request_id and audio_pending: their owners still
        // acknowledge/release exactly once after the transition cancels them.
        std::mem::take(&mut self.client_ids)
    }
    pub fn discard_source(&mut self, channel:&str, keep:impl FnMut(&T)->bool) {
        if channel=="screen" {
            self.frames.clear();
            self.forced.retain(|kind|*kind!=DispatchKind::Screen);
        } else {
            self.transcript.retain(keep);
            self.clips.retain(|clip|clip.channel!=channel);
            if !self.has_audio(){self.forced.retain(|kind|*kind!=DispatchKind::Audio);}
        }
        if self.frames.is_empty() && !self.has_audio() && self.questions.is_empty(){
            self.first_pending=None;
            self.combined_due=false;
        }
    }
    pub fn has_clips(&self) -> bool { !self.clips.is_empty() }
    pub fn has_audio(&self) -> bool { !self.transcript.is_empty() || self.has_clips() }
    pub fn stage_clip(&mut self, channel: String, data: String, now: Instant) -> Result<String, String> {
        // Reject overload explicitly so hybrid mode can fall back to text.
        let used = self.clips.iter().map(|clip| clip.data.len()).sum::<usize>();
        if self.clips.len() >= MAX_AUDIO_CLIPS || data.len() > MAX_AUDIO_BYTES.saturating_sub(used) {
            return Err("Pending audio exceeds 32 clips or 24 MiB".into());
        }
        let id = format!("wav-{}", self.next_clip_id);
        self.next_clip_id = self.next_clip_id.checked_add(1).ok_or("Audio clip ID exhausted")?;
        self.mark_pending(now);
        self.clips.push(AudioClip { id: id.clone(), channel, data });
        Ok(id)
    }
    fn mark_pending(&mut self, now: Instant) {
        self.first_pending.get_or_insert(now);
    }

    pub fn frames(&mut self, items: Vec<F>, limit: usize, now: Instant) {
        if items.is_empty() {
            return;
        }
        self.mark_pending(now);
        self.frames.extend(items);
        self.frames
            .drain(..self.frames.len().saturating_sub(limit.max(1)));
    }
    pub fn force_screen(&mut self, frames: Vec<F>, max_frames: usize, now: Instant) {
        if frames.is_empty() { return; }
        self.frames.clear();
        self.frames(frames, max_frames, now);
        self.force(DispatchKind::Screen);
    }
    pub fn transcript(&mut self, item: T, now: Instant) {
        self.mark_pending(now);
        self.transcript.push(item);
        self.transcript
            .drain(..self.transcript.len().saturating_sub(256));
    }
    pub fn question(&mut self, text: String, now: Instant) -> Result<(), String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("Question is empty".into());
        }
        if text.len() > 1_572_864 {
            return Err("Question and document text exceed 1.5 MiB".into());
        }
        if self.questions.len() >= 64 {
            return Err("Pending question queue is full".into());
        }
        if self.questions.iter().map(|text|text.len()).sum::<usize>()+text.len()>8*1024*1024{return Err("Pending question text exceeds 8 MiB".into());}
        self.mark_pending(now);
        self.questions.push(text.into());
        Ok(())
    }
    pub fn question_with_attachments(&mut self,text:String,attachments:Vec<F>,now:Instant)->Result<(),String>{
        if self.attachments.len()+attachments.len()>8{return Err("At most 8 image attachments can wait in one request".into());}
        self.question(text,now)?;self.attachments.extend(attachments);Ok(())
    }
    pub fn audio(&mut self, pending: bool) -> Result<(), String> {
        self.audio_pending = if pending {
            self.audio_pending
                .checked_add(1)
                .ok_or("Audio pending count overflow")?
        } else {
            self.audio_pending
                .checked_sub(1)
                .ok_or("No pending transcription to finish")?
        };
        Ok(())
    }
    pub fn client(&mut self, id: String) {
        if !self.client_ids.contains(&id) {
            self.client_ids.push(id);
        }
    }
    pub fn force(&mut self, kind: DispatchKind) {
        let available = match kind {
            DispatchKind::Audio => self.audio_pending > 0 || self.has_audio(),
            DispatchKind::Screen => !self.frames.is_empty(),
            DispatchKind::Combined => false,
        };
        if available && !self.forced.contains(&kind) { self.forced.push_back(kind); }
    }
    #[cfg(test)]
    pub fn dispatch(&mut self) -> Option<Dispatch<F, T>> { self.dispatch_with_policy(true) }

    pub fn dispatch_with_policy(&mut self, include_automatic: bool) -> Option<Dispatch<F,T>> {
        // A deadline can pass while the previous answer is still streaming.
        // Preserve that deadline, but never flush new speech on an unrelated ACK.
        self.combined_due |= include_automatic && self.first_pending.is_some();
        if self.in_flight.is_some() { return None; }
        let mut forced_index = None;
        let has_audio = self.has_audio();
        self.forced.retain(|kind| match kind {
            DispatchKind::Audio => self.audio_pending > 0 || has_audio,
            DispatchKind::Screen => !self.frames.is_empty(),
            DispatchKind::Combined => false,
        });
        for (index, kind) in self.forced.iter().enumerate() {
            if *kind == DispatchKind::Screen || has_audio {
                forced_index = Some(index);
                break;
            }
        }
        let kind = if let Some(index) = forced_index {
            self.forced.remove(index)?
        } else if (self.combined_due || !self.questions.is_empty())
            && self.audio_pending == 0 && self.first_pending.is_some() {
            DispatchKind::Combined
        } else { return None };
        let id = self.next_request_id;
        self.next_request_id = self.next_request_id.checked_add(1)?;
        self.in_flight = Some(id);
        let mut batch = Dispatch {
            request_id: id, kind, frames: vec![], attachment_count: 0,
            transcript: vec![], audio: vec![], questions: vec![], client_ids: vec![],
        };
        if kind != DispatchKind::Audio { batch.frames = std::mem::take(&mut self.frames); }
        if kind != DispatchKind::Screen {
            batch.transcript = std::mem::take(&mut self.transcript);
            batch.audio = std::mem::take(&mut self.clips);
        }
        if kind == DispatchKind::Combined {
            self.combined_due = false;
            batch.attachment_count = self.attachments.len();
            batch.frames.append(&mut self.attachments);
            batch.questions = std::mem::take(&mut self.questions);
            batch.client_ids = std::mem::take(&mut self.client_ids);
        }
        if self.frames.is_empty() && !self.has_audio() && self.questions.is_empty() {
            self.first_pending = None;
            self.combined_due = false;
        }
        Some(batch)
    }
    pub fn acknowledge(&mut self, id: u64) -> Result<(), String> {
        if self.in_flight != Some(id) {
            return Err(format!("Request {id} is not the active continuous request"));
        }
        self.in_flight = None;
        Ok(())
    }
    // Caller holds its queue lock across emission and rollback.
    pub fn restore(&mut self, mut batch: Dispatch<F, T>, now: Instant) {
        self.in_flight = None;
        if batch.kind != DispatchKind::Audio {
            if batch.kind == DispatchKind::Combined {
                self.attachments = batch.frames.split_off(batch.frames.len() - batch.attachment_count);
            }
            self.frames = batch.frames;
        }
        if batch.kind != DispatchKind::Screen {
            self.transcript = batch.transcript;
            self.clips = batch.audio;
        }
        if batch.kind == DispatchKind::Combined {
            self.combined_due = true;
            self.questions = batch.questions;
            self.client_ids = batch.client_ids;
        } else { self.forced.push_front(batch.kind); }
        self.mark_pending(now);
    }
    pub fn max_wait_elapsed(&self, now: Instant, wait: Duration) -> bool {
        self.first_pending
            .is_some_and(|first| now.saturating_duration_since(first) >= wait)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn clips_wait_for_combined_barrier_and_keep_ids_on_busy_retry() {
        let mut q = BatchQueue::<u8, &str>::default();
        let now = Instant::now();
        let initial = q.stage_clip("[mic]".into(), "first".into(), now).unwrap();
        let first = q.dispatch().unwrap();
        assert_eq!(first.audio[0].id, initial);
        assert!(first.transcript.is_empty());
        q.audio(true).unwrap();
        let mic = q.stage_clip("[mic]".into(), "second".into(), now).unwrap();
        assert_ne!(mic, initial);
        q.frames(vec![1], 3, now);
        assert!(q.dispatch().is_none());
        q.acknowledge(first.request_id).unwrap();
        assert!(q.dispatch_with_policy(false).is_none());
        let sys = q.stage_clip("[system]".into(), "third".into(), now).unwrap();
        q.transcript("earlier transcript", now);
        q.audio(false).unwrap();
        let batch = q.dispatch_with_policy(false).unwrap();
        q.restore(batch, now);
        let retry = q.dispatch_with_policy(false).unwrap();
        assert_eq!(retry.frames, [1]);
        assert_eq!(retry.transcript, ["earlier transcript"]);
        assert_eq!(retry.audio.len(), 2);
        assert_eq!(retry.audio[0].id, mic);
        assert_eq!(retry.audio[1].id, sys);
        assert_eq!(retry.audio[1].data, "third");
        q.acknowledge(retry.request_id).unwrap();
        assert!(q.dispatch().is_none());
    }

    #[test]
    fn forced_screen_never_sends_audio_and_muting_discards_only_its_channel() {
        let mut q = BatchQueue::<u8, &str>::default();
        let now = Instant::now();
        q.stage_clip("[mic]".into(), "skip".into(), now).unwrap();
        q.stage_clip("[system]".into(), "keep".into(), now).unwrap();
        q.force_screen(vec![4], 1, now);
        q.force(DispatchKind::Audio);
        let screen = q.dispatch_with_policy(false).unwrap();
        assert!(screen.audio.is_empty());
        q.discard_source("[mic]", |_| true);
        q.acknowledge(screen.request_id).unwrap();
        let audio = q.dispatch_with_policy(false).unwrap();
        assert_eq!(audio.audio.len(), 1);
        assert_eq!(audio.audio[0].data, "keep");
        assert!(audio.frames.is_empty());
        q.acknowledge(audio.request_id).unwrap();
        q.stage_clip("[mic]".into(), "old".into(), now).unwrap();
        q.force(DispatchKind::Audio);
        q.discard_context();
        assert!(!q.has_audio());
        q.stage_clip("[mic]".into(), "new".into(), now).unwrap();
        assert!(q.dispatch_with_policy(false).is_none());
        let latest = q.dispatch().unwrap();
        assert_eq!(latest.audio.len(), 1);
        assert_eq!(latest.audio[0].data, "new");
    }

    #[test]
    fn audio_queue_overflow_is_explicit_and_preserves_accepted_clips() {
        let mut q = BatchQueue::<u8, &str>::default();
        let now = Instant::now();
        for _ in 0..MAX_AUDIO_CLIPS {
            q.stage_clip("[mic]".into(), "test".into(), now).unwrap();
        }
        assert!(q.stage_clip("[system]".into(), "more".into(), now).is_err());
        assert_eq!(q.dispatch().unwrap().audio.len(), MAX_AUDIO_CLIPS);
        assert!(q.stage_clip("[mic]".into(), "A".repeat(MAX_AUDIO_BYTES+1), now).is_err());
        assert!(!q.has_clips());
    }

    #[test]
    fn a_deadline_survives_backpressure_but_an_ack_does_not_send_early() {
        let mut q = BatchQueue::default();
        let now = Instant::now();
        q.frames(vec![1], 3, now);
        let first = q.dispatch().unwrap();
        q.transcript("mic", now);
        q.acknowledge(first.request_id).unwrap();
        assert!(q.dispatch_with_policy(false).is_none());
        q.frames(vec![2], 3, now);
        q.audio(true).unwrap();
        assert!(q.dispatch().is_none());
        q.transcript("system", now);
        q.audio(false).unwrap();
        let second = q.dispatch_with_policy(false).unwrap();
        assert_eq!(second.frames, [2]);
        assert_eq!(second.transcript, ["mic", "system"]);
        q.frames(vec![3], 3, now);
        assert!(q.dispatch().is_none());
        q.acknowledge(second.request_id).unwrap();
        let third = q.dispatch_with_policy(false).unwrap();
        assert_eq!(third.frames, [3]);
        q.acknowledge(third.request_id).unwrap();
        q.transcript("later", now);
        assert!(q.dispatch_with_policy(false).is_none());
    }
    #[test]
    fn muting_one_source_preserves_attachments_and_other_channel() {
        let mut q=BatchQueue::<u8,&str>::default();
        let now=Instant::now();
        q.frames(vec![1],3,now);
        q.transcript("system",now);
        q.transcript("mic",now);
        q.question_with_attachments("keep".into(),vec![2],now).unwrap();
        q.discard_source("[mic]",|s|*s!="mic");
        q.discard_source("screen",|_|true);
        let sent=q.dispatch().unwrap();
        assert_eq!(sent.frames,[2]);
        assert_eq!(sent.transcript,["system"]);
        assert_eq!(sent.questions,["keep"]);
    }
    #[test]
    fn sleep_boundary_discards_stale_context_preserving_inflight_ack_and_counted_stt() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, String>::default();
        queue.question("active".into(), now).unwrap();
        let active = queue.dispatch().unwrap();
        queue.frames(vec![1], 3, now);
        queue.transcript("old system".into(), now);
        queue.question("old mic question".into(), now).unwrap();
        queue.client("pending-client".into());
        queue.audio(true).unwrap();
        assert_eq!(queue.discard_context(), ["pending-client"]);
        queue.transcript("new system".into(), now);
        assert!(queue.dispatch().is_none());
        queue.acknowledge(active.request_id).unwrap();
        assert!(queue.dispatch().is_none());
        queue.audio(false).unwrap();
        let fresh = queue.dispatch().unwrap();
        assert!(fresh.frames.is_empty());
        assert!(fresh.questions.is_empty());
        assert!(fresh.client_ids.is_empty());
        assert_eq!(fresh.transcript, ["new system"]);
        assert!(fresh.request_id > active.request_id);
    }

    #[test]
    fn restarting_never_reactivates_the_old_worker() {
        let run = RunGeneration::default();
        let old = run.start().unwrap();
        assert!(run.is_active(old));
        assert!(run.start().is_none());
        run.stop();
        assert!(!run.is_active(old));
        let fresh = run.start().unwrap();
        assert!(run.is_active(fresh));
        assert!(!run.is_active(old));
        assert!(fresh > old);
    }

    #[test]
    fn forced_screen_dispatch_keeps_transcript_until_its_own_request() {
        let now = Instant::now();
        let mut queue = BatchQueue::default();
        queue.frames(vec![1], 3, now);
        queue.audio(true).unwrap();
        queue.force(DispatchKind::Audio);
        queue.force(DispatchKind::Screen);
        assert!(queue.dispatch_with_policy(false).is_some_and(|batch| {
            assert_eq!(batch.frames, [1]);
            assert!(batch.transcript.is_empty());
            queue.acknowledge(batch.request_id).is_ok()
        }));
        assert!(queue.dispatch_with_policy(false).is_none());
        queue.transcript("mic", now);
        let audio = queue.dispatch_with_policy(false).unwrap();
        assert_eq!(audio.transcript, ["mic"]);
        queue.audio(false).unwrap();
        assert!(audio.frames.is_empty());
    }

    #[test]
    fn automatic_transcript_waits_but_explicit_questions_do_not() {
        let now = Instant::now();
        let mut queue: BatchQueue<(), _> = BatchQueue::default();
        queue.transcript("mic", now);
        assert!(queue.dispatch_with_policy(false).is_none());
        queue.question("question".into(), now).unwrap();
        let batch = queue.dispatch_with_policy(false).unwrap();
        assert_eq!(batch.questions, ["question"]);
        assert_eq!(batch.transcript, ["mic"]);
    }

    #[test]
    fn manual_mode_never_takes_an_automatic_capture() {
        assert!(!capture_due("manual", Duration::from_secs(3600), 2));
        assert!(!capture_due("interval", Duration::from_secs(4), 5));
        assert!(capture_due("interval", Duration::from_secs(5), 5));
        assert!(capture_due("after_speech", Duration::from_secs(5), 5));
    }

    #[test]
    fn questions_append_without_releasing_active_request() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, String>::default();
        queue.question("first".into(), now).unwrap();
        let first = queue.dispatch().unwrap();
        queue.question("second".into(), now).unwrap();
        queue.question("third".into(), now).unwrap();
        assert!(queue.dispatch().is_none());
        assert!(queue.acknowledge(first.request_id + 1).is_err());
        assert!(queue.dispatch().is_none());
        queue.acknowledge(first.request_id).unwrap();
        let next = queue.dispatch().unwrap();
        assert_eq!(next.questions, ["second", "third"]);
        assert!(next.request_id > first.request_id);
        assert!(queue.acknowledge(first.request_id).is_err());
    }

    #[test]
    fn transcriptions_form_one_combined_request_after_all_channels_finish() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, String>::default();
        queue.audio(true).unwrap();
        queue.audio(true).unwrap();
        queue.frames(vec![1], 3, now);
        queue.question("explain".into(), now).unwrap();
        queue.transcript("system words".into(), now);
        queue.audio(false).unwrap();
        assert!(queue.dispatch().is_none());
        queue.transcript("mic words".into(), now);
        queue.audio(false).unwrap();
        let batch = queue.dispatch().unwrap();
        assert_eq!(batch.frames, [1]);
        assert_eq!(batch.transcript, ["system words", "mic words"]);
        assert_eq!(batch.questions, ["explain"]);
        assert!(queue.audio(false).is_err());
    }

    #[test]
    fn bounded_context_keeps_recent_frames_and_transcript() {
        let now = Instant::now();
        let mut queue = BatchQueue::<usize, usize>::default();
        queue.frames(vec![1, 2, 3, 4], 2, now);
        for i in 0..300 {
            queue.transcript(i, now);
        }
        let batch = queue.dispatch().unwrap();
        assert_eq!(batch.frames, [3, 4]);
        assert_eq!(batch.transcript.len(), 256);
        assert_eq!(batch.transcript[0], 44);
    }

    #[test]
    fn questions_report_overflow_instead_of_silently_dropping() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, u8>::default();
        for i in 0..64 {
            queue.question(i.to_string(), now).unwrap();
        }
        assert!(queue.question("overflow".into(), now).is_err());
        assert_eq!(queue.dispatch().unwrap().questions.len(), 64);
    }
    #[test]
    fn documents_and_user_images_survive_screen_frame_limits_and_dispatch_retry() {
        let now=Instant::now();let mut queue=BatchQueue::<u8,u8>::default();
        queue.frames(vec![1,2,3],1,now);
        queue.question_with_attachments("document text ".repeat(20_000),(10..18).collect(),now).unwrap();
        queue.frames(vec![4,5],1,now);
        assert!(queue.question_with_attachments("too many images".into(),vec![18],now).is_err());
        let batch=queue.dispatch().unwrap();assert_eq!(batch.frames,[5,10,11,12,13,14,15,16,17]);assert_eq!(batch.questions.len(),1);
        queue.restore(batch,now);queue.frames(vec![6],1,now);
        let retried=queue.dispatch().unwrap();assert_eq!(retried.frames,[6,10,11,12,13,14,15,16,17]);
    }

    #[test]
    fn after_speech_deadline_starts_with_first_context() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, u8>::default();
        assert!(!queue.max_wait_elapsed(now, Duration::ZERO));
        queue.frames(vec![1], 3, now);
        queue.frames(vec![2], 3, now + Duration::from_secs(4));
        assert!(!queue.max_wait_elapsed(now + Duration::from_secs(9), Duration::from_secs(10)));
        assert!(queue.max_wait_elapsed(now + Duration::from_secs(10), Duration::from_secs(10)));
        queue.dispatch().unwrap();
        assert!(!queue.max_wait_elapsed(now + Duration::from_secs(100), Duration::ZERO));
    }

    #[test]
    fn delivery_failure_restores_context_and_unlocks() {
        let now = Instant::now();
        let mut queue = BatchQueue::<u8, u8>::default();
        queue.frames(vec![1], 3, now);
        queue.question("retry".into(), now).unwrap();
        let batch = queue.dispatch().unwrap();
        queue.restore(batch, now);
        let retry = queue.dispatch().unwrap();
        assert_eq!(retry.frames, [1]);
        assert_eq!(retry.questions, ["retry"]);
    }

    #[test]
    fn screen_cache_preserves_threshold_edges_and_ignores_alpha() {
        let mut data = vec![0; 9*9*4];
        let baseline = FrameSamples::new(9,9,&data);
        assert_eq!(baseline.rgb.len(),4);
        data[0]=16; data[3]=255; data[4]=255;
        assert_eq!(baseline.difference(&FrameSamples::new(9,9,&data)),0.0);
        data[4*(8*9+8)+2]=17;
        assert_eq!(baseline.difference(&FrameSamples::new(9,9,&data)),0.25);
        assert_eq!(baseline.difference(&FrameSamples::new(9,9,&[])),1.0);
    }
    #[test]
    fn per_monitor_raw_frames_compare_without_encoded_image_decoding() {
        let mut previous = HashMap::new();
        previous.insert(1, FrameSamples::new(8,8,&[0;256]));
        previous.insert(2, FrameSamples::new(8,8,&[255;256]));
        let frame = FrameSamples::new(8,8,&[0;256]);
        assert_eq!(previous[&1].difference(&frame), 0.0);
        assert_eq!(previous[&2].difference(&frame), 1.0);
        let resized = FrameSamples::new(16,4,&[0;256]);
        assert_eq!(previous[&1].difference(&resized), 1.0);
    }
}
