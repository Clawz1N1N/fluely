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
use limits::{Limit, LimitCache};

#[derive(Default)]
pub struct SubscriptionState {
    login: Mutex<()>,
    request: Mutex<()>,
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

fn codex_failure(stderr: &[u8], status: std::process::ExitStatus) -> String {
    // The CLI may print user data, credentials or environment details on stderr.
    // Only expose the error category and process status.
    let detail = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if detail.contains("os error 5)") || detail.contains("permission denied") {
        return "Codex cannot write its profile. Start the packaged Fluely app from a normal Windows session and check profile access.".into();
    }
    let cause = if detail.contains("unknown configuration field")
        || detail.contains("unexpected argument")
        || detail.contains("unknown feature flag")
    {
        "rejected a command option. Check for updates to Fluely and Codex"
    } else if detail.contains("model") || detail.contains("reasoning") {
        "could not start with these settings. Try the default model and reasoning effort"
    } else if detail.contains("login") || detail.contains("authenticat") {
        "could not authenticate. Check ChatGPT sign-in in AI settings"
    } else {
        "exited without completing the request. Check the CLI installation and connection"
    };
    format!("Codex {cause} ({status}).")
}

fn codex_reply(bytes: &[u8], failure: Option<String>) -> Result<String, String> {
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
    if let Some(failure) = failure {
        return Err(reason.unwrap_or(failure));
    }
    if completed {
        if let Some(answer) = answer.filter(|text| !text.trim().is_empty()) {
            return Ok(answer);
        }
    }
    Err(reason.unwrap_or_else(|| {
        if completed {
            "Codex completed the turn without an answer.".into()
        } else {
            "Codex stopped before completing the turn.".into()
        }
    }))
}

#[tauri::command]
pub async fn ask_chatgpt_subscription(
    app: AppHandle,
    window: WebviewWindow,
    prompt: String,
    images: Vec<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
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
        if codex_home_override()?.is_some() {
            return Err("Your Codex profile is read-only for Fluely. Sign in to ChatGPT in AI settings to use a separate profile.".into());
        }
        return Err("Sign in with ChatGPT in AI settings first.".into());
    }
    let files = request_files(&app, images)?;
    let cli = codex_command(
        codex_process(&binary)?,
        &files,
        model.as_deref(),
        reasoning_effort.as_deref(),
    )?;
    let result = run_prompt(cli, prompt).await;
    state.codex_limits.invalidate();
    result
}

fn codex_command(
    mut cli: Command,
    files: &RequestFiles,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<Command, String> {
    // Newer CLIs reject force_login_method. We already check the ChatGPT login
    // before exec, strip API credentials and ignore the user's provider config.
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
        "web_search=\"disabled\"",
    ])
    .arg("--cd")
    .arg(&files.path)
    .current_dir(&files.path);
    if let Some(id) = option_id(model)? {
        cli.args(["--model", id]);
    }
    if let Some(level) = option_id(effort)? {
        cli.arg("-c")
            .arg(format!("model_reasoning_effort=\"{level}\""));
    }
    for image in &files.files {
        cli.arg("--image").arg(image);
    }
    cli.arg("-");
    Ok(cli)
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
                    let files = request_files(&app, Vec::new())?;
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

#[derive(serde::Serialize)]
pub struct SubscriptionModel {
    id: String,
    name: String,
    efforts: Vec<String>,
    supports_images: bool,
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
    })
}

fn codex_models(catalog: &Value) -> Vec<SubscriptionModel> {
    values(&catalog["models"])
        .filter(|entry| entry["visibility"] == "list")
        .filter_map(|entry| {
            let efforts = values(&entry["supported_reasoning_levels"])
                .filter_map(|option| option["effort"].as_str())
                .filter(|id| valid_id(id))
                .map(str::to_owned)
                .collect();
            let mut model = model_entry(&entry["slug"], &entry["display_name"], efforts)?;
            if let Some(inputs) = entry["input_modalities"].as_array() {
                model.supports_images = inputs.iter().any(|input| input == "image");
            }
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
    let files = request_files(&app, Vec::new())?;
    let read = async {
        let models = match provider.as_str() {
            "chatgpt" => {
                let output = codex_process(&codex_binary()?)?
                    .current_dir(&files.path)
                    .args(["debug", "models"])
                    .stdin(Stdio::null())
                    .stderr(Stdio::null())
                    .output()
                    .await
                    .map_err(|error| format!("List Codex models: {error}"))?;
                if !output.status.success() {
                    return Err(
                        "This Codex CLI could not list models. Try the default model.".into(),
                    );
                }
                codex_models(
                    &serde_json::from_slice(&output.stdout)
                        .map_err(|_| "Codex returned an invalid model catalog.")?,
                )
            }
            "google" => {
                let session = google_session(&google_binary()?, &files.path, false).await?;
                google_models(&session.info)
            }
            _ => return Err("Unknown subscription provider.".into()),
        };
        if models.is_empty() {
            return Err("The CLI did not advertise any models. Try the default model.".into());
        }
        Ok(models)
    };
    tokio::time::timeout(Duration::from_secs(30), read)
        .await
        .map_err(|_| "Listing subscription models timed out.".to_owned())?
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
    if state
        .google_limits
        .read(google_quota(&binary))
        .await?
        .is_none()
    {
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
    tokio::time::timeout(
        Duration::from_secs(120),
        google_prompt(
            &binary,
            &files.path,
            parts,
            option_id(model.as_deref())?,
            option_id(reasoning_effort.as_deref())?,
            on_chunk.map(|channel| channel.channel_on(window.as_ref().clone())),
        ),
    )
    .await
    .map_err(|_| "The subscription request timed out.".to_owned())?
}

struct GoogleSession {
    _child: tokio::process::Child,
    stdin: tokio::process::ChildStdin,
    stdout: BufReader<tokio::process::ChildStdout>,
    info: Value,
}

async fn google_session(binary: &Path, path: &Path, images: bool) -> Result<GoogleSession, String> {
    let mut cli = command(binary);
    cli.current_dir(path)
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
    let cwd = path
        .to_str()
        .ok_or("Invalid Antigravity working directory.")?;
    let mut answer = String::new();
    acp_request(&mut stdin,1,"initialize",serde_json::json!({
            "protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"fluely","version":env!("CARGO_PKG_VERSION")}
        })).await?;
    let initialized = acp_response(&mut stdin, &mut stdout, 1, None, &mut answer).await?;
    if initialized["protocolVersion"] != 1 {
        return Err("Antigravity returned an unsupported ACP version.".into());
    }
    if images && initialized["agentCapabilities"]["promptCapabilities"]["image"] != true {
        return Err("Antigravity did not advertise image support for this session.".into());
    }
    acp_request(
        &mut stdin,
        2,
        "session/new",
        serde_json::json!({"cwd":cwd,"mcpServers":[]}),
    )
    .await?;
    let info = acp_response(&mut stdin, &mut stdout, 2, None, &mut answer).await?;
    Ok(GoogleSession {
        _child: child,
        stdin,
        stdout,
        info,
    })
}

async fn google_prompt(
    binary: &Path,
    path: &Path,
    parts: Vec<Value>,
    model: Option<&str>,
    effort: Option<&str>,
    on_chunk: Option<tauri::ipc::Channel<String>>,
) -> Result<String, String> {
    let GoogleSession {
        _child,
        mut stdin,
        mut stdout,
        info: session,
    } = google_session(binary, path, parts.len() > 1).await?;
    let mut answer = String::new();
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
    for (request_id, key, option) in [(5, "model", model), (6, "thought_level", effort)] {
        let Some(value) = option else { continue };
        acp_request(
            &mut stdin,
            request_id,
            "session/set_config_option",
            serde_json::json!({"sessionId":id, "configId":key, "value":value}),
        )
        .await?;
        let updated =
            acp_response(&mut stdin, &mut stdout, request_id, Some(id), &mut answer).await?;
        if !values(&updated["configOptions"])
            .any(|opt| opt["id"] == key && opt["currentValue"] == value)
        {
            return Err(format!(
                "Antigravity could not select {key} '{value}'. Try the default."
            ));
        }
    }
    acp_request(
        &mut stdin,
        4,
        "session/prompt",
        serde_json::json!({"sessionId":id,"prompt":parts}),
    )
    .await?;
    let completed = acp_stream(&mut stdin, &mut stdout, 4, Some(id), &mut answer, |text| {
        if let Some(channel) = &on_chunk {
            let _ = channel.send(text.to_owned());
        }
    })
    .await?;
    if completed["stopReason"] != "end_turn" || answer.trim().is_empty() {
        return Err("Antigravity did not return a completed answer. Check the Google account and its remaining quota.".into());
    }
    Ok(answer)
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
                            if answer.len() + text.len() > 1_048_576 {
                                return Err("Antigravity output exceeds the response limit.".into());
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
                .ok_or_else(|| "Antigravity did not include an ACP result.".into());
        }
    }
    Err("Antigravity emitted too many messages.".into())
}

async fn run_prompt(mut cli: Command, prompt: String) -> Result<String, String> {
    let mut child = cli
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Start subscription CLI: {error}"))?;
    let mut stdin = child.stdin.take().ok_or("Codex input is unavailable.")?;
    let stdout = child.stdout.take().ok_or("Codex output is unavailable.")?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or("Codex diagnostics are unavailable.")?;
    let exchange = async {
        let write = async move {
            // Drop the pipe to signal EOF. A CLI argument error can close it early.
            let written = stdin.write_all(prompt.as_bytes()).await;
            drop(stdin);
            Ok(written)
        };
        let read = async {
            let mut result = Vec::new();
            stdout
                .take(1_048_577)
                .read_to_end(&mut result)
                .await
                .map_err(|error| format!("Read Codex response: {error}"))?;
            if result.len() > 1_048_576 {
                return Err("Codex output exceeds the response limit.".to_owned());
            }
            Ok(result)
        };
        let diagnostics = async {
            let mut buf = Vec::new();
            (&mut stderr)
                .take(16_384)
                .read_to_end(&mut buf)
                .await
                .map_err(|error| format!("Read Codex diagnostics: {error}"))?;
            tokio::io::copy(&mut stderr, &mut tokio::io::sink())
                .await
                .map_err(|error| format!("Drain Codex diagnostics: {error}"))?;
            Ok(buf)
        };
        let (written, result, diagnostics) = tokio::try_join!(write, read, diagnostics)?;
        let status = child
            .wait()
            .await
            .map_err(|error| format!("Wait for Codex: {error}"))?;
        if status.success() {
            written.map_err(|error| format!("Write Codex prompt: {error}"))?;
        }
        codex_reply(
            &result,
            (!status.success()).then(|| codex_failure(&diagnostics, status)),
        )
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
    #[ignore = "Requires a signed-in Codex CLI and uses one subscription turn"]
    async fn live_codex_quota_and_chat() {
        let binary = codex_binary().unwrap();
        assert!(chatgpt_signed_in(&binary).await.unwrap());
        let files = RequestFiles {
            path: std::env::temp_dir().join(format!("fluely-codex-test-{}", std::process::id())),
            files: Vec::new(),
        };
        std::fs::create_dir(&files.path).unwrap();
        let usage = tokio::time::timeout(
            Duration::from_secs(20),
            limits::codex_usage(codex_process(&binary).unwrap(), &files.path),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(!usage.is_empty());
        let cli = codex_command(codex_process(&binary).unwrap(), &files, None, None).unwrap();
        let text = run_prompt(cli, "Reply only with FLUELY_OK. Do not use tools.".into())
            .await
            .unwrap();
        assert!(text.contains("FLUELY_OK"));
    }

    #[test]
    fn catalogs_use_visible_models_and_their_advertised_efforts() {
        let codex = codex_models(&serde_json::json!({"models":[
            {"slug":"hidden","visibility":"hide"},
            {"slug":"gpt-test","visibility":"list","display_name":"Test","input_modalities":["text"],
             "supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]}
        ]}));
        assert_eq!(codex.len(), 1);
        assert_eq!(codex[0].id, "gpt-test");
        assert!(!codex[0].supports_images);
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
    fn codex_arguments_preserve_cli_defaults_and_allow_explicit_settings() {
        let files = RequestFiles {
            path: PathBuf::new(),
            files: Vec::new(),
        };
        let args = |model, effort| {
            let cli = codex_command(command(Path::new("codex")), &files, model, effort).unwrap();
            cli.as_std()
                .get_args()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        let auto = args(None, Some(""));
        assert!(!auto
            .iter()
            .any(|arg| arg.contains("force_login_method") || arg.contains("model")));
        assert!(auto.iter().any(|arg| arg == "--ignore-user-config"));
        assert!(auto.iter().any(|arg| arg == "read-only"));
        let selected = args(Some("gpt-test.1"), Some("low"));
        assert!(selected
            .windows(2)
            .any(|args| args == ["--model", "gpt-test.1"]));
        assert!(selected
            .windows(2)
            .any(|args| args == ["-c", "model_reasoning_effort=\"low\""]));
        assert!(option_id(Some("--help")).is_err());
        assert!(option_id(Some("low\"\nother=true")).is_err());
    }

    #[test]
    fn codex_startup_errors_are_distinct_from_incomplete_turns() {
        let error = codex_failure(
            b"Error: unknown configuration field 'force_login_method' private-data",
            std::process::ExitStatus::default(),
        );
        let access = codex_failure(
            b"private-path: (os error 5)",
            std::process::ExitStatus::default(),
        );
        assert!(access.contains("cannot write"));
        assert!(!access.contains("private-path"));
        assert!(error.contains("command option"));
        assert!(!error.contains("private-data"));
        assert_eq!(codex_reply(b"", Some(error.clone())), Err(error.clone()));
        assert_eq!(
            codex_reply(
                br#"{"type":"turn.failed","error":{"message":"quota exceeded"}}"#,
                Some(error)
            ),
            Err("quota exceeded".into())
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

    #[test]
    fn codex_requires_a_complete_turn_and_uses_its_final_message() {
        let response = b"{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Draft\"}}\n\
                         {\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"Final\"}}\n";
        assert!(codex_reply(response, None).is_err());
        assert_eq!(
            codex_reply(
                &[response.as_slice(), b"{\"type\":\"turn.completed\"}\n"].concat(),
                None
            )
            .unwrap(),
            "Final"
        );
    }
}
