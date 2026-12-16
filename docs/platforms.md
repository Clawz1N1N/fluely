# Platform support

Check the [latest beta assets](https://github.com/Clawz1N1N/fluely/releases) for available builds. A successful build is not a device compatibility certification.

| Capability | Windows x64 | Linux x64 | macOS | Android ARM64 |
|---|---|---|---|---|
| Cloud models, local chat history and summaries | Yes | Yes | Yes | Chat and history, simpler mobile controls |
| Secure credentials | Credential Manager | Secret Service with secret-tool | Keychain | Keystore AES-GCM |
| Live video questions | Selected display | X11 recommended | Screen Recording permission | MediaProjection consent |
| Desktop overlays, screen drawing and global shortcuts | Yes | Compositor dependent | Accessibility and screen permissions | Floating launcher and touch controls, no desktop drawing windows |
| Microphone | CPAL | ALSA | CPAL | Foreground recording |
| System audio | WASAPI | PulseAudio monitor | Core Audio process tap | Android 10+, opt-in playback sources, one recording source at a time |
| Model subscriptions | Official CLI | Official CLI if available | Official CLI if available | Cloud APIs |
| Managed model downloads | Windows x64 | Manual compatible server | Manual compatible server | Compatible remote endpoint |
| System dictation | Installed recognizers | Use cloud or local STT | Use cloud or local STT | Android recognition intent |
| Document attachments | Office and PDF | Office and PDF | Office and PDF | WebView files and PDF. No LibreOffice bridge |

macOS requires 14.2 or later. Linux desktop capture, shortcuts, overlay positioning and capture exclusion depend on the compositor. Wayland may ask for repeated consent. Use an X11 session for uninterrupted capture. On Android the OS may restrict background recording, protected screens and playback. The phone UI does not provide desktop process aliases, system-wide shortcuts, Sleep automation or the desktop layout editor.

## Rebuilding

Run `npm ci` and `npm run tauri -- build` with Rust and the Tauri platform prerequisites installed. The Windows wrapper supplies the WiX resource directory. For Android install Java 17, the Android SDK and NDK, set NDK_HOME, install the aarch64-linux-android Rust target, then run `npx tauri android init --ci --skip-targets-install` and `npx tauri android build --apk --target aarch64 --ci`. Sign the unsigned output outside the repository. The beta workflow records per-platform build steps and retains unsigned build artifacts separately from release signing.
