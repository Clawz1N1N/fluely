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

#[derive(Default)]
pub struct SubscriptionState {
    login: Mutex<()>,
    request: Mutex<()>,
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

async fn chatgpt_signed_in(binary: &Path) -> Result<bool, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(12),
        command(binary)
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
        return Ok(true);
    }
    let exit = tokio::time::timeout(
        Duration::from_secs(240),
        command(&binary)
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
    chatgpt_signed_in(&binary).await
}

struct RequestFiles {
    path: PathBuf,
    files: Vec<PathBuf>,
}

impl Drop for RequestFiles {
    fn drop(&mut self) {
        for file in &self.files {
            let _ = std::fs::remove_file(file);
        }
        let _ = std::fs::remove_dir(&self.path);
    }
}

fn request_files(app: &AppHandle, images: Vec<String>) -> Result<RequestFiles, String> {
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
    let mut request = RequestFiles {
        path,
        files: Vec::new(),
    };
    for (index, image) in images.into_iter().enumerate() {
        if image.len() > 24 * 1024 * 1024 {
            return Err("Screenshot exceeds the Codex image limit.".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(image)
            .map_err(|_| "Invalid screenshot encoding.")?;
        if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            return Err("Expected a JPEG screenshot.".into());
        }
        let file = request.path.join(format!("context-{index}.jpg"));
        request.files.push(file.clone());
        std::fs::write(file, bytes).map_err(|error| error.to_string())?;
    }
    Ok(request)
}

fn codex_reply(bytes: &[u8]) -> Result<String, String> {
    let mut answer = None;
    let mut completed = false;
    let mut reason = None;
    for line in String::from_utf8_lossy(bytes).lines() {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match event["type"].as_str() {
            Some("item.completed") if event["item"]["type"] == "agent_message" => {
                answer = event["item"]["text"].as_str().map(str::to_owned)
            }
            Some("turn.completed") => completed = true,
            Some("error") | Some("turn.failed") => {
                reason = event["error"]["message"]
                    .as_str()
                    .or(event["message"].as_str())
                    .map(|text| text.chars().take(600).collect::<String>())
            }
            _ => {}
        }
    }
    if completed {
        if let Some(answer) = answer.filter(|text| !text.trim().is_empty()) {
            return Ok(answer);
        }
    }
    Err(reason.unwrap_or_else(|| "Codex did not return a completed answer. Check the ChatGPT login and subscription limits.".into()))
}

#[tauri::command]
pub async fn ask_chatgpt_subscription(
    app: AppHandle,
    window: WebviewWindow,
    prompt: String,
    images: Vec<String>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can submit a subscription request.".into());
    }
    if prompt.len() > 2_500_000 || images.len() > 10 {
        return Err("The subscription request is too large.".into());
    }
    let state = app.state::<SubscriptionState>();
    let _request = state
        .request
        .try_lock()
        .map_err(|_| "A ChatGPT subscription request is already running.")?;
    let binary = codex_binary()?;
    if !chatgpt_signed_in(&binary).await? {
        return Err("Sign in with ChatGPT in AI settings first.".into());
    }
    let files = request_files(&app, images)?;
    let mut cli = command(&binary);
    cli.args([
        "--ask-for-approval",
        "never",
        "exec",
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--disable",
        "shell_tool",
        "--disable",
        "browser_use",
        "--disable",
        "in_app_browser",
        "--disable",
        "code_mode",
        "-c",
        "force_login_method=\"chatgpt\"",
        "-c",
        "web_search=\"disabled\"",
    ])
    .arg("--cd")
    .arg(&files.path)
    .current_dir(&files.path);
    for image in &files.files {
        cli.arg("--image").arg(image);
    }
    cli.arg("-");
    codex_reply(&run_prompt(cli, prompt).await?)
}

fn google_binary() -> Result<PathBuf, String> {
    let name = if cfg!(windows) { "agy.exe" } else { "agy" };
    path_binary(name).or_else(|| {
        let root = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
        let path = PathBuf::from(root).join(".local").join("bin").join(name);
        path.is_file().then_some(path)
    }).ok_or_else(|| "Install Google Antigravity CLI 1.5.22 or later and sign in there with your Google account.".into())
}

async fn google_quota(binary: &Path) -> Result<bool, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(15),
        command(binary)
            .args(["usage", "--json"])
            .stdin(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| "Google Antigravity did not report account quota in time.")?
    .map_err(|error| format!("Read Google account quota: {error}"))?;
    if !output.status.success() {
        return Ok(false);
    }
    let quota = serde_json::from_slice::<Value>(&output.stdout).ok();
    Ok(quota.is_some_and(|value| {
        (value.is_object() || value.is_array())
            && !value
                .as_object()
                .is_some_and(|entries| entries.is_empty() || entries.contains_key("error"))
            && !value.as_array().is_some_and(|entries| entries.is_empty())
            && !matches!(value["status"].as_str(), Some("ERROR" | "FAILED" | "error"))
    }))
}

#[tauri::command]
pub async fn google_subscription_status() -> Result<bool, String> {
    google_quota(&google_binary()?).await
}

#[tauri::command]
pub async fn ask_google_subscription(
    app: AppHandle,
    window: WebviewWindow,
    prompt: String,
    images: Vec<String>,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can submit a subscription request.".into());
    }
    if prompt.len() > 2_500_000 || images.len() > 10 {
        return Err("The subscription request is too large.".into());
    }
    let state = app.state::<SubscriptionState>();
    let _request = state
        .request
        .try_lock()
        .map_err(|_| "A subscription request is already running.")?;
    let binary = google_binary()?;
    if !google_quota(&binary).await? {
        return Err(
            "Sign in to Antigravity with your Google account and verify agy usage first.".into(),
        );
    }
    let files = request_files(&app, Vec::new())?;
    let mut parts = vec![serde_json::json!({"type":"text","text":prompt})];
    for image in images {
        if image.len() > 6 * 1024 * 1024 {
            return Err("Screenshot exceeds the Antigravity image limit.".into());
        }
        parts.push(serde_json::json!({"type":"image","data":image,"mimeType":"image/jpeg"}));
    }
    let mut cli = command(&binary);
    cli.current_dir(&files.path)
        .args(["acp", "--sandbox", "--disable-telemetry"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cli
        .spawn()
        .map_err(|error| format!("Start Antigravity ACP: {error}"))?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or("Antigravity input is unavailable.")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("Antigravity output is unavailable.")?;
    let mut stdout = BufReader::new(stdout);
    let cwd = files
        .path
        .to_str()
        .ok_or("Invalid Antigravity working directory.")?;
    let exchange = async {
        let mut answer = String::new();
        acp_request(&mut stdin,1,"initialize",serde_json::json!({
            "protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"fluely","version":env!("CARGO_PKG_VERSION")}
        })).await?;
        let initialized = acp_response(&mut stdin, &mut stdout, 1, None, &mut answer).await?;
        if initialized["protocolVersion"] != 1 {
            return Err("Antigravity returned an unsupported ACP version.".into());
        }
        if parts.len() > 1
            && initialized["agentCapabilities"]["promptCapabilities"]["image"] != true
        {
            return Err("Antigravity did not advertise image support for this session.".into());
        }
        acp_request(
            &mut stdin,
            2,
            "session/new",
            serde_json::json!({"cwd":cwd,"mcpServers":[]}),
        )
        .await?;
        let session = acp_response(&mut stdin, &mut stdout, 2, None, &mut answer).await?;
        let id = session["sessionId"]
            .as_str()
            .ok_or("Antigravity did not create a session.")?;
        if session["modes"]["availableModes"]
            .as_array()
            .is_some_and(|modes| modes.iter().any(|mode| mode["id"] == "plan"))
        {
            acp_request(
                &mut stdin,
                3,
                "session/set_mode",
                serde_json::json!({"sessionId":id,"modeId":"plan"}),
            )
            .await?;
            acp_response(&mut stdin, &mut stdout, 3, Some(id), &mut answer).await?;
        }
        acp_request(
            &mut stdin,
            4,
            "session/prompt",
            serde_json::json!({"sessionId":id,"prompt":parts}),
        )
        .await?;
        let completed = acp_response(&mut stdin, &mut stdout, 4, Some(id), &mut answer).await?;
        if completed["stopReason"] != "end_turn" || answer.trim().is_empty() {
            return Err("Antigravity did not return a completed answer. Check the Google account and its remaining quota.".into());
        }
        Ok(answer)
    };
    tokio::time::timeout(Duration::from_secs(120), exchange)
        .await
        .map_err(|_| "The subscription request timed out.".to_owned())?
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
    acp_write(
        writer,
        serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
    )
    .await
}

async fn acp_response<R: tokio::io::AsyncBufRead + Unpin>(
    writer: &mut (impl AsyncWrite + Unpin),
    reader: &mut R,
    id: u64,
    session: Option<&str>,
    answer: &mut String,
) -> Result<Value, String> {
    for _ in 0..8192 {
        let mut line = Vec::new();
        let length = reader
            .take(1_048_577)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|error| error.to_string())?;
        if length == 0 {
            return Err("Antigravity closed the connection before replying.".into());
        }
        if length > 1_048_576 {
            return Err("Antigravity output exceeds the response limit.".into());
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
                            answer.push_str(text);
                        }
                        if answer.len() > 1_048_576 {
                            return Err("Antigravity output exceeds the response limit.".into());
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
                .ok_or_else(|| "Antigravity did not include an ACP result.".into());
        }
    }
    Err("Antigravity emitted too many messages.".into())
}

async fn run_prompt(mut cli: Command, prompt: String) -> Result<Vec<u8>, String> {
    let mut child = cli
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Start subscription CLI: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Codex input is unavailable.")?;
    let stdout = child.stdout.take().ok_or("Codex output is unavailable.")?;
    let mut result = Vec::new();
    let exchange = async {
        let write = async {
            stdin.write_all(prompt.as_bytes()).await?;
            stdin.shutdown().await
        };
        let read = async { stdout.take(1_048_577).read_to_end(&mut result).await };
        tokio::try_join!(write, read)
            .map_err(|error| format!("Communicate with Codex: {error}"))?;
        if result.len() > 1_048_576 {
            return Err("Codex output exceeds the response limit.".into());
        }
        child
            .wait()
            .await
            .map_err(|error| format!("Wait for Codex: {error}"))?;
        Ok(result)
    };
    tokio::time::timeout(Duration::from_secs(120), exchange)
        .await
        .map_err(|_| "The subscription request timed out.".to_owned())?
}
#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, AsyncBufReadExt, BufReader};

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
        let result = acp_response(
            &mut writer,
            &mut BufReader::new(input),
            4,
            Some("test"),
            &mut answer,
        )
        .await
        .unwrap();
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

    #[test]
    fn codex_requires_a_complete_turn_and_uses_its_final_message() {
        let response = b"{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Draft\"}}\n\
                         {\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Final\"}}\n";
        assert!(codex_reply(response).is_err());
        assert_eq!(
            codex_reply(&[response.as_slice(), b"{\"type\":\"turn.completed\"}\n"].concat())
                .unwrap(),
            "Final"
        );
    }
}
