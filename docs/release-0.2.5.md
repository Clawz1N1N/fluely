# Fluely 0.2.5 beta 1

This is a test build. Keep a backup of your profile before trying it.

## Desktop chat

- Use the three selectors under the message box to choose a provider and API account, a model, and its reasoning effort. Codex and Antigravity use the installed official CLIs. Sign in to the appropriate service first. Available models and reasoning options depend on the account.
- Toggle the microphone, playback capture, and screen independently. Auto Mode uses the configured sources. Recording starts only after activation. The default interval is five seconds. In overlay settings you can set the screen interval from 2 to 3600 seconds. Audio uses the same interval up to 30 seconds.
- Press a recording status button to transcribe that source early. The paper plane flushes both active audio inputs. The screen button sends a single screenshot. Silent audio and unchanged automatic screenshots are filtered. Requests can wait for transcription or an earlier answer.
- Check the send history for timestamps and source counts. It shows dispatch to the request pipeline. A failed provider request still produces an error.
- Switching to a text-only model disables screenshot capture. Turning a source off discards unsent samples and queued content for that source. Data already sent to a provider cannot be recalled.

## Fixes and performance

- On Windows, if Codex cannot write to its usual profile, Fluely uses the official CLI with its own profile in Local App Data. Sign in from AI settings once in that case. Existing login files and permissions remain untouched.
- Removed an obsolete Codex option that prevented a session from starting. Startup errors and incomplete turns have distinct messages.
- Separated subscription state from API quota pauses. Model discovery runs when the model or reasoning menu opens.
- Limited pending audio work per source and stopped broadcasting chat archives to control windows. The original history remains in the chat.
- Android has account, model and effort selectors. Its foreground audio recording and screen capture use Android permissions. It does not include the desktop CLI integrations or the simultaneous desktop capture controls.

## Packages

Windows installers and portable builds require WebView2. Linux packages target x86-64 Debian-compatible systems. The macOS app bundles are ad-hoc signed and are not notarized. The ARM64 Android APK uses the Fluely beta signing key. Compare downloads against the included SHA256SUMS.txt.
