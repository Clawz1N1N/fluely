//! Personal Telegram sessions are separate from bot credentials. Only Saved Messages
//! is addressable. No chat history, update consumer, web login or relay is needed.
use crate::telegram_store as store;
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::FutureExt;
use grammers_client::{
    client::{LoginToken, PasswordToken},
    sender::{ConnectionParams, NoRetries},
    session::{storages::MemorySession, Session, SessionData},
    tl, Client, InvocationError, SenderPool, SignInError,
};
use ring::{
    digest::{digest, SHA256},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::{
    panic::AssertUnwindSafe,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, WebviewWindow};
use tokio::{
    sync::Mutex,
    time::{sleep, timeout},
};

const LIMIT: Duration = Duration::from_secs(25);
const EXPIRE: Duration = Duration::from_secs(300);
static LIVE: Mutex<Option<Live>> = Mutex::const_new(None);
static COOLDOWN: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);

// Persist only the logged-in home DC in the system credential store. No phone,
// login code, password, application hash, other peers or device addresses.
#[derive(Serialize, Deserialize)]
struct Saved {
    api: i32,
    uid: i64,
    dc: i32,
    auth: String,
}

impl Saved {
    fn restore(&self) -> Result<SessionData, String> {
        if self.api <= 0 || self.uid <= 0 {
            return Err("store".into());
        }
        let mut data = SessionData::default();
        let dc = data.dc_options.get_mut(&self.dc).ok_or("store")?;
        dc.auth_key = Some(
            STANDARD
                .decode(&self.auth)
                .map_err(|_| "store")?
                .try_into()
                .map_err(|_| "store")?,
        );
        data.home_dc = self.dc;
        Ok(data)
    }
}
fn key(app: &AppHandle) -> Result<String, String> {
    let path = crate::app_paths::data_dir(app).map_err(|_| "store")?;
    let hash = digest(&SHA256, path.as_os_str().as_encoded_bytes());
    let profile: String = hash.as_ref().iter().map(|v| format!("{v:02x}")).collect();
    Ok(format!("telegram-saved/{profile}"))
}
fn read(app: &AppHandle) -> Result<Option<Saved>, String> {
    store::read(app, key(app)?)
        .map_err(|_| "store")?
        .map(|s| {
            let stored: Saved = serde_json::from_str(&s).map_err(|_| "store")?;
            stored.restore()?;
            Ok(stored)
        })
        .transpose()
}
pub(crate) fn account(app: &AppHandle) -> Result<Option<String>, String> {
    Ok(read(app)?.map(|s| s.uid.to_string()))
}

enum Stage {
    Code(LoginToken),
    Password(PasswordToken),
    Ready(i64),
    Connecting,
}
struct Live {
    api: i32,
    client: Client,
    session: Arc<MemorySession>,
    stage: Stage,
    touched: Instant,
}
impl Drop for Live {
    fn drop(&mut self) {
        self.client.disconnect();
    }
}

impl Live {
    fn start(api: i32, data: SessionData) -> Self {
        let session = Arc::new(MemorySession::from(data));
        let pool = SenderPool::with_configuration(
            session.clone(),
            api,
            ConnectionParams {
                device_model: format!("Fluely ({})", std::env::consts::OS),
                app_version: env!("CARGO_PKG_VERSION").into(),
                retry_policy: Box::new(NoRetries),
                ..Default::default()
            },
        );
        let client = Client::new(pool.handle);
        tokio::spawn(pool.runner.run());
        Self {
            api,
            client,
            session,
            stage: Stage::Connecting,
            touched: Instant::now(),
        }
    }
    fn persist(&self, app: &AppHandle, uid: i64) -> Result<(), String> {
        let dc = self.session.home_dc_id().map_err(|_| "store")?;
        let auth = self
            .session
            .dc_option(dc)
            .map_err(|_| "store")?
            .and_then(|v| v.auth_key)
            .ok_or("store")?;
        let saved = Saved {
            api: self.api,
            uid,
            dc,
            auth: STANDARD.encode(auth),
        };
        store::save(
            app,
            key(app)?,
            serde_json::to_string(&saved).map_err(|_| "store")?,
        )
        .map_err(|_| "store".into())
    }
}
fn hold(slot: &mut Option<Live>, mut client: Live) {
    client.touched = Instant::now();
    if slot.is_none() {
        let session = Arc::downgrade(&client.session);
        tokio::spawn(async move {
            let mut wait = EXPIRE;
            loop {
                sleep(wait).await;
                let mut lock = LIVE.lock().await;
                let Some(current) = lock.as_ref() else { break };
                if !session.ptr_eq(&Arc::downgrade(&current.session)) {
                    break;
                }
                wait = EXPIRE.saturating_sub(current.touched.elapsed());
                if wait.is_zero() {
                    *lock = None;
                    break;
                }
            }
        });
    }
    *slot = Some(client);
}
fn rpc(error: InvocationError) -> String {
    let code = match error {
        InvocationError::Rpc(e) if e.code == 420 || e.name.contains("FLOOD") => {
            let wait = Duration::from_secs(e.value.unwrap_or(60).max(1).into());
            *COOLDOWN.lock().unwrap() = Some(Instant::now() + wait);
            "rate"
        }
        InvocationError::Rpc(e) if e.name.starts_with("API_ID") => "api",
        InvocationError::Rpc(e) if e.name.starts_with("PHONE_CODE_") => "code",
        InvocationError::Rpc(e) if e.name.starts_with("PHONE_NUMBER_") => "phone",
        InvocationError::Rpc(e) if e.code == 401 || e.name == "AUTH_KEY_DUPLICATED" => "auth",
        _ => "network",
    };
    code.into()
}
async fn bounded<T>(
    future: impl std::future::Future<Output = Result<T, InvocationError>>,
) -> Result<T, String> {
    timeout(LIMIT, AssertUnwindSafe(future).catch_unwind())
        .await
        .map_err(|_| "network")?
        .map_err(|_| "network")?
        .map_err(rpc)
}
fn validate(api: i32, hash: &str, phone: &str) -> Result<(), String> {
    if api <= 0 || hash.len() != 32 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("api".into());
    }
    let digits = phone.strip_prefix('+').unwrap_or(phone);
    if !(5..=15).contains(&digits.len())
        || digits.starts_with('0')
        || !digits.bytes().all(|c| c.is_ascii_digit())
    {
        return Err("phone".into());
    }
    Ok(())
}
fn require_settings(window: &WebviewWindow) -> Result<(), String> {
    if !store::settings_window(window) {
        return Err("denied".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn telegram_saved_status(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    if !matches!(window.label(), "main" | "answer" | "dashboard") {
        return Err("denied".into());
    }
    account(&app)
}
#[tauri::command]
pub async fn telegram_saved_login(
    app: AppHandle,
    window: WebviewWindow,
    api_id: i32,
    api_hash: String,
    phone: String,
) -> Result<&'static str, String> {
    require_settings(&window)?;
    let phone = phone.replace([' ', '-', '(', ')'], "");
    validate(api_id, api_hash.trim(), &phone)?;
    let mut slot = LIVE.try_lock().map_err(|_| "busy")?;
    if account(&app)?.is_some() {
        return Err("changed".into());
    }
    *slot = None;
    let mut live = Live::start(api_id, SessionData::default());
    let token = bounded(live.client.request_login_code(&phone, api_hash.trim())).await?;
    live.stage = Stage::Code(token);
    hold(&mut slot, live);
    Ok("code")
}
enum Step {
    Code(String),
    Password(String),
}
async fn complete(app: &AppHandle, step: Step) -> Result<&'static str, String> {
    let mut slot = LIVE.try_lock().map_err(|_| "busy")?;
    let live = slot.as_mut().ok_or("expired")?;
    if live.touched.elapsed() >= EXPIRE {
        *slot = None;
        return Err("expired".into());
    }
    let result = match step {
        Step::Code(code) => {
            let Stage::Code(token) = &live.stage else {
                return Err("expired".into());
            };
            timeout(LIMIT, live.client.sign_in(token, code.trim()))
                .await
                .map_err(|_| "network")?
        }
        Step::Password(password) => {
            if !matches!(live.stage, Stage::Password(_)) {
                return Err("expired".into());
            }
            let Stage::Password(token) = std::mem::replace(&mut live.stage, Stage::Connecting)
            else {
                unreachable!()
            };
            timeout(LIMIT, live.client.check_password(token, password))
                .await
                .map_err(|_| "network")?
        }
    };
    match result {
        Ok(user) => {
            let uid = user
                .id()
                .bare_id()
                .filter(|_| !user.is_bot())
                .ok_or("auth")?;
            if let Err(error) = live.persist(app, uid) {
                let _ = bounded(live.client.sign_out()).await;
                *slot = None;
                return Err(error);
            }
            live.stage = Stage::Ready(uid);
            live.touched = Instant::now();
            crate::telegram::reset_saved(app);
            Ok("ready")
        }
        Err(SignInError::PasswordRequired(token)) => {
            live.stage = Stage::Password(token);
            live.touched = Instant::now();
            Ok("password")
        }
        Err(SignInError::InvalidPassword(token)) => {
            live.stage = Stage::Password(token);
            Err("password".into())
        }
        Err(SignInError::InvalidCode) => Err("code".into()),
        Err(SignInError::SignUpRequired) => Err("auth".into()),
        Err(SignInError::Other(e)) => Err(rpc(e)),
    }
}
#[tauri::command]
pub async fn telegram_saved_code(
    app: AppHandle,
    window: WebviewWindow,
    code: String,
) -> Result<&'static str, String> {
    require_settings(&window)?;
    complete(&app, Step::Code(code)).await
}
#[tauri::command]
pub async fn telegram_saved_password(
    app: AppHandle,
    window: WebviewWindow,
    password: String,
) -> Result<&'static str, String> {
    require_settings(&window)?;
    complete(&app, Step::Password(password)).await
}
fn clear(app: &AppHandle) -> Result<(), String> {
    store::remove(app, key(app)?).map_err(|_| "store")?;
    crate::telegram::reset_saved(app);
    Ok(())
}
#[tauri::command]
pub async fn telegram_saved_logout(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    require_settings(&window)?;
    let mut slot = LIVE.lock().await;
    let Some(record) = read(&app)? else {
        *slot = None;
        return Ok(());
    };
    let live = match slot.take() {
        Some(live) if matches!(live.stage,Stage::Ready(uid) if uid==record.uid) => live,
        _ => Live::start(record.api, record.restore()?),
    };
    let result = bounded(live.client.sign_out()).await;
    clear(&app)?;
    match result {
        Ok(_) => Ok(()),
        Err(e) if e == "auth" => Ok(()),
        Err(_) => Err("revoke".into()),
    }
}

// Use the typed self peer. No target, fee, URL preview or draft mutation can
// be supplied by the webview. No automatic resend after an ambiguous timeout.
fn message(text: &str, random_id: i64) -> tl::functions::messages::SendMessage {
    tl::functions::messages::SendMessage {
        peer: tl::enums::InputPeer::PeerSelf,
        message: text.to_owned(),
        random_id,
        no_webpage: true,
        silent: true,
        background: false,
        clear_draft: false,
        reply_to: None,
        reply_markup: None,
        entities: None,
        schedule_date: None,
        schedule_repeat_period: None,
        send_as: None,
        noforwards: false,
        update_stickersets_order: false,
        invert_media: false,
        quick_reply_shortcut: None,
        effect: None,
        allow_paid_floodskip: false,
        allow_paid_stars: None,
        suggested_post: None,
        rich_message: None,
    }
}
fn photo(file: tl::enums::InputFile, random_id: i64) -> tl::functions::messages::SendMedia {
    tl::functions::messages::SendMedia {
        peer: tl::enums::InputPeer::PeerSelf,
        media: tl::types::InputMediaUploadedPhoto {
            file,
            spoiler: false,
            stickers: None,
            ttl_seconds: None,
            live_photo: false,
            video: None,
        }
        .into(),
        message: String::new(),
        random_id,
        silent: true,
        background: false,
        clear_draft: false,
        reply_to: None,
        reply_markup: None,
        entities: None,
        schedule_date: None,
        schedule_repeat_period: None,
        send_as: None,
        noforwards: false,
        update_stickersets_order: false,
        invert_media: false,
        quick_reply_shortcut: None,
        effect: None,
        allow_paid_floodskip: false,
        allow_paid_stars: None,
        suggested_post: None,
    }
}

enum Payload<'a> {
    Text(&'a str),
    Photo(&'a [u8]),
}

fn random_id() -> Result<i64, String> {
    let mut bytes = [0; 8];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "network")?;
    Ok(i64::from_le_bytes(bytes))
}

pub(crate) async fn send(
    app: &AppHandle,
    text: &str,
    expected_account: &str,
) -> Result<(), String> {
    if text.trim().is_empty() || text.encode_utf16().count() > 65536 {
        return Err("size".into());
    }
    deliver(app, Payload::Text(text), expected_account).await
}

pub(crate) fn validate_photo(png: &[u8]) -> Result<(), String> {
    if png.len() > 6 * 1024 * 1024 || !png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") {
        return Err("size".into());
    }
    Ok(())
}

pub(crate) async fn send_photo(
    app: &AppHandle,
    png: &[u8],
    expected_account: &str,
) -> Result<(), String> {
    validate_photo(png)?;
    deliver(app, Payload::Photo(png), expected_account).await
}

async fn deliver(
    app: &AppHandle,
    payload: Payload<'_>,
    expected_account: &str,
) -> Result<(), String> {
    let mut slot = LIVE.lock().await;
    let record = read(app)?.ok_or("changed")?;
    if record.uid.to_string() != expected_account {
        return Err("changed".into());
    }
    if COOLDOWN
        .lock()
        .unwrap()
        .is_some_and(|until| Instant::now() < until)
    {
        return Err("rate".into());
    }
    let result: Result<(), String> = async {
        if !matches!(slot.as_ref().map(|s|&s.stage),Some(Stage::Ready(uid)) if *uid==record.uid) {
            let mut live = Live::start(record.api, record.restore()?);
            let me = bounded(live.client.get_me()).await?;
            if me.is_bot() || me.id().bare_id() != Some(record.uid) {
                return Err("auth".into());
            }
            live.stage = Stage::Ready(record.uid);
            *slot = None;
            hold(&mut slot, live);
        }
        let live = slot.as_mut().ok_or("auth")?;
        match payload {
            Payload::Text(text) => {
                for (i, part) in crate::telegram::chunks(text).into_iter().enumerate() {
                    if i > 0 {
                        sleep(Duration::from_millis(1100)).await;
                    }
                    bounded(live.client.invoke(&message(part, random_id()?))).await?;
                }
            }
            Payload::Photo(mut png) => {
                let size = png.len();
                let upload = live
                    .client
                    .upload_stream(&mut png, size, "Fluely.png".into());
                let uploaded = timeout(LIMIT, upload)
                    .await
                    .map_err(|_| "network")?
                    .map_err(|error| {
                        match error
                            .into_inner()
                            .and_then(|inner| inner.downcast::<InvocationError>().ok())
                        {
                            Some(error) => rpc(*error),
                            None => "network".into(),
                        }
                    })?;
                bounded(live.client.invoke(&photo(uploaded.raw, random_id()?))).await?;
            }
        }
        live.touched = Instant::now();
        Ok(())
    }
    .await;
    if let Err(error) = &result {
        *slot = None;
        if error == "auth" {
            clear(app)?;
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_photo_is_uploaded_media_for_self_without_caption_or_fees() {
        let file: tl::enums::InputFile = tl::types::InputFile {
            id: 47,
            parts: 1,
            name: "Fluely.png".into(),
            md5_checksum: String::new(),
        }
        .into();
        let req = photo(file.clone(), 712);
        assert!(matches!(req.peer, tl::enums::InputPeer::PeerSelf));
        assert!(
            matches!(req.media,tl::enums::InputMedia::UploadedPhoto(image) if image.file==file && image.ttl_seconds.is_none())
        );
        assert!(
            req.message.is_empty()
                && !req.clear_draft
                && !req.allow_paid_floodskip
                && req.allow_paid_stars.is_none()
        );
        assert_eq!(req.random_id, 712);
    }
    #[test]
    fn saved_photo_size_and_format_checked_before_upload() {
        assert!(validate_photo(b"not a PNG").is_err());
        let mut data = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        data.resize(6 * 1024 * 1024, 0);
        assert!(validate_photo(&data).is_ok());
        data.push(0);
        assert!(validate_photo(&data).is_err());
    }
    #[test]
    fn saved_address_is_private_and_never_billable() {
        let req = message("Hello 🌎", 123);
        assert!(matches!(req.peer, tl::enums::InputPeer::PeerSelf));
        assert_eq!(req.message, "Hello 🌎");
        assert!(
            req.no_webpage
                && !req.clear_draft
                && !req.allow_paid_floodskip
                && req.allow_paid_stars.is_none()
        );
    }
    #[test]
    fn saved_mirror_keeps_order_and_individual_messages() {
        let messages = ["Питання".to_string(), "Відповідь 🟢".repeat(1250)];
        let sent: Vec<_> = messages
            .iter()
            .flat_map(|text| crate::telegram::chunks(text))
            .enumerate()
            .map(|(i, text)| message(text, i as i64 + 1))
            .collect();
        assert!(sent.len() > 2);
        assert_eq!(sent[0].message, messages[0]);
        assert_eq!(
            sent[1..]
                .iter()
                .map(|m| m.message.as_str())
                .collect::<String>(),
            messages[1]
        );
        assert!(sent
            .iter()
            .all(|m| matches!(m.peer, tl::enums::InputPeer::PeerSelf)
                && m.message.encode_utf16().count() <= 4096));
    }
    #[test]
    fn stored_session_restores_home_dc_without_personal_details() {
        let stored = Saved {
            api: 1,
            uid: 123,
            dc: 3,
            auth: STANDARD.encode([12u8; 256]),
        };
        let encoded = serde_json::to_string(&stored).unwrap();
        assert!(encoded.len() < 1024);
        let mut restored: Saved = serde_json::from_str(&encoded).unwrap();
        let data = restored.restore().unwrap();
        assert_eq!(data.home_dc, 3);
        assert_eq!(data.dc_options[&3].auth_key, Some([12; 256]));
        assert!(data.peer_infos.is_empty());
        restored.auth = "not-a-session".into();
        assert!(restored.restore().is_err());
    }
    #[test]
    fn malformed_login_rejected_before_network() {
        let hash = "a".repeat(32);
        assert!(validate(123, &hash, "+380000000000").is_ok());
        assert_eq!(validate(0, &hash, "+123456").unwrap_err(), "api");
        assert_eq!(validate(1, "bad", "+123456").unwrap_err(), "api");
        assert_eq!(validate(1, &hash, "not a phone").unwrap_err(), "phone");
    }
}
