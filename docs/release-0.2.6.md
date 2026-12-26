# Fluely 0.2.6 beta 1

## Desktop controls

- The speaker beside the playback controls stops narration and saves the preference. It leaves microphone and system audio capture unchanged.
- The left strip has a captions button. It closes the chat and shows the latest reply in outlined white text. The right strip has a pencil button. Both controls are available in the layout editor.
- Drawing starts enabled. The model receives drawing instructions for a normal reply, worked steps, formulas, graphs and precise annotations. It can only draw inside Fluely. A model may omit or misplace annotations. Drawing does not grant permission to capture the screen.
- Chat and captions follow the newest text. Captions move around annotations when space permits. If the screen is full, the caption area takes priority.

## Timing

Select the microphone, system audio and screen independently. Chat and the bottom-right status share one countdown. Every five seconds by default, Fluely prepares one reasoning request from the selected sources. Silent audio and unchanged automatic screenshots are skipped. Transcription, image encoding, provider queues and generation take additional time.

In the capture settings, choose **After speech** to start a batch after a pause of approximately 360 ms. The maximum wait setting also handles uninterrupted speech. Local Whisper.cpp uses a shorter encoder window for compatible recordings up to ten seconds. Short utterances can lose context. Use interval mode for predictable timing.

Click an active recording status to send the selected inputs early. The screenshot button can still take a single image when periodic screen capture is off. Only activate sources you want to share. Speech recognition providers may receive separate audio clips before the combined reasoning request.

## Subscription limits

The chat header shows remaining quota reported by the selected official CLI. Hover for reset times when available. Fluely checks the active service once a minute while chat is visible. A missing login, inaccessible profile or unavailable limit data produces an unavailable status.

Antigravity text now streams as the official CLI returns it. Codex replies appear after the CLI completes the turn. On Windows, a restricted process can read the Codex model list but fail to open its state database. In that case quotas and chat may be unavailable even when the standalone CLI works.

These controls target desktop overlays. Android retains its foreground capture workflow. Windows requires WebView2. macOS builds are ad-hoc signed and not notarized. Back up your profile before trying a beta.
