# Fluely 0.2.7 beta 1

## Telegram

Link a bot or sign in to your Telegram account. The bot sends to its linked chat. Signing in as a user lets Fluely send to your own **Saved Messages**. These are separate destinations, with independent controls.

Turn on the destinations you want for the current session. Fluely mirrors new chat questions and completed replies, including answers shown as desktop captions. It skips earlier history and hidden model context. Review the destination before enabling a mirror, especially in shared chats.

The integration runs on the device and connects to Telegram directly. You do not need a separate host or a paid broadcast service. Delivery requires an internet connection and is subject to Telegram limits. Keep bot tokens, Telegram login codes and two-step verification passwords private.

## Illustrated answers

Fluely renders diagrams, math and embedded model images locally. Both Telegram destinations can send pictures alongside reply text. Under Telegram settings, turn off **Also send each reply as an image** to skip images of plain prose. Input screenshots and documents are excluded. The model can still quote them in a reply.

Try a mapping diagram, a function with a discontinuity, long division using Euclid’s algorithm, or matrix row addition. The chat archive retains the original PNG files. Photo delivery uses Telegram’s normal compression and rate limits.

## Desktop audio and subscriptions

- **Hybrid** is the default. Fluely sends audio to a compatible Codex or Antigravity model and prepares a transcript in parallel. If the model fails or takes too long to begin replying, Fluely retries once with the transcript. Set up speech recognition to enable this backup. A retry can consume additional quota.
- **Direct** sends audio without a separate transcript. **Classic** transcribes first and sends text to the answering model. Models without audio support and Sleep mode use transcripts.
- Choose a mode in **Settings → Capture**. A cloud speech recognizer can receive the same audio as the subscription service in hybrid mode. Choose a local recognizer for local transcription.
- Fluely prepares the selected subscription client in the background and reuses it for fresh sessions. Both Codex and Antigravity can stream replies. Sign in with the official CLI before selecting a subscription.
- The local model catalog includes Hugging Face search. Check model compatibility and licensing before downloading.

## Downloads

Windows x64 includes the standalone executable, portable ZIP, MSI and setup EXE. Windows requires WebView2. Linux x64 uses a Debian package. Choose the macOS archive for Apple silicon or Intel. Both app bundles are ad-hoc signed and lack notarization. Android ARM64 uses the Fluely beta signing key and keeps its mobile capture workflow.

Back up your profile before testing a beta. Verify downloads against `SHA256SUMS.txt`.
