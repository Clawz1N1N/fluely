# Fluely 0.2.4 beta 1

## Settings and performance

- Find pages, AI modules and settings tabs with Ctrl+K or Command+K. The dashboard shows which services are configured.
- Choose a provider by its local logo. Existing accounts keep their saved key when editing models. Open a model to adjust capabilities, reasoning and quotas.
- Appearance, Overlay, Capture, Layout and Application now have dedicated tabs. Keyboard shortcuts can be filtered by action or key.
- Settings pages load on demand. Code highlighting is bundled for 26 common languages. Other fenced code remains readable and copyable.

## Live screen

Open the chat in interaction mode and choose **Live screen**. On Android use the same control in the chat. Enter a Google Gemini API key, choose an available Live model (default `gemini-4-live`), type a question, then select **Start sharing**. Android will ask which screen or application to share. On desktop the configured monitor is used. Selecting all monitors uses the primary one for Live.

A dedicated encrypted Gemini Live WebSocket sends up to one JPEG frame per second, up to 1280 pixels on its longest edge. Further questions use the same connection. The red status counts transmitted frames. Responses are displayed as text from the model's audio transcript. Live has no mouse, keyboard, microphone or file access. This session is separate from ordinary chat, subscriptions, provider quotas and history. It can incur Google API charges. The app does not archive Live frames or save the session key. Provider retention policies still apply.

Choose **Stop sharing** to disconnect. Closing or hiding the desktop chat and entering Sleep also stop the stream. Android offers system projection controls. A lost connection requires an explicit restart. Protected surfaces may appear blank. Screen sharing may expose notifications, so choose a safe screen before starting.

## Other changes

- Desktop chat now separates microphone and system transcripts. Send pending speech with Ctrl+Alt+1 and screen context with Ctrl+Alt+2. Shortcuts can be changed in Settings.
- Optional screen annotations support text, math, arrows, regions and freehand paths. The assistant can request one fresh screenshot for a typed question with capture enabled.
- Desktop subscription integrations use the official Codex or Antigravity runtime when installed. Ordinary providers remain available.
- Android adds system dictation, playback capture on Android 10+ for apps that allow it, file attachments and speech controls where supported.
- Windows portable and installed profiles remain separate. Keep existing profile folders when upgrading.
- The dashboard and chat renderer load separately from floating controls. Obsolete browser voice assets and unused image codecs have been removed.

## Distribution

This is a testing release. Windows binaries are unsigned. macOS applications are ad hoc signed and not notarized. Android uses a beta signing certificate. Linux requires WebKitGTK 4.1, GTK, ALSA and PulseAudio or compatible services. Use X11 for desktop capture. See [platform limits](https://github.com/Clawz1N1N/fluely/blob/master/docs/platforms.md).

[OpenAI Skydive overview](https://learn.chatgpt.com/codex/features/skydive) · [Gemini Live capabilities](https://ai.google.dev/gemini-api/docs/live-guide) · [WebSocket protocol](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket)
