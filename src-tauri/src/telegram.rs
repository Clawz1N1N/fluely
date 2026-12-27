//! Explicit, text-only Telegram sends. The chat webview never receives the token.
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::time::Duration;
use tauri::WebviewWindow;
use tauri_plugin_http::reqwest;
use tauri_plugin_keychain::{read_item, remove_item, save_item};

#[derive(Serialize, Deserialize)]
struct Bot {
    token: String,
    chat: String,
}

fn key(window: &WebviewWindow) -> Result<String, &'static str> {
    use tauri::Manager;
    let path = crate::app_paths::data_dir(window.app_handle()).map_err(|_| "store")?;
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

fn load(key: String) -> Result<Option<Bot>, &'static str> {
    read_item(key)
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

#[tauri::command]
pub async fn telegram_destination(window: WebviewWindow) -> Result<Option<String>, &'static str> {
    if !matches!(window.label(), "dashboard" | "answer") {
        return Err("denied");
    }
    Ok(load(key(&window)?)?.map(|b| b.chat))
}

#[tauri::command]
pub async fn telegram_configure(
    window: WebviewWindow,
    chat: Option<String>,
    token: Option<String>,
) -> Result<(), &'static str> {
    if window.label() != "dashboard" {
        return Err("denied");
    }
    let key = key(&window)?;
    let Some(chat) = chat else {
        return remove_item(key).map_err(|_| "store");
    };
    let chat = chat.trim().to_string();
    if !valid_chat(&chat) {
        return Err("chat");
    }
    let token = match token {
        Some(value) => value.trim().to_string(),
        None => load(key.clone())?.ok_or("token")?.token,
    };
    if !valid_token(&token) {
        return Err("token");
    }
    let value = serde_json::to_string(&Bot { token, chat }).map_err(|_| "store")?;
    save_item(key, value).map_err(|_| "store")
}

// Use UTF-16 units conservatively. Prefer whitespace and never split a surrogate pair.
fn chunks(mut text: &str) -> Vec<&str> {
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

async fn post(
    client: &reqwest::Client,
    url: &str,
    chat: &str,
    text: &str,
) -> Result<(), &'static str> {
    let body = json!({"chat_id":chat,"text":text,"link_preview_options":{"is_disabled":true}});
    // reqwest errors can include the entire token-bearing URL. Never propagate them.
    let response = client
        .post(url)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| "network")?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(|_| "network")?;
    let data = serde_json::from_slice::<serde_json::Value>(&bytes).unwrap_or_default();
    if status.is_success() && data["ok"] == true && data["result"]["message_id"].is_number() {
        return Ok(());
    }
    Err(
        match data["error_code"]
            .as_u64()
            .unwrap_or(status.as_u16() as u64)
        {
            401 | 404 => "token",
            400 | 403 => "chat",
            429 => "rate",
            _ => "network",
        },
    )
}

#[tauri::command]
pub async fn telegram_send(
    window: WebviewWindow,
    chat: String,
    text: String,
) -> Result<usize, Failure> {
    static SENDING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let fail = |code| Failure { code, sent: 0 };
    if window.label() != "answer" {
        return Err(fail("denied"));
    }
    let _guard = SENDING.try_lock().map_err(|_| fail("rate"))?;
    let bot = load(key(&window).map_err(fail)?)
        .map_err(fail)?
        .ok_or_else(|| fail("changed"))?;
    // Don't silently send to another destination if settings changed while previewing.
    if bot.chat != chat {
        return Err(fail("changed"));
    }
    if text.trim().is_empty() || text.encode_utf16().count() > 65536 {
        return Err(fail("size"));
    }
    let url = format!("https://api.telegram.org/bot{}/sendMessage", bot.token);
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| fail("network"))?;
    let parts = chunks(text.trim());
    for (sent, part) in parts.iter().enumerate() {
        if sent > 0 {
            tokio::time::sleep(Duration::from_millis(1100)).await;
        }
        post(&client, &url, &bot.chat, part)
            .await
            .map_err(|code| Failure { code, sent })?;
    }
    Ok(parts.len())
}

#[cfg(test)]
mod tests {
    use super::*;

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
