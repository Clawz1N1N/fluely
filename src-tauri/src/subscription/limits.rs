use super::{
    acp_request, acp_response, acp_write, values, BufReader, Command, Duration, Mutex, Path, Stdio,
    Value,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{future::Future, time::Instant};

// Only expose quota information to the webview, never a CLI's raw account data.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Limit {
    group: String,
    window: String,
    remaining: String,
    reset: Option<String>,
}

#[derive(Default)]
pub struct LimitCache(Mutex<Option<(Instant, Vec<Limit>)>>, AtomicBool);

impl LimitCache {
    pub fn invalidate(&self) {
        self.1.store(true, Ordering::Release);
    }
    // Share one short-lived usage probe between sign-in, chat and the send path.
    // A plan with no published buckets can still be authenticated.
    pub async fn read(
        &self,
        probe: impl Future<Output = Result<Option<Vec<Limit>>, String>>,
    ) -> Result<Option<Vec<Limit>>, String> {
        let mut cache = self.0.lock().await;
        if self.1.swap(false, Ordering::AcqRel) {
            *cache = None;
        }
        if let Some((at, limits)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return Ok(Some(limits.clone()));
            }
        }
        let result = probe.await?;
        *cache = result
            .as_ref()
            .map(|limits| (Instant::now(), limits.clone()));
        Ok(result)
    }
}

fn percent(n: f64) -> String {
    let percentage = (n.clamp(0.0, 100.0) * 10.0 + 1e-9).floor() / 10.0;
    if percentage == 0.0 && n > 0.0 {
        return "<0.1%".into();
    }
    format!("{percentage}%")
}

pub fn google(data: &Value) -> Vec<Limit> {
    let mut limits = Vec::new();
    for group in values(&data["command"]["data"]["groups"]) {
        for bucket in values(&group["buckets"]) {
            let remaining = match bucket["remaining_fraction"].as_f64() {
                Some(fraction) => percent(fraction * 100.0),
                None => match bucket["remaining_count"].as_u64() {
                    Some(count) => count.to_string(),
                    None => continue,
                },
            };
            limits.push(Limit {
                group: group["name"].as_str().unwrap_or("Antigravity").into(),
                window: bucket["window"]
                    .as_str()
                    .or_else(|| bucket["name"].as_str())
                    .unwrap_or_default()
                    .into(),
                remaining,
                reset: bucket["reset_time"].as_str().map(String::from),
            });
        }
    }
    limits
}

pub(super) fn codex(data: &Value) -> Vec<Limit> {
    let mut limits = Vec::new();
    let append = |limits: &mut Vec<Limit>, id: &str, bucket: &Value| {
        for key in ["primary", "secondary"] {
            let window = &bucket[key];
            let Some(used) = window["usedPercent"].as_f64() else {
                continue;
            };
            limits.push(Limit {
                group: bucket["limitName"].as_str().unwrap_or(id).into(),
                window: window["windowDurationMins"]
                    .as_u64()
                    .map(|m| m.to_string())
                    .unwrap_or_default(),
                remaining: percent(100.0 - used),
                reset: window["resetsAt"].as_i64().map(|t| t.to_string()),
            });
        }
    };
    if let Some(map) = data["rateLimitsByLimitId"]
        .as_object()
        .filter(|m| !m.is_empty())
    {
        for (id, bucket) in map {
            append(&mut limits, id, bucket);
        }
    }
    if limits.is_empty() {
        let bucket = &data["rateLimits"];
        append(
            &mut limits,
            bucket["limitId"].as_str().unwrap_or("codex"),
            bucket,
        );
    }
    limits
}

// Codex app-server implements the same line-delimited JSON-RPC transport as ACP.
// No model turn, workspace commands, session history, or OAuth token handling.
pub async fn codex_usage(mut cli: Command, dir: &Path) -> Result<Vec<Limit>, String> {
    let mut child = cli
        .current_dir(dir)
        .args(["app-server", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Quota unavailable")?;
    let mut input = child.stdin.take().ok_or("Quota unavailable")?;
    let mut output = BufReader::new(child.stdout.take().ok_or("Quota unavailable")?);
    let mut unused = String::new();
    acp_request(
        &mut input,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo":{"name":"fluely","version":env!("CARGO_PKG_VERSION")}
        }),
    )
    .await?;
    acp_response(&mut input, &mut output, 1, None, &mut unused)
        .await
        .map_err(|_| "Quota unavailable")?;
    acp_write(&mut input, serde_json::json!({"method":"initialized"})).await?;
    acp_request(
        &mut input,
        2,
        "account/rateLimits/read",
        serde_json::json!({}),
    )
    .await?;
    let result = acp_response(&mut input, &mut output, 2, None, &mut unused)
        .await
        .map_err(|_| "Quota unavailable")?;
    drop(input);
    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    Ok(codex(&result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn quota_reads_share_success_but_retry_after_missing_login() {
        let cache = LimitCache::default();
        assert!(cache.read(async { Ok(None) }).await.unwrap().is_none());
        let (first, second) = tokio::join!(
            biased;
            cache.read(async { tokio::task::yield_now().await; Ok(Some(vec![])) }),
            cache.read(async { panic!("duplicate probe") })
        );
        assert!(first.unwrap().is_some() && second.unwrap().is_some());
        cache.invalidate();
        assert!(cache.read(async { Ok(None) }).await.unwrap().is_none());
    }

    #[test]
    fn codex_handles_multiple_buckets_without_double_counting_legacy_view() {
        let legacy = json!({"primary":{"usedPercent":100,"windowDurationMins":300,"resetsAt":123}});
        let mut data = json!({"rateLimits":legacy});
        assert_eq!(codex(&data)[0].remaining, "0%");
        data["rateLimitsByLimitId"] = json!({"codex":{"primary":null}});
        assert_eq!(codex(&data)[0].remaining, "0%");
        data["rateLimitsByLimitId"] = json!({"codex":{"primary":{"usedPercent":22},"secondary":{"usedPercent":30,"windowDurationMins":10080}},"other":legacy});
        let parsed = codex(&data);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].remaining, "78%");
        assert_eq!(parsed[1].window, "10080");
        assert_eq!(parsed[2].reset.as_deref(), Some("123"));
        assert!(codex(&json!({"rateLimits":{"primary":{}}})).is_empty());
    }

    #[test]
    fn google_uses_quota_groups_and_never_confuses_tokens_with_remaining_usage() {
        let parsed = google(
            &json!({"usage":{"total_tokens":92},"command":{"data":{"groups":[{"name":"Gemini","buckets":[
                {"window":"weekly","remaining_fraction":0.83,"reset_time":"2027-01-01T23:51:29Z"},
                {"remaining_count":4},{"remaining_fraction":0},{"name":"unknown"}
            ]}]}}}),
        );
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].remaining, "83%");
        assert_eq!(parsed[1].remaining, "4");
        assert_eq!(parsed[2].remaining, "0%");
        assert!(google(&json!({"usage":{"total_tokens":1}})).is_empty());
    }
}
