# Choosing a local model

Open **AI settings**, select a task and choose **Local engines**. Stop a running engine before changing its weights. Search by name or language and select a download. Install the CPU engine separately or select an existing executable, then press **Start**. Piper needs its own executable and a saved voice selection.

The bundled snapshot contains 73 transcribe.cpp ASR entries with 385 file variants, 33 whisper.cpp files, 28 reasoning variants, 10 visual variants and 193 Piper voices. Counts include different quantizations of the same model. Six Piper voices and 16 transcribe.cpp entries advertise Ukrainian. English-only Whisper files are excluded by the Ukrainian filter.

**Add from Hugging Face** queries the [Hub API](https://huggingface.co/docs/hub/api) on demand. The query and language go to Hugging Face. The app requests public metadata without credentials. Use an exact owner/repository ID for untagged repositories. Clear the language filter if the publisher has omitted language tags. Results load in pages. The app filters and sorts the loaded files. Repositories with restricted downloads, missing checksums, split GGUF files or missing companion files may be unavailable. File format alone cannot guarantee compatibility with the local runtime. Use trusted sources and review the model and voice licenses before use.

Downloads use a fixed repository revision. The app checks file sizes and SHA-256 for LFS objects, and Git blob IDs for ordinary Piper JSON files. Projectors and voice configurations count toward the displayed download size. The downloader never runs code from model repositories. The CPU and GPU memory required to run a model may exceed its file size.

## Reading the speech benchmarks

The figures below come from the [transcribe.cpp v0.4.0 catalog](https://github.com/handy-computer/transcribe.cpp/releases/download/v0.4.0/catalog.db). WER measures the percentage of word edits against the reference on the Ukrainian FLEURS test set. Lower is better. CPU speed is the duration of audio divided by processing time on a Ryzen 7 PRO 4750U using the dots sample. Higher is faster. These measurements use Q8_0. Speed and accuracy come from separate tests. Different audio, hardware, runtime and quantization can change both.

| Model | Download MB | Ukrainian WER | CPU speed |
|---|---:|---:|---:|
| Parakeet Ultra | 741 | 5.71% | 11.47× |
| Whisper Large v3 | 1669 | 6.28% | 1.13× |
| Parakeet TDT 0.6B v3 | 740 | 6.84% | 12.11× |
| Whisper Large v3 Turbo | 887 | 7.31% | 1.74× |
| Canary 1B v2 | 1145 | 10.58% | 7.02× |
| Whisper Medium | 832 | 11.59% | 2.26× |
| Nemotron 3.5 ASR Streaming | 752 | 14.88% | 9.53× |
| Whisper Small | 270 | 20.42% | 6.65× |

Sizes are rounded up in decimal MB. The app only shows a score when it has a matching measurement. The sample name follows each speed figure. Compare models on the same sample. For example, Moonshine Tiny UK uses uk-long and cannot be ranked directly against dots. The published speed of a streaming model does not include Fluely's pause detection or the time a reasoning provider spends answering.

### Coverage of the [Artificial Analysis comparison](https://artificialanalysis.ai/speech-to-text/non-streaming)

The site measures hosted endpoints. Its aggregate error rates and service throughput do not measure local Ukrainian transcription. The catalog therefore uses local runtime measurements.

- The snapshot covers Voxtral Small and Mini, Nemotron 3.5, Whisper Large v2 and v3 including v3 Turbo, Canary Qwen 2.5B, Parakeet TDT 0.6B v2 and v3, Parakeet RNNT 1.1B, and Cohere Transcribe. Check each variant's language list. The hosted version may use different weights.
- Local Qwen3 ASR 0.6B and 1.7B have their own entries. The Flash endpoint and Qwen3 Omni have different interfaces. WhisperX adds an alignment and diarization pipeline to Whisper.
- SOV-Transcribe-1, Inkling, Raon Speech and Gemma 4 12B have no matching ASR entry in the pinned runtime catalog. Their leaderboard results do not establish support for loading their weights in this engine.

To refresh the index from the repository root, run `node scripts/refresh-local-catalog.mjs` with Node 24 or newer. Review the changed revisions and run the catalog tests. The generator verifies the upstream database digest and refuses to replace the snapshot after an incomplete fetch.
