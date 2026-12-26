//! Hugging Face weights only. Do not install executables or follow repository paths on disk.
use super::*;
#[derive(Deserialize)]
pub struct Selection {
    kind: String,
    id: String,
    revision: String,
    files: Vec<(String, u64, String)>,
}
fn valid(selection: &Selection) -> bool {
    let Selection {
        kind,
        id,
        revision,
        files,
    } = selection;
    let component = |part: &str| {
        !part.is_empty()
            && part.len() <= 180
            && !part.starts_with('.')
            && !part.ends_with('.')
            && part
                .chars()
                .all(|c| c.is_alphanumeric() || "._-".contains(c))
    };
    let hash = |s: &str, n: usize| s.len() == n && s.bytes().all(|c| c.is_ascii_hexdigit());
    let piper = kind == "piper";
    matches!(
        kind.as_str(),
        "vision" | "brain" | "stt" | "gguf-asr" | "piper"
    ) && id.is_ascii()
        && id.split('/').count() == 2
        && id.split('/').all(component)
        && hash(revision, 40)
        && files.len() == if kind == "vision" || piper { 2 } else { 1 }
        && (!piper || files[1].0 == format!("{}.json", files[0].0))
        && files.iter().enumerate().all(|(i, (name, size, sha))| {
            let lower = name.to_ascii_lowercase();
            name.len() <= 360
                && name.split('/').all(component)
                && if piper && i == 1 {
                    (2..=4_194_304).contains(size) && (hash(sha, 40) || hash(sha, 64))
                } else {
                    lower.ends_with(if piper {
                        ".onnx"
                    } else if kind == "stt" {
                        ".bin"
                    } else {
                        ".gguf"
                    }) && lower.contains("mmproj") == (i == 1)
                        && (1_024..=512 * 1024 * 1024 * 1024u64).contains(size)
                        && hash(sha, 64)
                }
        })
}
#[tauri::command]
pub fn cancel_catalog_download(
    window: tauri::WebviewWindow,
    state: State<'_, LocalEngineState>,
) -> Result<(), String> {
    if window.label() != "dashboard" {
        return Err("Open AI settings".into());
    }
    state.cancel_download.store(true, Ordering::Release);
    Ok(())
}
#[tauri::command]
pub async fn install_catalog_model(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, LocalEngineState>,
    selection: Selection,
) -> Result<InstalledModel, String> {
    use tokio::io::AsyncWriteExt;
    if window.label() != "dashboard" || !valid(&selection) {
        return Err("Invalid catalog selection".into());
    }
    let _lock = state
        .installing
        .try_lock()
        .map_err(|_| "Another download is active")?;
    state.cancel_download.store(false, Ordering::Release);
    let Selection {
        kind,
        id,
        revision,
        files,
    } = selection;
    let base = crate::app_paths::data_dir(&app)?.join("models").join("hub");
    let root = base.join(format!("{}-{}", id.replace('/', "--"), revision));
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .read_timeout(Duration::from_secs(45))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(14400))
        .build()
        .map_err(|e| e.to_string())?;
    let total: u64 = files.iter().map(|f| f.1).sum();
    let mut completed = 0u64;
    let mut paths: Vec<String> = vec![];
    for (name, bytes, sha) in files {
        let config = kind == "piper" && !paths.is_empty();
        let dest = if config {
            PathBuf::from(format!("{}.json", paths[0]))
        } else {
            root.join(format!(
                "{}-{}",
                &sha[..12],
                name.rsplit('/').next().unwrap()
            ))
        };
        let report = |received: u64| {
            let _=window.emit("local-model-download",serde_json::json!({"kind":kind,"name":name,"received":completed+received,"total":total}));
        };
        report(0);
        let verified = if config && sha.len() == 40 {
            // Small non-LFS files on the Hub carry a Git blob ID.
            if std::fs::metadata(&dest).is_ok_and(|m| m.len() == bytes) {
                let mut digest = blob_digest(bytes);
                digest.update(&tokio::fs::read(&dest).await.map_err(|e| e.to_string())?);
                hex_sha(digest.finish().as_ref()) == sha
            } else {
                false
            }
        } else {
            verify_model_file(dest.clone(), bytes, sha.clone()).await?
        };
        if !verified {
            let partial = dest.with_extension(format!("{}.part", std::process::id()));
            let output = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&partial)
                .await
                .map_err(|e| e.to_string())?;
            let _cleanup = PartialModel(partial.clone());
            let mut output = output;
            let request = client
                .get(format!(
                    "https://huggingface.co/{id}/resolve/{revision}/{name}"
                ))
                .send();
            let mut response = cancellable(request, &state.cancel_download)
                .await?
                .error_for_status()
                .map_err(|e| e.without_url().to_string())?;
            if response.content_length().is_some_and(|n| n != bytes) {
                return Err("Unexpected model size".into());
            }
            let mut downloaded = 0;
            let mut hash = if config && sha.len() == 40 {
                blob_digest(bytes)
            } else {
                ring::digest::Context::new(&ring::digest::SHA256)
            };
            let mut tick = Instant::now();
            while let Some(data) = cancellable(response.chunk(), &state.cancel_download).await? {
                downloaded += data.len() as u64;
                if downloaded > bytes {
                    return Err("Unexpected model size".into());
                }
                output.write_all(&data).await.map_err(|e| e.to_string())?;
                hash.update(&data);
                if tick.elapsed() >= Duration::from_millis(200) {
                    report(downloaded);
                    tick = Instant::now();
                }
            }
            output.flush().await.map_err(|e| e.to_string())?;
            output.sync_all().await.map_err(|e| e.to_string())?;
            drop(output);
            if downloaded != bytes || hex_sha(hash.finish().as_ref()) != sha {
                return Err("Model checksum mismatch".into());
            }
            if kind != "piper" {
                core::validate_model(&partial, kind == "stt")?;
            }
            if config {
                let data = tokio::fs::read(&partial).await.map_err(|e| e.to_string())?;
                let json: serde_json::Value =
                    serde_json::from_slice(&data).map_err(|_| "Invalid Piper configuration")?;
                if !json["phoneme_id_map"].is_object() || !json["audio"]["sample_rate"].is_number()
                {
                    return Err("Invalid Piper configuration".into());
                }
            }
            std::fs::rename(&partial, &dest).map_err(|e| e.to_string())?;
        }
        if kind != "piper" {
            core::validate_model(&dest, kind == "stt")?;
        }
        report(bytes);
        completed += bytes;
        paths.push(dest.to_string_lossy().into_owned());
    }
    Ok(InstalledModel {
        name: id,
        model_path: paths.remove(0),
        mmproj_path: if kind == "vision" {
            paths.pop().unwrap_or_default()
        } else {
            String::new()
        },
    })
}

// A large Hub file can spend a long time waiting for its first byte.
async fn cancellable<T>(
    op: impl std::future::Future<Output = Result<T, reqwest::Error>>,
    cancel: &AtomicBool,
) -> Result<T, String> {
    tokio::pin!(op);
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err("Download cancelled".into());
        }
        tokio::select! {
            result=&mut op=>return result.map_err(|e|e.without_url().to_string()),
            _=tokio::time::sleep(Duration::from_millis(250))=>{}
        }
    }
}

fn blob_digest(bytes: u64) -> ring::digest::Context {
    let mut digest = ring::digest::Context::new(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY);
    digest.update(format!("blob {bytes}\0").as_bytes());
    digest
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancel_does_not_wait_for_network() {
        let cancel = AtomicBool::new(true);
        let result = cancellable::<()>(std::future::pending(), &cancel).await;
        assert_eq!(result.unwrap_err(), "Download cancelled");
    }
    #[test]
    fn piper_needs_the_matching_voice_config() {
        let mut s = Selection {
            kind: "piper".into(),
            id: "rhasspy/piper-voices".into(),
            revision: "1".repeat(40),
            files: vec![
                ("uk/voice.onnx".into(), 9000, "a".repeat(64)),
                ("uk/voice.onnx.json".into(), 2000, "b".repeat(40)),
            ],
        };
        assert!(valid(&s));
        s.files[1].0 = "uk/other.onnx.json".into();
        assert!(!valid(&s));
        s.files.clear();
        assert!(!valid(&s));
    }
    #[test]
    fn catalog_restricts_repository_paths_files_and_digests() {
        let mut s = Selection {
            kind: "brain".into(),
            id: "org/test".into(),
            revision: "a".repeat(40),
            files: vec![("q4/file.gguf".into(), 42000, "f".repeat(64))],
        };
        assert!(valid(&s));
        for name in [
            "../file.gguf",
            "drive:\\file.gguf",
            "x.exe",
            "//dir/x.gguf",
            "q?param=.gguf",
            "mmproj.gguf",
        ] {
            s.files[0].0 = name.into();
            assert!(!valid(&s));
        }
        s.files[0].0 = "file.gguf".into();
        s.kind = "vision".into();
        assert!(!valid(&s));
        s.files.push(("mmproj.gguf".into(), 12345, "c".repeat(64)));
        assert!(valid(&s));
        s.id = "bad/../path".into();
        assert!(!valid(&s));
    }
}
