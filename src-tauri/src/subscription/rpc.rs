//! Reuse only the signed-in transport. Each turn has a new isolated thread/session.
use super::*;
use crate::continuous::{MAX_AUDIO_BYTES, MAX_AUDIO_CLIPS};
use serde_json::json;
use std::{sync::Arc, time::Instant};
use tokio::{
    process::{Child, ChildStdin, ChildStdout},
    sync::{oneshot, MutexGuard},
};

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Provider {
    Codex,
    Google,
}
use Provider::{Codex, Google};
impl Provider {
    pub(super) fn parse(name: &str) -> Result<Self, String> {
        match name {
            "chatgpt" => Ok(Codex),
            "google" => Ok(Google),
            _ => Err("Unknown subscription provider.".into()),
        }
    }
    fn pool(self, state: &SubscriptionState) -> &Pool {
        match self {
            Codex => &state.codex,
            Google => &state.google,
        }
    }
}

type Slot = Mutex<Option<Client>>;
#[derive(Default)]
pub(super) struct Pool(Arc<Slot>);
pub(super) type Active = std::sync::Mutex<Option<(String, oneshot::Sender<()>)>>;
pub(super) async fn cancel(state: &SubscriptionState, id: String) -> Result<(), String> {
    let cancelled = {
        let mut active = state
            .active
            .lock()
            .map_err(|_| "Subscription request unavailable.")?;
        if active.as_ref().is_some_and(|(current, _)| current == &id) {
            if let Some((_, stop)) = active.take() {
                let _ = stop.send(());
            }
            true
        } else {
            false
        }
    };
    // The next (transcript) request must not race the previous turn's teardown.
    if cancelled {
        drop(state.request.lock().await);
    }
    Ok(())
}

const IDLE: Duration = Duration::from_secs(300);
async fn acquire<'a>(
    app: &AppHandle,
    state: &'a SubscriptionState,
    provider: Provider,
) -> Result<MutexGuard<'a, Option<Client>>, String> {
    let pool = provider.pool(state);
    let mut guard = pool.0.lock().await;
    if guard
        .as_mut()
        .is_some_and(|c| matches!(c.child.try_wait(), Ok(None)) && c.idle.elapsed() < IDLE)
    {
        return Ok(guard);
    }
    *guard = None;
    let client = tokio::time::timeout(Duration::from_secs(45), Client::start(app, provider))
        .await
        .map_err(|_| "Subscription startup timed out.")??;
    let created = client.created;
    *guard = Some(client);
    let weak = Arc::downgrade(&pool.0);
    tokio::spawn(async move {
        let mut wait = IDLE;
        loop {
            tokio::time::sleep(wait).await;
            let Some(pool) = weak.upgrade() else { break };
            let mut guard = pool.lock().await;
            let Some(client) = guard.as_ref().filter(|client| client.created == created) else {
                break;
            };
            wait = IDLE.saturating_sub(client.idle.elapsed());
            if wait.is_zero() {
                *guard = None;
                break;
            }
        }
    });
    Ok(guard)
}

pub(super) async fn models(
    app: &AppHandle,
    provider: Provider,
) -> Result<Vec<SubscriptionModel>, String> {
    let state = app.state::<SubscriptionState>();
    let guard = acquire(app, &state, provider).await?;
    let models = guard
        .as_ref()
        .ok_or("Subscription client unavailable.")?
        .models
        .clone();
    if models.is_empty() {
        return Err("The CLI did not advertise any models. Try the default model.".into());
    }
    Ok(models)
}

pub(super) async fn quota(state: &SubscriptionState) -> Option<Vec<Limit>> {
    let mut guard = state.codex.0.try_lock().ok()?;
    let mut client = guard.take()?;
    let value = tokio::time::timeout(
        Duration::from_secs(12),
        client.rpc("account/rateLimits/read", json!({})),
    )
    .await
    .ok()?
    .ok()?;
    *guard = Some(client);
    Some(limits::codex(&value))
}

#[derive(serde::Deserialize)]
pub struct Audio {
    channel: String,
    data: String,
}

pub(super) struct Prompt {
    pub text: String,
    pub images: Vec<String>,
    pub audio: Vec<Audio>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub channel: Option<tauri::ipc::Channel<String>>,
}

impl Prompt {
    fn validate(&self, provider: Provider) -> Result<(), String> {
        if self.text.len() > 2_500_000
            || self.images.len() > 10
            || self.audio.len() > MAX_AUDIO_CLIPS
            || self.audio.iter().map(|clip| clip.data.len()).sum::<usize>() > MAX_AUDIO_BYTES
            || self.images.iter().map(String::len).sum::<usize>() > 32 * 1024 * 1024
        {
            return Err("The subscription request is too large.".into());
        }
        option_id(self.model.as_deref())?;
        option_id(self.effort.as_deref())?;
        for audio in &self.audio {
            if !matches!(audio.channel.as_str(), "[system]" | "[mic]") {
                return Err("Invalid audio channel.".into());
            }
            crate::continuous::validate_wav(&audio.data)?;
        }
        for image in &self.images {
            let max = if provider == Google { 6 } else { 24 };
            if image.len() > max * 1024 * 1024 {
                return Err("Screenshot exceeds the subscription image limit.".into());
            }
            let jpeg = base64::engine::general_purpose::STANDARD
                .decode(image)
                .map_err(|_| "Invalid screenshot encoding.")?;
            if !jpeg.starts_with(&[0xff, 0xd8, 0xff]) {
                return Err("Expected a JPEG screenshot.".into());
            }
        }
        Ok(())
    }
    fn parts(&mut self, provider: Provider) -> Vec<Value> {
        let mut parts = Vec::with_capacity(1 + self.images.len() + self.audio.len());
        let mut text = json!({"type":"text"});
        text["text"] = Value::String(std::mem::take(&mut self.text));
        parts.push(text);
        for (kind, mime, data) in self
            .images
            .drain(..)
            .map(|data| ("image", "image/jpeg", data))
            .chain(
                self.audio
                    .drain(..)
                    .map(|clip| ("audio", "audio/wav", clip.data)),
            )
        {
            let mut part = json!({"type":kind});
            if provider == Google {
                part["mimeType"] = mime.into();
                part["data"] = Value::String(data);
            } else {
                part["url"] = Value::String(format!("data:{mime};base64,{data}"));
            }
            parts.push(part);
        }
        parts
    }
}

pub(super) async fn ask(
    app: &AppHandle,
    window: &WebviewWindow,
    provider: Provider,
    request_id: Option<String>,
    prompt: Prompt,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Only the Fluely service can submit a subscription request.".into());
    }
    let id = option_id(request_id.as_deref())?
        .unwrap_or_default()
        .to_owned();
    let state = app.state::<SubscriptionState>();
    let _request = state
        .request
        .try_lock()
        .map_err(|_| "A subscription request is already running.")?;
    let (stop, cancel) = oneshot::channel();
    *state
        .active
        .lock()
        .map_err(|_| "Subscription request unavailable.")? = Some((id, stop));
    let start = Instant::now();
    let run = async {
        prompt.validate(provider)?;
        let mut guard = acquire(app, &state, provider).await?;
        // Taking ownership makes failures, timeouts and cancellation close both pipes and
        // kill the child. Never reuse a partially written frame or retry a submitted turn.
        let mut client = guard.take().ok_or("Subscription client unavailable.")?;
        let (answer, cleanup) = client.turn(prompt, start).await?;
        client.idle = Instant::now();
        if cleanup {
            *guard = Some(client);
        }
        Ok(answer)
    };
    let result = tokio::select! {
        biased;
        _=cancel=>Err("Subscription request cancelled.".into()),
        result=tokio::time::timeout(Duration::from_secs(120),run)=>result.unwrap_or_else(|_|Err("The subscription request timed out.".into()))
    };
    if let Ok(mut active) = state.active.lock() {
        *active = None
    }
    if provider == Codex {
        state.codex_limits.invalidate();
    }
    result
}

struct Client {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    dir: RequestFiles,
    provider: Provider,
    models: Vec<SubscriptionModel>,
    session: Option<Value>,
    close_session: bool,
    seq: u64,
    created: Instant,
    idle: Instant,
}

// A signed-in ACP session advertises its Google account tier and model list.
// Querying "agy usage" starts another CLI and may block for tens of seconds.
// Require an account-backed session on each turn, independent of the quota UI.
fn verify_google(info: &Value) -> Result<(), String> {
    if info["_meta"]["antigravity"]["tier"]["id"]
        .as_str()
        .is_none_or(|id| id.trim().is_empty())
        || !values(&info["configOptions"]).any(|option| {
            option["id"] == "model"
                && values(&option["options"])
                    .any(|model| model["value"].as_str().is_some_and(valid_id))
        })
    {
        return Err("Antigravity did not report an active Google account tier and available models. Update agy and sign in with Google.".into());
    }
    Ok(())
}

impl Client {
    async fn start(app: &AppHandle, provider: Provider) -> Result<Self, String> {
        let created = Instant::now();
        let dir = request_files(app)?;
        let cli = if provider == Google {
            let binary = google_binary()?;
            let mut cli = command(&binary);
            cli.args([
                "acp",
                "--sandbox",
                "--disable-telemetry",
                "--include-default-customizations=false",
            ]);
            cli
        } else {
            let mut cli = codex_process(&codex_binary()?)?;
            cli.args([
                "app-server",
                "--stdio",
                "--forced-login-method",
                "chatgpt",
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
            ]);
            cli
        };
        let mut child = {
            let mut cli = cli;
            cli.current_dir(&dir.path)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|error| format!("Start subscription client: {error}"))?
        };
        let mut client = Self {
            stdin: child
                .stdin
                .take()
                .ok_or("Subscription input unavailable.")?,
            stdout: BufReader::new(
                child
                    .stdout
                    .take()
                    .ok_or("Subscription output unavailable.")?,
            ),
            child,
            dir,
            provider,
            models: vec![],
            session: None,
            close_session: false,
            seq: 0,
            created,
            idle: created,
        };
        if provider == Google {
            client.initialize_google().await?;
        } else {
            client.initialize_codex().await?;
        }
        Ok(client)
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.seq += 1;
        acp_request(&mut self.stdin, self.seq, method, params).await?;
        acp_response(
            &mut self.stdin,
            &mut self.stdout,
            self.seq,
            None,
            &mut String::new(),
        )
        .await
    }
    async fn new_session(&mut self) -> Result<Value, String> {
        let info = self
            .rpc("session/new", json!({"cwd":self.dir.path,"mcpServers":[]}))
            .await?;
        verify_google(&info)?;
        Ok(info)
    }
    async fn initialize_google(&mut self) -> Result<(), String> {
        let info = self
            .rpc(
                "initialize",
                json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"fluely","version":env!("CARGO_PKG_VERSION")}}),
            )
            .await?;
        if info["protocolVersion"] != 1 {
            return Err("Antigravity returned an unsupported ACP version.".into());
        }
        let capabilities = &info["agentCapabilities"];
        self.close_session = capabilities["sessionCapabilities"]["close"].is_object();
        let session = self.new_session().await?;
        self.models = google_models(&session);
        let default = values(&session["configOptions"])
            .find(|option| option["id"] == "model")
            .and_then(|option| option["currentValue"].as_str());
        for model in &mut self.models {
            model.supports_images = capabilities["promptCapabilities"]["image"] == true;
            model.supports_audio = capabilities["promptCapabilities"]["audio"] == true;
            model.is_default = default == Some(model.id.as_str());
        }
        self.session = Some(session);
        Ok(())
    }
    async fn initialize_codex(&mut self) -> Result<(), String> {
        self.rpc(
            "initialize",
            json!({"clientInfo":{"name":"fluely","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}}),
        )
        .await?;
        acp_write(&mut self.stdin, json!({"method":"initialized"})).await?;
        if self
            .rpc("account/read", json!({"refreshToken":false}))
            .await?["account"]["type"]
            != "chatgpt"
        {
            let message = if codex_home_override()?.is_some() {
                "Your Codex profile is read-only for Fluely. Sign in to ChatGPT in AI settings to use a separate profile."
            } else {
                "Sign in with ChatGPT in AI settings first."
            };
            return Err(message.into());
        }
        let catalog = self
            .rpc("model/list", json!({"modelProvider":"openai","limit":100}))
            .await?;
        self.models = codex_models(&catalog);
        Ok(())
    }

    async fn turn(&mut self, mut prompt: Prompt, start: Instant) -> Result<(String, bool), String> {
        let chosen = option_id(prompt.model.as_deref())?;
        let model = self
            .models
            .iter()
            .find(|entry| chosen.map_or(entry.is_default, |id| id == entry.id));
        if !prompt.audio.is_empty() && !model.is_some_and(|entry| entry.supports_audio) {
            return Err("The selected subscription model does not support audio.".into());
        }
        if !prompt.images.is_empty() && model.is_some_and(|entry| !entry.supports_images) {
            return Err("The selected subscription model does not support images.".into());
        }
        // Pin an advertised default for media inputs so a changed CLI default cannot
        // silently reroute a queued clip. Text-only requests retain CLI defaults.
        let model = chosen
            .or_else(|| {
                model
                    .filter(|_| !prompt.audio.is_empty())
                    .map(|entry| entry.id.as_str())
            })
            .map(str::to_owned);
        let effort = option_id(prompt.effort.as_deref())?.map(str::to_owned);
        let parts = prompt.parts(self.provider);
        if self.provider == Google {
            let session = match self.session.take() {
                Some(session) => session,
                None => self.new_session().await?,
            };
            let id = session["sessionId"]
                .as_str()
                .ok_or("Antigravity did not create a session.")?
                .to_owned();
            if values(&session["modes"]["availableModes"]).any(|mode| mode["id"] == "plan") {
                self.rpc("session/set_mode", json!({"sessionId":id,"modeId":"plan"}))
                    .await?;
            }
            let mut config = session;
            for (key, value) in [("model", model), ("thought_level", effort)] {
                let Some(value) = value else { continue };
                let selected = |info: &Value| {
                    values(&info["configOptions"])
                        .any(|opt| opt["id"] == key && opt["currentValue"] == value)
                };
                if selected(&config) {
                    continue;
                }
                config = self
                    .rpc(
                        "session/set_config_option",
                        json!({"sessionId":id,"configId":key,"value":value}),
                    )
                    .await?;
                if !selected(&config) {
                    return Err(format!(
                        "Antigravity could not select {key} '{value}'. Try the default."
                    ));
                }
            }
            self.timing(start);
            self.seq += 1;
            let mut params = json!({"sessionId":id});
            params["prompt"] = Value::Array(parts);
            acp_request(&mut self.stdin, self.seq, "session/prompt", params).await?;
            let mut answer = String::new();
            let result = acp_stream(
                &mut self.stdin,
                &mut self.stdout,
                self.seq,
                Some(&id),
                &mut answer,
                |text| {
                    if let Some(channel) = &prompt.channel {
                        let _ = channel.send(text.to_owned());
                    }
                },
            )
            .await?;
            if result["stopReason"] != "end_turn" || answer.trim().is_empty() {
                return Err("Antigravity did not return a completed answer. Check the Google account and its remaining quota.".into());
            }
            let reuse =
                self.close_session && self.close("session/close", json!({"sessionId":id})).await;
            Ok((answer, reuse))
        } else {
            const RULE:&str="Use only supplied content. No tools, files, web or desktop actions. Return only the requested answer.";
            let thread=self.rpc("thread/start",json!({"model":model,"modelProvider":"openai","allowProviderModelFallback":false,
                "approvalPolicy":"never","sandbox":"read-only","ephemeral":true,"isolatedDynamicTools":true,"environments":[],
                "selectedCapabilityRoots":[],"dynamicTools":[],"baseInstructions":RULE,"developerInstructions":RULE})).await?;
            let id = thread["thread"]["id"]
                .as_str()
                .ok_or("Codex did not create an isolated thread.")?;
            if thread["modelProvider"] != "openai"
                || thread["isolatedDynamicTools"] != true
                || thread["sandbox"]["type"] != "readOnly"
                || model
                    .as_ref()
                    .is_some_and(|selected| thread["model"] != selected.as_str())
            {
                return Err(
                    "Codex did not select the requested model or isolated read-only mode.".into(),
                );
            }
            self.timing(start);
            let mut params = json!({"threadId":id,"effort":effort});
            params["input"] = Value::Array(parts);
            let turn = self.rpc("turn/start", params).await?;
            let turn_id = turn["turn"]["id"]
                .as_str()
                .ok_or("Codex did not start the requested turn.")?;
            let answer = codex_answer(
                &mut self.stdin,
                &mut self.stdout,
                id,
                turn_id,
                prompt.channel,
            )
            .await?;
            let reuse = self
                .close("thread/unsubscribe", json!({"threadId":id}))
                .await;
            Ok((answer, reuse))
        }
    }

    async fn close(&mut self, method: &str, params: Value) -> bool {
        matches!(
            tokio::time::timeout(Duration::from_secs(1), self.rpc(method, params)).await,
            Ok(Ok(_))
        )
    }
    fn timing(&self, _start: Instant) {
        #[cfg(debug_assertions)]
        if std::env::var("FLUELY_BENCHMARK_TIMINGS").as_deref() == Ok("1") {
            use std::io::Write;
            let Some(dir) = std::env::var_os("FLUELY_DATA_DIR") else {
                return;
            };
            let value = json!({"provider":if self.provider==Google{"agy"}else{"codex"},"warm":self.created<_start,"setup_ms":_start.elapsed().as_millis()});
            if let Ok(mut log) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(PathBuf::from(dir).join("subscription-timings.jsonl"))
            {
                let _ = writeln!(log, "{value}");
            }
        }
    }
}

async fn codex_answer(
    writer: &mut (impl AsyncWrite + Unpin),
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
    thread: &str,
    turn: &str,
    channel: Option<tauri::ipc::Channel<String>>,
) -> Result<String, String> {
    let mut answer = String::new();
    let mut streamed = String::new();
    let mut active = None;
    let mut line = Vec::new();
    for _ in 0..32768 {
        line.clear();
        // The server may echo the user message (including inline attachments).
        let len = reader
            .take(64 * 1024 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|error| error.to_string())?;
        if len == 0 {
            return Err("Codex closed the connection before replying.".into());
        }
        if len > 64 * 1024 * 1024 {
            return Err("Codex event exceeds the response limit.".into());
        }
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(id) = message
            .get("id")
            .filter(|_| message.get("method").is_some())
        {
            acp_write(writer,json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"No tools are available."}})).await?;
            continue;
        }
        let params = &message["params"];
        if params["threadId"] != thread {
            continue;
        }
        if message["method"] == "turn/completed" && params["turn"]["id"] == turn {
            if params["turn"]["status"] != "completed" {
                return Err(params["turn"]["error"]["message"]
                    .as_str()
                    .unwrap_or("Codex stopped before completing the turn.")
                    .chars()
                    .take(600)
                    .collect());
            }
            if answer.trim().is_empty() {
                return Err("Codex completed the turn without an answer.".into());
            }
            return Ok(answer);
        }
        if params["turnId"] != turn {
            continue;
        }
        let item = &params["item"];
        match message["method"].as_str() {
            Some("item/started")
                if item["type"] == "agentMessage" && item["phase"] == "final_answer" =>
            {
                active = item["id"].as_str().map(str::to_owned);
            }
            Some("item/agentMessage/delta")
                if active.is_some() && active.as_deref() == params["itemId"].as_str() =>
            {
                if let Some(delta) = params["delta"].as_str() {
                    if streamed.len() + delta.len() > 1_048_576 {
                        return Err("Codex output exceeds the response limit.".into());
                    }
                    streamed.push_str(delta);
                    if let Some(channel) = &channel {
                        let _ = channel.send(delta.to_owned());
                    }
                }
            }
            Some("item/completed")
                if item["type"] == "agentMessage" && item["phase"] != "commentary" =>
            {
                if let Some(text) = item["text"].as_str() {
                    if text.len() > 1_048_576 {
                        return Err("Codex output exceeds the response limit.".into());
                    }
                    answer = text.to_owned();
                }
            }
            _ => {}
        }
    }
    Err("Codex emitted too many messages.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn codex_filters_other_threads_rejects_tools_and_uses_completed_answer() {
        let updates=concat!(
            "{\"id\":8,\"method\":\"item/tool/call\",\"params\":{}}\n",
            "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"other\",\"turn\":{\"id\":\"t\",\"status\":\"completed\"}}}\n",
            "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"a\",\"turnId\":\"t\",\"item\":{\"type\":\"agentMessage\",\"phase\":\"commentary\",\"text\":\"draft\"}}}\n",
            "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"a\",\"turnId\":\"t\",\"item\":{\"type\":\"agentMessage\",\"phase\":\"final_answer\",\"text\":\"answer\"}}}\n",
            "{\"method\":\"item/completed\",\"params\":{\"threadId\":\"a\",\"turnId\":\"x\",\"item\":{\"type\":\"agentMessage\",\"text\":\"wrong\"}}}\n",
            "{\"method\":\"turn/completed\",\"params\":{\"threadId\":\"a\",\"turn\":{\"id\":\"t\",\"status\":\"completed\"}}}\n"
        );
        let mut reply = Vec::new();
        let mut reader = updates.as_bytes();
        assert_eq!(
            codex_answer(&mut reply, &mut reader, "a", "t", None)
                .await
                .unwrap(),
            "answer"
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&reply).unwrap()["error"]["code"],
            -32601
        );
    }
    #[tokio::test]
    async fn codex_does_not_promote_interrupted_or_failed_responses() {
        let partial="{\"method\":\"item/completed\",\"params\":{\"threadId\":\"a\",\"turnId\":\"t\",\"item\":{\"type\":\"agentMessage\",\"text\":\"partial\"}}}\n";
        let mut reader = partial.as_bytes();
        assert!(codex_answer(&mut Vec::new(), &mut reader, "a", "t", None)
            .await
            .is_err());
        let failed = format!(
            "{partial}{}\n",
            json!({"method":"turn/completed","params":{"threadId":"a","turn":{"id":"t","status":"failed","error":{"message":"quota exceeded"}}}})
        );
        assert_eq!(
            codex_answer(&mut Vec::new(), &mut failed.as_bytes(), "a", "t", None)
                .await
                .unwrap_err(),
            "quota exceeded"
        );
    }

    fn prompt() -> Prompt {
        Prompt {
            text: "Q".into(),
            images: vec![],
            model: None,
            effort: None,
            channel: None,
            audio: vec![
                Audio {
                    channel: "[mic]".into(),
                    data: "data1".into(),
                },
                Audio {
                    channel: "[system]".into(),
                    data: "data2".into(),
                },
            ],
        }
    }

    #[test]
    fn google_requires_signed_in_tier_and_models() {
        let mut info =
            json!({"configOptions":[{"id":"model","options":[{"value":"gemini-helium"}]}]});
        assert!(verify_google(&info).is_err());
        info["_meta"] = json!({"antigravity":{"tier":{"id":"free-tier"}}});
        assert!(verify_google(&info).is_ok());
        info["configOptions"] = json!([]);
        assert!(verify_google(&info).is_err());
    }

    #[test]
    fn preserves_clip_order_and_uses_native_input_protocol() {
        let mut data = prompt();
        assert!(data.validate(Codex).is_err());
        let parts = data.parts(Codex);
        assert_eq!(parts[0]["text"], "Q");
        assert_eq!(parts[1]["url"], "data:audio/wav;base64,data1");
        assert_eq!(parts[2]["url"], "data:audio/wav;base64,data2");
        let parts = prompt().parts(Google);
        assert_eq!(
            parts[2],
            json!({"type":"audio","mimeType":"audio/wav","data":"data2"})
        );
    }

    #[tokio::test]
    async fn cancellation_only_affects_matching_request() {
        let state = SubscriptionState::default();
        let (send, mut receive) = oneshot::channel();
        *state.active.lock().unwrap() = Some(("my-id".into(), send));
        cancel(&state, "other".into()).await.unwrap();
        assert_eq!(receive.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        cancel(&state, "my-id".into()).await.unwrap();
        receive.await.unwrap();
    }
}
