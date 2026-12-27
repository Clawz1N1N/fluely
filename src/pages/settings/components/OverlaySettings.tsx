import { useEffect, useRef, useState, type ReactNode } from "react";
import { Camera, ChevronDown, Layers, Save } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "@/lib/i18n";
import { listenChatPreferences, updateChatPreferences } from "@/lib/overlay/chat-preferences";
import type { AudioMode } from "@/lib/overlay/chat-preferences-core";
import type { ShellSettings } from "@/lib/overlay/contracts";
import { ACTION_LABELS, SHELL_ACTIONS } from "@/components/Shell/ShellControls";
import { Switch } from "@/components/ui/switch";
import { SettingsSection, RangeField, fieldStyle, primaryButton } from "./SettingsSection";

interface Capture {
  mode: "manual" | "interval" | "after_speech";
  interval: number;
  monitor: string;
  max_frames: number;
  max_long_side: number;
  jpeg_quality: number;
  dedup_threshold: number;
  max_wait_secs: number;
  microphone: boolean;
  system_audio: boolean;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium">{label}{children}</label>;
}

function Toggle({ label, checked, onChange }: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
      {label}
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function useSettings<T>(command: string) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    let active = true;
    void invoke<T>(command).then(value => {
      if (active) setSettings(value);
    }).catch(() => {
      if (active) setError("Could not load some settings. Reopen this page.");
    });
    return () => { active = false; };
  }, [command]);

  const save = async (write: () => Promise<unknown>, success: string, failure: string) => {
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      await write();
      setSettings(await invoke<T>(command));
      setFeedback(success);
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const status = error
    ? <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{t(error)}</p>
    : !settings || feedback
      ? <p role="status" className="text-sm text-muted-foreground">{t(feedback || "Loading settings…")}</p>
      : null;
  return { settings, setSettings, busy, status, setError, setFeedback, save, t };
}

const limits = [
  ["max_frames", "Maximum frames per request", 1, 10, 1],
  ["max_long_side", "Longer screenshot side, pixels", 256, 4096, 1],
  ["jpeg_quality", "JPEG quality, %", 1, 100, 1],
  ["dedup_threshold", "Поріг зміни зображення (0–1)", 0, 1, 0.01],
  ["max_wait_secs", "Maximum wait, seconds", 2, 3600, 1],
] as const;

export function AudioModePicker({ value, onChange }: { value: AudioMode; onChange: (mode: AudioMode) => void }) {
  const { t } = useI18n();
  const options = [
    ["hybrid", t("Hybrid · default"), t("Send audio and transcribe in parallel. If the audio request fails or times out, retry with the transcript.")],
    ["direct", t("Direct audio"), t("Send the recording to the model without a separate transcript or text retry.")],
    ["classic", t("Classic"), t("Transcribe first. The answering model receives only the transcript for each recording.")],
  ] as const;
  return (
    <fieldset className="min-w-0 space-y-2.5">
      <legend className="text-sm font-medium">{t("Audio processing")}</legend>
      <div className="grid gap-2 @2xl:grid-cols-3">
        {options.map(([mode, name, description]) => (
          <label key={mode} className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm transition-colors hover:bg-muted/50 has-checked:border-primary has-checked:bg-primary/5">
            <input className="mt-1 shrink-0 accent-primary" type="radio" name="audio_mode" value={mode}
              checked={value === mode} onChange={() => onChange(mode)} />
            <span>
              <span className="font-medium">{name}</span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{description}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="space-y-1 text-xs leading-relaxed text-muted-foreground" aria-live="polite">
        {value !== "classic" && <p>{t("Hybrid and direct modes send recordings from enabled sources to your selected Codex or Antigravity model. Sleep mode and models without audio support use transcripts only.")}</p>}
        {value !== "direct" && <p>{t("Transcription uses the speech recognizer you choose. A cloud recognizer also receives the recording.")}</p>}
        {value === "hybrid" && <p>{t("Hybrid audio needs speech recognition for text fallback.")}</p>}
      </div>
    </fieldset>
  );
}

export function CaptureSettings() {
  const { settings, setSettings, busy, status, setFeedback, save, t } = useSettings<Capture>("get_capture_settings");
  const [savedMode, setSavedMode] = useState<AudioMode>();
  const [draftMode, setDraftMode] = useState<AudioMode>();
  const [modeError, setModeError] = useState(false);
  useEffect(() => {
    let active = true;
    let off: (() => void) | undefined;
    void listenChatPreferences(prefs => {
      if (active) setSavedMode(prefs.audio_mode);
    }).then(stop => {
      if (active) off = stop;
      else stop();
    }).catch(() => { if (active) setModeError(true); });
    return () => { active = false; off?.(); };
  }, []);
  const change = (patch: Partial<Capture>) => {
    if (settings) setSettings({ ...settings, ...patch });
    setFeedback("Unsaved changes");
  };
  const byId = settings && !["primary", "all"].includes(settings.monitor);
  return (
    <SettingsSection icon={Camera} title={t("Screenshots and audio")}>
      {settings && (
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const capture = { ...settings };
          for (const [key] of limits) capture[key] = Number(data.get(key));
          if (data.has("interval")) capture.interval = Number(data.get("interval"));
          void save(async () => {
            await invoke("update_capture_settings", { settings: capture });
            if (draftMode && draftMode !== savedMode) {
              const prefs = await updateChatPreferences({ audio_mode: draftMode });
              setSavedMode(prefs.audio_mode);
            }
            setDraftMode(undefined);
          },
            "Screenshot and audio settings saved.", "Could not save screenshot and audio settings.");
        }}>
          <fieldset disabled={busy} className="min-w-0 space-y-5">
            <div className="grid items-end gap-4 @lg:grid-cols-2">
              <Field label={t("Send mode")}>
                <select className={fieldStyle} value={settings.mode}
                  onChange={event => change({ mode: event.target.value as Capture["mode"] })}>
                  <option value="manual">{t("Manual")}</option>
                  <option value="interval">{t("At intervals")}</option>
                  <option value="after_speech">{t("After speech")}</option>
                </select>
              </Field>
              <Field label={t("Display")}>
                <select className={fieldStyle} value={byId ? "id" : settings.monitor}
                  onChange={event => change({ monitor: event.target.value === "id" ? "0" : event.target.value })}>
                  <option value="primary">{t("Primary display")}</option>
                  <option value="all">{t("All displays")}</option>
                  <option value="id">{t("By identifier")}</option>
                </select>
              </Field>
              <div>
                <Field label={t("Automatic send interval, seconds")}>
                  <input className={fieldStyle} type="number" name="interval" min={2} max={3600} required
                    defaultValue={settings.interval}
                    onChange={() => setFeedback("Unsaved changes")} />
                </Field>
              </div>
              {byId && <Field label={t("Display identifier")}>
                <input className={fieldStyle} required value={settings.monitor}
                  onChange={event => change({ monitor: event.target.value })} />
              </Field>}
            </div>
            <p className="text-sm text-muted-foreground">{t("Selected inputs travel together every 5 seconds by default. After speech sends at the first pause or the maximum wait below. Tap any active source to send the batch early.")}</p>
            <div className="grid gap-3 @lg:grid-cols-2">
              <Toggle label={t("Microphone")} checked={settings.microphone} onChange={microphone => change({ microphone })} />
              <Toggle label={t("System sound")} checked={settings.system_audio} onChange={system_audio => change({ system_audio })} />
            </div>
            {savedMode && <AudioModePicker value={draftMode ?? savedMode} onChange={mode => {
              setDraftMode(mode);
              setFeedback("Unsaved changes");
            }} />}
            {modeError && <p role="alert" className="text-sm text-destructive">{t("Could not load some settings. Reopen this page.")}</p>}
            <details className="group border-y py-4">
              <summary className="flex items-center justify-between gap-2 text-sm font-medium">
                {t("Image quality and limits")}
                <ChevronDown className="size-4 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="mt-4 grid items-end gap-4 @lg:grid-cols-2">
                {limits.map(([key, label, min, max, step]) => (
                  <Field key={key} label={t(label)}>
                    <input type="number" className={fieldStyle} name={key} min={min} max={max} step={step}
                      defaultValue={settings[key]} required onChange={() => setFeedback("Unsaved changes")}
                      onInvalid={event => event.currentTarget.closest("details")?.setAttribute("open", "")} />
                  </Field>
                ))}
              </div>
            </details>
            <button className={primaryButton} type="submit">
              <Save className="size-4" aria-hidden="true" />{t(busy ? "Saving…" : "Save screenshots and audio")}
            </button>
          </fieldset>
        </form>
      )}
      {status}
    </SettingsSection>
  );
}

const transparency = (opacity: number) => Math.round((1 - opacity) * 100);
const appearanceError = "Could not apply all interface settings.";

export function OverlaySettings() {
  const { settings: shell, setSettings, busy, status, setError, setFeedback, save, t } = useSettings<ShellSettings>("get_shell_settings");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<ShellSettings | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const apply = (settings: ShellSettings) => {
    const next = queue.current.catch(() => {}).then(() => invoke("set_shell_appearance", { settings }));
    queue.current = next;
    return next;
  };
  const preview = (patch: Partial<ShellSettings>) => {
    if (!shell) return;
    const next = { ...shell, ...patch };
    setSettings(next);
    pending.current = next;
    setFeedback("");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      pending.current = null;
      void apply(next).then(() => setError("")).catch(() => setError(appearanceError));
    }, 180);
  };
  useEffect(() => () => {
    clearTimeout(timer.current);
    // Switching tabs during the debounce interval should still save the last change.
    if (pending.current) void apply(pending.current).catch(console.error);
  }, []);
  return (
    <SettingsSection title={t("Overlay appearance")} icon={Layers}
      description={t("Changes apply immediately. Adjust individual groups in the layout editor.")}>
      {shell && (
        <fieldset disabled={busy} className="min-w-0 space-y-5">
          <Field label={t("Control layout")}>
            <select className={fieldStyle} value={shell.ui_mode}
              onChange={event => preview({ ui_mode: event.target.value as ShellSettings["ui_mode"] })}>
              <option value="sidestrips">{t("Side strips")}</option>
              <option value="topbottomstrips">{t("Top and bottom strips")}</option>
              <option value="buttons">{t("Separate buttons")}</option>
              <option value="custom">{t("Custom layout")}</option>
            </select>
          </Field>
          <div className="grid gap-4 @lg:grid-cols-2">
            <div>
              <RangeField label={t("Chat transparency")} max={85} value={transparency(shell.answer_opacity)}
                onChange={value => preview({ answer_opacity: 1 - value / 100 })} />
              <p className="mt-1 text-xs text-muted-foreground">{t("Chat becomes opaque in interaction mode.")}</p>
            </div>
            <RangeField label={t("Strip and group transparency")} max={95} value={transparency(shell.strip_opacity)}
              onChange={value => preview({ strip_opacity: 1 - value / 100 })} />
          </div>
          <details className="group border-y py-4">
            <summary className="flex items-center justify-between gap-2 text-sm font-medium">
              {t("Button transparency")}
              <ChevronDown className="size-4 group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="mt-4 grid gap-4 @lg:grid-cols-2">
              {SHELL_ACTIONS.map(action => (
                <RangeField key={action} label={t(ACTION_LABELS[action])} max={95}
                  value={transparency(shell.button_opacities[action] ?? 0.28)}
                  onChange={value => preview({ button_opacities: { ...shell.button_opacities, [action]: 1 - value / 100 } })} />
              ))}
            </div>
          </details>
          <div className="grid items-center gap-4 @lg:grid-cols-2">
            <Toggle label={t("Color shimmer")} checked={shell.shimmer} onChange={shimmer => preview({ shimmer })} />
            {shell.shimmer && <RangeField label={t("Shimmer period, seconds")} min={1} max={20} suffix=""
              value={shell.shimmer_speed} onChange={shimmer_speed => preview({ shimmer_speed })} />}
          </div>
          <button type="button" className={primaryButton} onClick={() => {
            clearTimeout(timer.current);
            pending.current = null;
            void save(() => apply(shell), "Interface appearance saved.", appearanceError);
          }}>
            <Save className="size-4" aria-hidden="true" />{t(busy ? "Saving…" : "Save appearance")}
          </button>
        </fieldset>
      )}
      {status}
    </SettingsSection>
  );
}
