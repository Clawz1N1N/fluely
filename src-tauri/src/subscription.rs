//! Account-backed requests use the publisher's CLI and its own sign-in.
use base64::Engine;
use serde_json::Value;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::Command,
    sync::Mutex,
};

mod limits;
mod rpc;
use limits::{Limit, LimitCache};

#[derive(Default)]
pub struct SubscriptionState {
    login: Mutex<()>,
    request: Mutex<()>,
    active: rpc::Active,
    codex: rpc::Pool,
    google: rpc::Pool,
    google_limits: LimitCache,
    codex_limits: LimitCache,
}

fn codex_binary() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        let bundled = std::env::var_os("LOCALAPPDATA")
            .map(|root| PathBuf::from(root).join("OpenAI").join("Codex").join("bin"));
        if let Some(root) = bundled {
            let latest = std::fs::read_dir(root)
                .into_iter()
                .flatten()
                .flatten()
                .filter(|item| !item.file_name().to_string_lossy().starts_with('.'))
                .map(|item| item.path().join("codex.exe"))
                .filter(|path| path.is_file())
                .max_by_key(|path| path.metadata().and_then(|meta| meta.modified()).ok());
            if let Some(path) = latest {
                return Ok(path);
            }
        }
        if let Some(root) = std::env::var_os("APPDATA") {
            let vendor =
                PathBuf::from(root).join(r"npm\node_modules\@openai\codex\node_modules\@openai");
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            let triple = if cfg!(target_arch = "aarch64") {
                "aarch64-pc-windows-msvc"
            } else {
                "x86_64-pc-windows-msvc"
            };
            let path = vendor
                .join(format!("codex-win32-{arch}"))
                .join("vendor")
                .join(triple)
                .join("bin")
                .join("codex.exe");
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    path_binary(if cfg!(windows) { "codex.exe" } else { "codex" })
        .ok_or_else(|| "Install the official Codex CLI to use a ChatGPT subscription.".into())
}

fn path_binary(name: &str) -> Option<PathBuf> {
    std::env::var_os("PATH")
        .into_iter()
        .flat_map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(name))
        .find(|path| path.is_file())
}

fn command(binary: &Path) -> Command {
    let mut cli = Command::new(binary);
    for var in [
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "CODEX_ACCESS_TOKEN",
        "OPENAI_BASE_URL",
        "GOOGLE_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "GOOGLE_GENAI_USE_GCA",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_CLOUD_LOCATION",
        "GOOGLE_CLOUD_API_KEY",
        "GOOGLE_OAUTH_ACCESS_TOKEN",
    ] {
        cli.env_remove(var);
    }
    cli.env("NO_COLOR", "1").kill_on_drop(true);
    #[cfg(windows)]
    {
        cli.creation_flags(0x08000000);
    }
    cli
}

// Some Windows installations protect the desktop Codex profile from writes
// by other applications. Never copy login files or alter its permissions.
// The official CLI owns a separate sign-in when its usual home is read-only.
fn codex_process(binary: &Path) -> Result<Command, String> {
    let mut cli = command(binary);
    if let Some(home) = codex_home_override()? {
        cli.env("CODEX_HOME", home);
    }
    Ok(cli)
}

#[cfg(not(windows))]
fn codex_home_override() -> Result<Option<PathBuf>, String> {
    Ok(None)
}

#[cfg(windows)]
fn codex_home_override() -> Result<Option<PathBuf>, String> {
    use std::sync::OnceLock;
    static HOME: OnceLock<Option<PathBuf>> = OnceLock::new();
    if let Some(home) = HOME.get() {
        return Ok(home.clone());
    }
    let configured = std::env::var_os("CODEX_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".codex")));
    let blocked = configured.is_some_and(|root| {
        let tmp = root.join("tmp").join("arg0-windows");
        let base = if tmp.is_dir() { tmp } else { root };
        if !base.is_dir() {
            return false;
        }
        let probe = base.join(format!(".fluely-access-{}", std::process::id()));
        match std::fs::create_dir(&probe) {
            Ok(()) => {
                let _ = std::fs::remove_dir(probe);
                false
            }
            Err(error) => error.kind() == std::io::ErrorKind::PermissionDenied,
        }
    });
    let home = if blocked {
        let local = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or("Windows local app data is unavailable.")?;
        let dir = local.join("com.clawz1n1n.fluely").join("codex");
        // Never store sign-in data in a portable executable directory, shared
        // folder or test profile if the OS also restricts local app data.
        // Windows may allow the official CLI to use its own profile even
        // when Fluely cannot create directories. Let the CLI decide.
        match std::fs::create_dir_all(&dir) {
            Ok(()) => Some(dir),
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => None,
            Err(_) => return Err("Windows could not prepare a separate Codex profile.".into()),
        }
    } else {
        None
    };
    Ok(HOME.get_or_init(|| home).clone())
}

async fn chatgpt_signed_in(binary: &Path) -> Result<bool, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(12),
        codex_process(binary)?
            .args(["login", "status"])
            .stdin(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| "Codex did not report login status in time.")?
    .map_err(|error| format!("Read Codex login status: {error}"))?;
    let status = [output.stdout, output.stderr].concat();
    Ok(output.status.success()
        && String::from_utf8_lossy(&status)
            .lines()
            .any(|line| line.trim() == "Logged in using ChatGPT"))
}

#[tauri::command]
pub async fn chatgpt_subscription_status() -> Result<bool, String> {
    chatgpt_signed_in(&codex_binary()?).await
}

#[tauri::command]
pub async fn sign_in_chatgpt_subscription(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<bool, String> {
    if window.label() != "dashboard" {
        return Err("Open AI settings to connect ChatGPT.".into());
    }
    let state = app.state::<SubscriptionState>();
    let _login = state
        .login
        .try_lock()
        .map_err(|_| "ChatGPT sign-in is already open.")?;
    let binary = codex_binary()?;
    if chatgpt_signed_in(&binary).await? {
        state.codex_limits.invalidate();
        return Ok(true);
    }
    let exit = tokio::time::timeout(
        Duration::from_secs(240),
        codex_process(&binary)?
            .arg("login")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status(),
    )
    .await
    .map_err(|_| "ChatGPT sign-in timed out.")?
    .map_err(|error| format!("Start Codex login: {error}"))?;
    if !exit.success() {
        return Err("ChatGPT sign-in did not complete.".into());
    }
    state.codex_limits.invalidate();
    chatgpt_signed_in(&binary).await
}

struct RequestFiles {
    path: PathBuf,
}

impl Drop for RequestFiles {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.path);
    }
}

fn request_files(app: &AppHandle) -> Result<RequestFiles, String> {
    let cache = crate::app_paths::cache_dir(app)?.join("subscription");
    std::fs::create_dir_all(&cache).map_err(|error| error.to_string())?;
    let mut random = [0u8; 16];
    use ring::rand::SecureRandom;
    ring::rand::SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| "Cannot generate a private request directory.")?;
    let name: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let path = cache.join(name);
    std::fs::create_dir(&path).map_err(|error| error.to_string())?;
    Ok(RequestFiles { path })
}

fn valid_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn option_id(value: Option<&str>) -> Result<Option<&str>, String> {
    match value.map(str::trim) {
        None | Some("") => Ok(None),
        Some(id) if valid_id(id) => Ok(Some(id)),
        _ => Err("Invalid subscription model or reasoning effort.".into()),
    }
}

fn google_binary() -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "agy.exe" } else { "agy" };
    path_binary(name).or_else(|| {
        #[cfg(windows)]
        if let Some(root) = std::env::var_os("LOCALAPPDATA") {
            let path = PathBuf::from(root).join("agy").join("bin").join(name);
            if path.is_file() {
                return Some(path);
            }
        }
        let root = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
        let path = PathBuf::from(root).join(".local").join("bin").join(name);
        path.is_file().then_some(path)
    }).ok_or_else(|| "Install Google Antigravity CLI 1.5.22 or later and sign in there with your Google account.".into())
}

async fn google_quota(binary: &Path) -> Result<Option<Vec<Limit>>, String> {
    // A cold start of agy usage can take over 15 seconds on Windows.
    let output = tokio::time::timeout(
        Duration::from_secs(45),
        command(binary)
            .args(["usage", "--json"])
            .stdin(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| "Google Antigravity did not report account quota in time.")?
    .map_err(|error| format!("Read Google account quota: {error}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let quota = serde_json::from_slice::<Value>(&output.stdout).ok();
    Ok(quota
        .filter(|value| {
            (value.is_object() || value.is_array())
                && !value
                    .as_object()
                    .is_some_and(|entries| entries.is_empty() || entries.contains_key("error"))
                && !value.as_array().is_some_and(|entries| entries.is_empty())
                && !matches!(value["status"].as_str(), Some("ERROR" | "FAILED" | "error"))
        })
        .map(|value| limits::google(&value)))
}

#[tauri::command]
pub async fn google_subscription_status(app: AppHandle) -> Result<bool, String> {
    let binary = google_binary()?;
    let state = app.state::<SubscriptionState>();
    Ok(state
        .google_limits
        .read(google_quota(&binary))
        .await?
        .is_some())
}

#[tauri::command]
pub async fn subscription_limits(app: AppHandle, provider: String) -> Result<Vec<Limit>, String> {
    let state = app.state::<SubscriptionState>();
    let limits = match provider.as_str() {
        "google" => {
            state
                .google_limits
                .read(google_quota(&google_binary()?))
                .await?
        }
        "chatgpt" => {
            state
                .codex_limits
                .read(async {
                    if let Some(usage) = rpc::quota(&state).await {
                        return Ok(Some(usage));
                    }
                    let files = request_files(&app)?;
                    let cli = codex_process(&codex_binary()?)?;
                    tokio::time::timeout(
                        Duration::from_secs(20),
                        limits::codex_usage(cli, &files.path),
                    )
                    .await
                    .map_err(|_| "Quota unavailable")?
                    .map(Some)
                })
                .await?
        }
        _ => return Err("Unknown subscription provider.".into()),
    };
    Ok(limits.unwrap_or_default())
}

#[derive(Clone, serde::Serialize)]
pub struct SubscriptionModel {
    id: String,
    name: String,
    efforts: Vec<String>,
    supports_images: bool,
    supports_audio: bool,
    is_default: bool,
}

fn values(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn model_entry(id: &Value, name: &Value, efforts: Vec<String>) -> Option<SubscriptionModel> {
    let id = id.as_str().filter(|id| valid_id(id))?;
    Some(SubscriptionModel {
        id: id.into(),
        name: name.as_str().unwrap_or(id).into(),
        efforts,
        supports_images: true,
        supports_audio: false,
        is_default: false,
    })
}

fn codex_models(catalog: &Value) -> Vec<SubscriptionModel> {
    values(&catalog["data"])
        .filter(|entry| entry["hidden"] != true)
        .filter_map(|entry| {
            let efforts = values(&entry["supportedReasoningEfforts"])
                .filter_map(|opt| opt["reasoningEffort"].as_str())
                .filter(|id| valid_id(id))
                .map(str::to_owned)
                .collect();
            let mut model = model_entry(&entry["model"], &entry["displayName"], efforts)?;
            model.supports_images = values(&entry["inputModalities"]).any(|m| m == "image");
            model.supports_audio = values(&entry["inputModalities"]).any(|m| m == "audio");
            model.is_default = entry["isDefault"] == true;
            Some(model)
        })
        .collect()
}

fn google_models(session: &Value) -> Vec<SubscriptionModel> {
    let options = |id: &str| {
        values(&session["configOptions"])
            .find(|entry| entry["id"] == id)
            .into_iter()
            .flat_map(|entry| values(&entry["options"]))
    };
    let efforts: Vec<_> = options("thought_level")
        .filter_map(|option| option["value"].as_str())
        .filter(|id| valid_id(id))
        .map(str::to_owned)
        .collect();
    options("model")
        .filter_map(|entry| model_entry(&entry["value"], &entry["name"], efforts.clone()))
        .collect()
}

#[tauri::command]
pub async fn subscription_models(
    app: AppHandle,
    provider: String,
) -> Result<Vec<SubscriptionModel>, String> {
    rpc::models(&app, rpc::Provider::parse(&provider)?).await
}

#[tauri::command]
pub async fn warm_subscription(
    app: AppHandle,
    window: WebviewWindow,
    provider: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can warm a subscription client.".into());
    }
    subscription_models(app, provider).await.map(|_| ())
}

#[tauri::command]
pub async fn cancel_subscription(
    app: AppHandle,
    window: WebviewWindow,
    request_id: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can cancel subscription requests.".into());
    }
    rpc::cancel(&app.state::<SubscriptionState>(), request_id).await
}

#[tauri::command]
pub async fn ask_chatgpt_subscription(
    app: AppHandle,
    window: WebviewWindow,
    prompt: String,
    images: Vec<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    on_chunk: Option<tauri::ipc::JavaScriptChannelId>,
    request_id: Option<String>,
    audio: Option<Vec<rpc::Audio>>,
) -> Result<String, String> {
    rpc::ask(
        &app,
        &window,
        rpc::Provider::Codex,
        request_id,
        rpc::Prompt {
            text: prompt,
            images,
            model,
            effort: reasoning_effort,
            audio: audio.unwrap_or_default(),
            channel: on_chunk.map(|channel| channel.channel_on(window.as_ref().clone())),
        },
    )
    .await
}

#[tauri::command]
pub async fn ask_google_subscription(
    app: AppHandle,
    window: WebviewWindow,
    prompt: String,
    images: Vec<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    on_chunk: Option<tauri::ipc::JavaScriptChannelId>,
    request_id: Option<String>,
    audio: Option<Vec<rpc::Audio>>,
) -> Result<String, String> {
    rpc::ask(
        &app,
        &window,
        rpc::Provider::Google,
        request_id,
        rpc::Prompt {
            text: prompt,
            images,
            model,
            effort: reasoning_effort,
            audio: audio.unwrap_or_default(),
            channel: on_chunk.map(|channel| channel.channel_on(window.as_ref().clone())),
        },
    )
    .await
}

async fn acp_write(writer: &mut (impl AsyncWrite + Unpin), message: Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(&message).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    writer
        .write_all(&bytes)
        .await
        .map_err(|error| error.to_string())?;
    writer.flush().await.map_err(|error| error.to_string())
}

async fn acp_request(
    writer: &mut (impl AsyncWrite + Unpin),
    id: u64,
    method: &str,
    params: Value,
) -> Result<(), String> {
    let mut message = serde_json::json!({"jsonrpc":"2.0","id":id,"method":method});
    message["params"] = params;
    acp_write(writer, message).await
}

async fn acp_response<R: tokio::io::AsyncBufRead + Unpin>(
    writer: &mut (impl AsyncWrite + Unpin),
    reader: &mut R,
    id: u64,
    session: Option<&str>,
    answer: &mut String,
) -> Result<Value, String> {
    acp_stream(writer, reader, id, session, answer, |_| {}).await
}

async fn acp_stream<R: tokio::io::AsyncBufRead + Unpin>(
    writer: &mut (impl AsyncWrite + Unpin),
    reader: &mut R,
    id: u64,
    session: Option<&str>,
    answer: &mut String,
    mut on_text: impl FnMut(&str),
) -> Result<Value, String> {
    for _ in 0..8192 {
        let mut line = Vec::new();
        let length = reader
            .take(1_048_577)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|error| error.to_string())?;
        if length == 0 {
            return Err("Subscription client closed the connection before replying.".into());
        }
        if length > 1_048_576 {
            return Err("Subscription output exceeds the response limit.".into());
        }
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(method) = message["method"].as_str() {
            if let Some(request_id) = message.get("id") {
                let response = if method == "session/request_permission" {
                    serde_json::json!({"result":{"outcome":{"outcome":"cancelled"}}})
                } else {
                    serde_json::json!({"error":{"code":-32601,"message":"Fluely provides no client-side tools."}})
                };
                let mut response = response;
                response["jsonrpc"] = "2.0".into();
                response["id"] = request_id.clone();
                acp_write(writer, response).await?;
            } else if method == "session/update"
                && session.is_some()
                && message["params"]["sessionId"].as_str() == session
            {
                let update = &message["params"]["update"];
                match update["sessionUpdate"].as_str() {
                    Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                        if let Some(text) = update["content"]["text"].as_str() {
                            if answer.len() + text.len() > 1_048_576 {
                                return Err(
                                    "Subscription output exceeds the response limit.".into()
                                );
                            }
                            answer.push_str(text);
                            on_text(text);
                        }
                    }
                    Some("tool_call") => {
                        return Err(
                            "Antigravity attempted to use a tool for a Fluely chat reply.".into(),
                        )
                    }
                    _ => {}
                }
            }
        } else if message["id"] == id {
            if let Some(error) = message["error"]["message"].as_str() {
                return Err(error.chars().take(600).collect());
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| "Subscription client did not include an RPC result.".into());
        }
    }
    Err("Subscription client emitted too many messages.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, AsyncBufReadExt, BufReader};

    #[test]
    fn catalogs_use_visible_models_and_their_advertised_efforts() {
        let codex = codex_models(&serde_json::json!({"data":[
            {"model":"hidden","hidden":true},
            {"model":"gpt-test","displayName":"Test","inputModalities":["text","audio"],"isDefault":true,
              "supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}
        ]}));
        assert_eq!(codex.len(), 1);
        assert_eq!(codex[0].id, "gpt-test");
        assert!(codex[0].is_default && codex[0].supports_audio && !codex[0].supports_images);
        assert_eq!(codex[0].efforts, ["low", "high"]);

        let google = google_models(&serde_json::json!({"configOptions":[
            {"id":"model","options":[{"value":"gemini-test","name":"Gemini Test"}]},
            {"id":"thought_level","options":[{"value":"medium"}]},
            {"id":"mode","options":[{"value":"plan"}]}
        ]}));
        assert_eq!(google.len(), 1);
        assert_eq!(google[0].name, "Gemini Test");
        assert_eq!(google[0].efforts, ["medium"]);
    }

    #[test]
    fn validates_model_and_effort() {
        assert!(option_id(Some("--help")).is_err());
        assert!(option_id(Some("low\"\nother=true")).is_err());
        assert_eq!(option_id(Some("")).unwrap(), None);
        assert_eq!(
            option_id(Some("gpt-6.3-astra")).unwrap(),
            Some("gpt-6.3-astra")
        );
    }

    #[tokio::test]
    async fn google_collects_only_the_active_session_and_denies_permissions() {
        let updates = concat!(
            "{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"session/request_permission\",\"params\":{}}\n",
            "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"other\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"wrong\"}}}}\n",
            "{\"method\":\"session/update\",\"params\":{\"sessionId\":\"test\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"answer\"}}}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":4,\"result\":{\"stopReason\":\"end_turn\"}}\n",
        );
        let (mut output, input) = duplex(4096);
        let (mut writer, permission_reply) = duplex(4096);
        output.write_all(updates.as_bytes()).await.unwrap();
        let mut answer = String::new();
        let mut streamed = String::new();
        let result = acp_stream(
            &mut writer,
            &mut BufReader::new(input),
            4,
            Some("test"),
            &mut answer,
            |text| streamed.push_str(text),
        )
        .await
        .unwrap();
        assert_eq!(streamed, "answer");
        let mut reply = String::new();
        BufReader::new(permission_reply)
            .read_line(&mut reply)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap()["result"]["outcome"]["outcome"],
            "cancelled"
        );
        assert_eq!(result["stopReason"], "end_turn");
        assert_eq!(answer, "answer");
    }
}
