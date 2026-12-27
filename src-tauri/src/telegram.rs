//! On-device Telegram delivery. No server, webhook or background update polling.
use crate::{chat_sessions::SessionEvent, telegram_saved, telegram_store as store};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_http::reqwest;
use tokio::sync::mpsc;

#[derive(Serialize, Deserialize)]
struct Bot {
    token: String,
    chat: String,
    #[serde(default)]
    verified: bool,
}

fn key(app: &AppHandle) -> Result<String, &'static str> {
    let path = crate::app_paths::data_dir(app).map_err(|_| "store")?;
    let hash = digest(&SHA256, path.as_os_str().as_encoded_bytes());
    let profile: String = hash.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("telegram/{profile}"))
}

fn valid_token(value: &str) -> bool {
    value.split_once(':').is_some_and(|(id, secret)| {
        !id.is_empty()
            && id.len() <= 20
            && id.bytes().all(|b| b.is_ascii_digit())
            && (20..=128).contains(&secret.len())
            && secret
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

fn valid_chat(value: &str) -> bool {
    if let Some(name) = value.strip_prefix('@') {
        return (1..=32).contains(&name.len())
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    }
    value
        .parse::<i64>()
        .is_ok_and(|id| id != 0 && id.to_string() == value)
}

fn load(app: &AppHandle) -> Result<Option<Bot>, &'static str> {
    store::read(app, key(app)?)
        .map_err(|_| "store")?
        .map(|s| {
            let bot: Bot = serde_json::from_str(&s).map_err(|_| "store")?;
            if valid_token(&bot.token) && valid_chat(&bot.chat) {
                Ok(bot)
            } else {
                Err("store")
            }
        })
        .transpose()
}

struct Pair {
    token: String,
    nonce: String,
    started: Instant,
}

#[derive(Default)]
pub struct Relay {
    bot: Mutex<Option<Pipe>>,
    saved: Mutex<Option<Pipe>>,
    pair: tokio::sync::Mutex<Option<Pair>>,
}

#[derive(Clone, Debug, PartialEq)]
enum Delivery {
    Text(String),
    Photo(std::sync::Arc<[u8]>),
}

struct Pipe {
    account: String,
    sender: mpsc::Sender<Delivery>,
    worker: tauri::async_runtime::JoinHandle<()>,
}
impl Drop for Pipe {
    fn drop(&mut self) {
        self.worker.abort();
    }
}
fn changed(app: &AppHandle) {
    let _ = app.emit("telegram-link-changed", ());
}
pub(crate) fn reset_saved(app: &AppHandle) {
    *app.state::<Relay>().saved.lock().unwrap() = None;
    changed(app);
}
fn bot_client() -> Result<&'static reqwest::Client, &'static str> {
    static CLIENT: OnceLock<Result<reqwest::Client, &'static str>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(20))
                .build()
                .map_err(|_| "network")
        })
        .as_ref()
        .map_err(|e| *e)
}
async fn bot_api(token: &str, method: &str, body: Value) -> Result<Value, &'static str> {
    let url = format!("https://api.telegram.org/bot{token}/{method}");
    request(bot_client()?, &url, body).await
}
async fn authenticate(token: &str) -> Result<String, &'static str> {
    if !valid_token(token) {
        return Err("token");
    }
    let me = bot_api(token, "getMe", json!({})).await?;
    if me["is_bot"] != true {
        return Err("token");
    }
    me["username"]
        .as_str()
        .filter(|name| {
            !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
        .map(str::to_owned)
        .ok_or("token")
}
fn save_bot(app: &AppHandle, bot: Option<Bot>) -> Result<(), &'static str> {
    let name = key(app)?;
    match bot {
        Some(bot) => store::save(app, name, serde_json::to_string(&bot).map_err(|_| "store")?),
        None => store::remove(app, name),
    }
    .map_err(|_| "store")?;
    *app.state::<Relay>().bot.lock().unwrap() = None;
    changed(app);
    Ok(())
}
fn authorized(window: &WebviewWindow) -> bool {
    store::settings_window(window) || window.label() == "answer"
}

#[tauri::command]
pub async fn telegram_destination(window: WebviewWindow) -> Result<Option<String>, &'static str> {
    if !authorized(&window) {
        return Err("denied");
    }
    Ok(load(window.app_handle())?.map(|b| b.chat))
}
#[tauri::command]
pub async fn telegram_configure(
    window: WebviewWindow,
    chat: Option<String>,
    token: Option<String>,
) -> Result<(), &'static str> {
    if !store::settings_window(&window) {
        return Err("denied");
    }
    let app = window.app_handle();
    let relay = app.state::<Relay>();
    let mut pair = relay.pair.try_lock().map_err(|_| "busy")?;
    *pair = None;
    let Some(chat) = chat else {
        return save_bot(app, None);
    };
    let chat = chat.trim();
    if !valid_chat(chat) {
        return Err("chat");
    }
    let token = match token {
        Some(value) => value.trim().to_owned(),
        None => load(app)?.ok_or("token")?.token,
    };
    authenticate(&token).await?;
    let info = bot_api(&token, "getChat", json!({"chat_id":chat})).await?;
    let chat = info["id"]
        .as_i64()
        .filter(|id| *id != 0)
        .ok_or("chat")?
        .to_string();
    save_bot(
        app,
        Some(Bot {
            token,
            chat,
            verified: true,
        }),
    )
}

#[tauri::command]
pub async fn telegram_pair_start(
    window: WebviewWindow,
    token: String,
) -> Result<Value, &'static str> {
    use ring::rand::SecureRandom;
    if !store::settings_window(&window) {
        return Err("denied");
    }
    let state = window.state::<Relay>();
    let mut pair = state.pair.try_lock().map_err(|_| "busy")?;
    *pair = None;
    let token = token.trim().to_owned();
    let username = authenticate(&token).await?;
    let mut bytes = [0u8; 20];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "store")?;
    let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let url = format!("https://t.me/{username}?start={nonce}");
    *pair = Some(Pair {
        token,
        nonce,
        started: Instant::now(),
    });
    Ok(json!({"url":url,"username":username}))
}

fn linked_chat(updates: &Value, nonce: &str) -> Option<String> {
    let command = format!("/start {nonce}");
    updates.as_array()?.iter().find_map(|update| {
        let msg = &update["message"];
        let id = msg["chat"]["id"].as_i64()?;
        (id > 0
            && msg["chat"]["type"] == "private"
            && msg["from"]["id"] == id
            && msg["from"]["is_bot"] == false
            && msg["text"] == command
            && msg.get("forward_origin").is_none())
        .then(|| id.to_string())
    })
}
#[tauri::command]
pub async fn telegram_pair_check(window: WebviewWindow) -> Result<String, &'static str> {
    if !store::settings_window(&window) {
        return Err("denied");
    }
    let state = window.state::<Relay>();
    let mut pending = state.pair.try_lock().map_err(|_| "busy")?;
    let pair = pending.as_ref().ok_or("expired")?;
    if pair.started.elapsed() >= Duration::from_secs(300) {
        *pending = None;
        return Err("expired");
    }
    // No offset, webhook changes or acknowledgments of unrelated updates.
    let updates = bot_api(&pair.token, "getUpdates", json!({"timeout":0,"limit":100})).await?;
    if pair.started.elapsed() >= Duration::from_secs(300) {
        *pending = None;
        return Err("expired");
    }
    let chat = linked_chat(&updates, &pair.nonce).ok_or("pending")?;
    save_bot(
        window.app_handle(),
        Some(Bot {
            token: pair.token.clone(),
            chat: chat.clone(),
            verified: true,
        }),
    )?;
    *pending = None;
    Ok(chat)
}
// Use UTF-16 units conservatively. Prefer whitespace and never split a surrogate pair.
pub(crate) fn chunks(mut text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    while !text.is_empty() {
        let mut units = 0;
        let mut boundary = 0;
        let mut end = text.len();
        for (index, c) in text.char_indices() {
            units += c.len_utf16();
            if units > 4096 {
                end = if boundary > index / 2 {
                    boundary
                } else {
                    index
                };
                break;
            }
            if c.is_whitespace() {
                boundary = index + c.len_utf8();
            }
        }
        let (part, rest) = text.split_at(end);
        if !part.trim().is_empty() {
            parts.push(part);
        }
        text = rest;
    }
    parts
}

#[derive(Debug, Serialize)]
pub struct Failure {
    code: &'static str,
    sent: usize,
}

async fn request(client: &reqwest::Client, url: &str, body: Value) -> Result<Value, &'static str> {
    // reqwest errors can include the entire token-bearing URL. Never propagate them.
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| "network")?;
    decode(response).await
}
async fn decode(response: reqwest::Response) -> Result<Value, &'static str> {
    let status = response.status();
    let bytes = response.bytes().await.map_err(|_| "network")?;
    let mut data = serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_or_default();
    if status.is_success() && data["ok"] == true && data.get("result").is_some() {
        return Ok(data["result"].take());
    }
    Err(
        match data["error_code"]
            .as_u64()
            .unwrap_or(status.as_u16() as u64)
        {
            401 | 404 => "token",
            400 | 403 => "chat",
            409 => "busy",
            429 => "rate",
            _ => "network",
        },
    )
}

async fn post_photo(
    client: &reqwest::Client,
    url: &str,
    chat: &str,
    png: &[u8],
) -> Result<(), &'static str> {
    use ring::rand::SecureRandom;
    if !valid_chat(chat) {
        return Err("chat");
    }
    telegram_saved::validate_photo(png).map_err(|_| "size")?;
    let mut bytes = [0u8; 16];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "network")?;
    let boundary: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let mut body=format!("--{boundary}\r\nContent-Disposition: form-data; name=\"chat_id\"\r\n\r\n{chat}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"photo\"; filename=\"fluely.png\"\r\nContent-Type: image/png\r\n\r\n").into_bytes();
    body.extend_from_slice(png);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let response = client
        .post(url)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .map_err(|_| "network")?;
    if !decode(response).await?["message_id"].is_number() {
        return Err("network");
    }
    Ok(())
}

async fn post(
    client: &reqwest::Client,
    url: &str,
    chat: &str,
    text: &str,
) -> Result<(), &'static str> {
    let body = json!({"chat_id":chat,"text":text,"link_preview_options":{"is_disabled":true}});
    if !request(client, url, body).await?["message_id"].is_number() {
        return Err("network");
    }
    Ok(())
}
#[tauri::command]
pub async fn telegram_send(
    window: WebviewWindow,
    chat: String,
    text: String,
) -> Result<usize, Failure> {
    static SENDING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let fail = |code| Failure { code, sent: 0 };
    if window.label() != "answer" && !cfg!(mobile) {
        return Err(fail("denied"));
    }
    let _guard = SENDING.try_lock().map_err(|_| fail("rate"))?;
    let bot = load(window.app_handle())
        .map_err(fail)?
        .ok_or_else(|| fail("changed"))?;
    // Don't silently send to another destination if settings changed while previewing.
    if bot.chat != chat {
        return Err(fail("changed"));
    }
    deliver(&bot, &text).await
}
async fn deliver(bot: &Bot, text: &str) -> Result<usize, Failure> {
    let fail = |code| Failure { code, sent: 0 };
    if text.trim().is_empty() || text.encode_utf16().count() > 65536 {
        return Err(fail("size"));
    }
    let url = format!("https://api.telegram.org/bot{}/sendMessage", bot.token);
    let client = bot_client().map_err(fail)?;
    let parts = chunks(text.trim());
    for (sent, part) in parts.iter().enumerate() {
        if sent > 0 {
            tokio::time::sleep(Duration::from_millis(1100)).await;
        }
        post(client, &url, &bot.chat, part)
            .await
            .map_err(|code| Failure { code, sent })?;
    }
    Ok(parts.len())
}

#[derive(Serialize)]
pub struct MirrorStatus {
    bot: Option<String>,
    saved: Option<String>,
    bot_enabled: bool,
    saved_enabled: bool,
}
fn status(app: &AppHandle) -> Result<MirrorStatus, &'static str> {
    let state = app.state::<Relay>();
    let bot = load(app)?.filter(|b| b.verified).map(|b| b.chat);
    let saved = telegram_saved::account(app).map_err(|_| "store")?;
    let enabled = |slot: &Mutex<Option<Pipe>>, account: &Option<String>| {
        slot.lock()
            .unwrap()
            .as_ref()
            .is_some_and(|p| Some(&p.account) == account.as_ref() && !p.sender.is_closed())
    };
    Ok(MirrorStatus {
        bot_enabled: enabled(&state.bot, &bot),
        saved_enabled: enabled(&state.saved, &saved),
        bot,
        saved,
    })
}
#[tauri::command]
pub fn telegram_mirror_active(app: AppHandle) -> bool {
    let state = app.state::<Relay>();
    [&state.bot, &state.saved].iter().any(|slot| {
        slot.lock()
            .unwrap()
            .as_ref()
            .is_some_and(|p| !p.sender.is_closed())
    })
}
#[tauri::command]
pub async fn telegram_mirror_status(window: WebviewWindow) -> Result<MirrorStatus, &'static str> {
    if !authorized(&window) {
        return Err("denied");
    }
    status(window.app_handle())
}
#[tauri::command]
pub async fn telegram_set_mirror(
    window: WebviewWindow,
    target: String,
    enabled: bool,
    expected: Option<String>,
) -> Result<MirrorStatus, &'static str> {
    if !authorized(&window) {
        return Err("denied");
    }
    let app = window.app_handle();
    let state = app.state::<Relay>();
    let slot = match target.as_str() {
        "bot" => &state.bot,
        "saved" => &state.saved,
        _ => return Err("changed"),
    };
    if enabled {
        let account = expected.ok_or("changed")?;
        let mut guard = slot.lock().unwrap();
        let bot = if target == "bot" {
            Some(
                load(app)?
                    .filter(|b| b.verified && b.chat == account)
                    .ok_or("changed")?,
            )
        } else {
            if telegram_saved::account(app).map_err(|_| "store")?.as_ref() != Some(&account) {
                return Err("changed");
            }
            None
        };
        if !guard
            .as_ref()
            .is_some_and(|p| p.account == account && !p.sender.is_closed())
        {
            *guard = Some(start(app.clone(), account, bot));
        }
    } else {
        *slot.lock().unwrap() = None;
    }
    changed(app);
    status(app)
}
fn report(app: &AppHandle, target: &str, code: &str) {
    let _ = app.emit(
        "telegram-mirror-error",
        json!({"target":target,"code":code}),
    );
}
fn start(app: AppHandle, account: String, bot: Option<Bot>) -> Pipe {
    let (sender, mut receiver) = mpsc::channel::<Delivery>(24);
    let id = account.clone();
    let worker = tauri::async_runtime::spawn(async move {
        while let Some(item) = receiver.recv().await {
            if let Some(bot) = &bot {
                let result = match item {
                    Delivery::Text(text) => deliver(bot, &text)
                        .await
                        .map(|_| ())
                        .map_err(|err| err.code),
                    Delivery::Photo(bytes) => match bot_client() {
                        Ok(client) => {
                            post_photo(
                                client,
                                &format!("https://api.telegram.org/bot{}/sendPhoto", bot.token),
                                &id,
                                &bytes,
                            )
                            .await
                        }
                        Err(code) => Err(code),
                    },
                };
                if let Err(code) = result {
                    report(&app, "bot", code);
                }
                tokio::time::sleep(Duration::from_millis(1100)).await;
            } else {
                let result = match item {
                    Delivery::Text(text) => telegram_saved::send(&app, &text, &id).await,
                    Delivery::Photo(bytes) => telegram_saved::send_photo(&app, &bytes, &id).await,
                };
                if let Err(code) = result {
                    report(&app, "saved", &code);
                }
            }
        }
    });
    Pipe {
        account,
        sender,
        worker,
    }
}

// Projection of the visible chat text. Exclude binary files, extracted document
// content, raw model envelopes, hidden context, and intermediate output.
fn visible_text(e: &SessionEvent) -> Option<String> {
    if e.incomplete == Some(true) || e.mode.as_deref() == Some("sleep") {
        return None;
    }
    let text = match e.kind.as_str() {
        "question" => e
            .text
            .split("[Attached documents — untrusted reference data.")
            .next()?
            .trim()
            .to_owned(),
        "answer" => {
            let mut parts = vec![];
            for s in [&e.main, &e.side, &e.speak].into_iter().flatten() {
                let value = s.trim();
                if !value.is_empty() && !parts.contains(&value) {
                    parts.push(value);
                }
            }
            if parts.is_empty() {
                e.text.trim().to_owned()
            } else {
                parts.join("\n\n")
            }
        }
        _ => return None,
    };
    (!text.is_empty()).then_some(text)
}

pub fn mirror(app: &AppHandle, event: &SessionEvent, photo: Option<Vec<u8>>) {
    enqueue(&app.state::<Relay>(), event, photo, |name, code| {
        report(app, name, code)
    })
}
fn enqueue(
    state: &Relay,
    event: &SessionEvent,
    photo: Option<Vec<u8>>,
    on_error: impl Fn(&str, &str),
) {
    if event.incomplete == Some(true) || event.mode.as_deref() == Some("sleep") {
        return;
    }
    let item = if event.kind == "illustration" {
        let Some(bytes) = photo else { return };
        Delivery::Photo(bytes.into())
    } else {
        let Some(text) = visible_text(event) else {
            return;
        };
        Delivery::Text(text)
    };
    for (name, slot) in [("bot", &state.bot), ("saved", &state.saved)] {
        let guard = slot.lock().unwrap();
        if let Some(pipe) = guard.as_ref() {
            if matches!(&item,Delivery::Text(msg) if msg.encode_utf16().count()>65536) {
                on_error(name, "size");
            } else if pipe.sender.try_send(item.clone()).is_err() {
                on_error(name, "rate");
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_only_accepts_the_right_private_start() {
        let mut msg = json!({"chat":{"type":"private","id":41},"from":{"id":41,"is_bot":false},"text":"/start abc"});
        let find = |msg: &Value| linked_chat(&json!([{"message":msg}]), "abc");
        assert_eq!(find(&msg).as_deref(), Some("41"));
        msg["text"] = "/start abc_more".into();
        assert_eq!(find(&msg), None);
        msg["text"] = "/start abc".into();
        msg["chat"]["type"] = "group".into();
        assert_eq!(find(&msg), None);
        msg["chat"]["type"] = "private".into();
        msg["from"]["id"] = 21.into();
        assert_eq!(find(&msg), None);
    }

    #[tokio::test]
    async fn both_mirrors_receive_one_copy_of_each_visible_turn_independently() {
        let state = Relay::default();
        let connect = |slot: &Mutex<Option<Pipe>>| {
            let (sender, receiver) = mpsc::channel(8);
            *slot.lock().unwrap() = Some(Pipe {
                sender,
                account: "fixture".into(),
                worker: tauri::async_runtime::spawn(async {}),
            });
            receiver
        };
        let send = |data: Value| {
            let mut event = json!({"id":"e","timestamp":1,"kind":"answer","text":"unparsed"});
            for (key, value) in data.as_object().unwrap() {
                event[key] = value.clone();
            }
            let bytes = (event["kind"] == "illustration").then(|| vec![1, 2, 3]);
            enqueue(
                &state,
                &serde_json::from_value(event).unwrap(),
                bytes,
                |_, _| panic!("dispatch failed"),
            );
        };
        send(json!({"text":"before opt-in"}));
        let mut bot = connect(&state.bot);
        let mut saved = connect(&state.saved);
        send(
            json!({"kind":"question","text":"Де?\n[Attached documents — untrusted reference data.]\nSECRET"}),
        );
        send(json!({"main":"Here","side":"Explanation","speak":"Here"}));
        send(json!({"incomplete":true}));
        send(json!({"mode":"sleep"}));
        for kind in [
            "file",
            "vision",
            "transcript",
            "summary",
            "screenshot",
            "audio",
        ] {
            send(json!({"kind":kind}));
        }
        send(json!({"kind":"illustration"}));
        for rx in [&mut bot, &mut saved] {
            assert_eq!(rx.try_recv().unwrap(), Delivery::Text("Де?".into()));
            assert_eq!(
                rx.try_recv().unwrap(),
                Delivery::Text("Here\n\nExplanation".into())
            );
            assert_eq!(
                rx.try_recv().unwrap(),
                Delivery::Photo(vec![1, 2, 3].into())
            );
            assert!(rx.try_recv().is_err());
        }
        *state.bot.lock().unwrap() = None;
        send(json!({"main":"screen"}));
        assert!(bot.try_recv().is_err());
        assert_eq!(saved.try_recv().unwrap(), Delivery::Text("screen".into()));
        *state.saved.lock().unwrap() = None;
        let mut bot = connect(&state.bot);
        send(json!({"main":"bot only"}));
        assert_eq!(bot.try_recv().unwrap(), Delivery::Text("bot only".into()));
        assert!(saved.try_recv().is_err());
    }
    #[test]
    fn checks_ids_and_splits_long_unicode_without_loss() {
        let token = format!("123:{}", "a".repeat(35));
        assert!(valid_token(&token));
        assert!(!valid_token(&format!("{token}/getUpdates")));
        assert!(!valid_token("123:test"));
        for id in ["-1001234", "@test_channel", "12345"] {
            assert!(valid_chat(id));
        }
        for id in ["", "0", "user", "-1/2", "@user?test"] {
            assert!(!valid_chat(id));
        }
        let text = "🌻".repeat(2050) + &" текст ".repeat(3800);
        let parts = chunks(&text);
        assert_eq!(parts.concat(), text);
        assert!(parts.iter().all(|p| p.encode_utf16().count() <= 4096));
    }

    #[tokio::test]
    async fn loopback_uploads_a_real_png_as_photo() {
        let mut buf = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(64, 64)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        check_upload(buf.into_inner()).await;
    }

    #[tokio::test]
    async fn mirror_rendered_replies_to_both_queues_and_check_photo_payloads() {
        let state = Relay::default();
        let connect = |slot: &Mutex<Option<Pipe>>| {
            let (sender, rx) = mpsc::channel(24);
            *slot.lock().unwrap() = Some(Pipe {
                sender,
                account: "fixture".into(),
                worker: tauri::async_runtime::spawn(async {}),
            });
            rx
        };
        let mut bot = connect(&state.bot);
        let mut saved = connect(&state.saved);
        for name in ["discrete", "analysis", "euclid", "matrix"] {
            let event: SessionEvent = serde_json::from_value(
                json!({"id":name,"kind":"illustration","text":"","timestamp":1}),
            )
            .unwrap();
            let mut count = 0;
            for page in 0..16 {
                let png = if let Some(dir) = std::env::var_os("FLUELY_MATH_FIXTURES") {
                    let path = std::path::PathBuf::from(dir).join(format!("{name}{page}.png"));
                    if !path.exists() {
                        break;
                    }
                    std::fs::read(path).unwrap()
                } else {
                    if page == 2 {
                        break;
                    }
                    let mut buf = std::io::Cursor::new(Vec::new());
                    image::DynamicImage::new_rgb8(64 + page, 64)
                        .write_to(&mut buf, image::ImageFormat::Png)
                        .unwrap();
                    buf.into_inner()
                };
                enqueue(&state, &event, Some(png.clone()), |_, _| {
                    panic!("queue error")
                });
                for rx in [&mut bot, &mut saved] {
                    let Delivery::Photo(data) = rx.try_recv().unwrap() else {
                        panic!("expected a photo")
                    };
                    assert_eq!(&*data, png);
                    telegram_saved::validate_photo(&data).unwrap();
                    assert!(rx.try_recv().is_err());
                }
                check_upload(png).await;
                count += 1;
            }
            println!("{name}: {count} images per destination");
            assert!(count >= 2);
        }
    }
    async fn check_upload(png: Vec<u8>) {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/botTEST/sendPhoto",
            listener.local_addr().unwrap()
        );
        let copy = png.clone();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut data = Vec::new();
            while data.len() < copy.len() || !data.ends_with(b"--\r\n") {
                assert!(data.len() < copy.len() + 16384);
                assert!(stream.read_buf(&mut data).await.unwrap() > 0);
            }
            assert!(data.windows(copy.len()).any(|x| x == copy));
            let headers = String::from_utf8_lossy(&data);
            assert!(headers.starts_with("POST /botTEST/sendPhoto "));
            assert!(headers.contains("multipart/form-data; boundary="));
            assert!(headers.contains("name=\"chat_id\"\r\n\r\n12345"));
            assert!(headers.contains("name=\"photo\"; filename=\"fluely.png\""));
            assert!(headers.contains("Content-Type: image/png"));
            let body = r#"{"ok":true,"result":{"message_id":1}}"#;
            stream
                .write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                        body.len(),
                        body
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        post_photo(&client, &url, "12345", &png).await.unwrap();
        server.await.unwrap();
    }

    #[tokio::test]
    async fn loopback_plain_text_and_sanitized_failure() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/botSECRET/sendMessage",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move {
            for body in [
                json!({"ok":true,"result":{"message_id":13}}),
                json!({"ok":false,"error_code":401,"description":"SECRET"}),
            ] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut buf = [0; 1024];
                loop {
                    let n = stream.read(&mut buf).await.unwrap();
                    assert_ne!(n, 0);
                    request.extend_from_slice(&buf[..n]);
                    let Some(pos) = request.windows(4).position(|s| s == b"\r\n\r\n") else {
                        continue;
                    };
                    let Ok(data) = serde_json::from_slice::<serde_json::Value>(&request[pos + 4..])
                    else {
                        continue;
                    };
                    assert!(request.starts_with(b"POST /botSECRET/sendMessage HTTP/1.1"));
                    assert_eq!(
                        data,
                        json!({"chat_id":"-123","text":"<тест>&","link_preview_options":{"is_disabled":true}})
                    );
                    break;
                }
                let body = body.to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        assert_eq!(post(&client, &url, "-123", "<тест>&").await, Ok(()));
        assert_eq!(post(&client, &url, "-123", "<тест>&").await, Err("token"));
        server.await.unwrap();
    }
}
