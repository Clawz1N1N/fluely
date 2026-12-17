import { Check, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/contexts";
import { SettingsSection, RangeField } from "./SettingsSection";

const choices = [
  ["light", "Light", Sun, "bg-slate-100 text-slate-500"],
  ["dark", "Dark", Moon, "bg-slate-900 text-slate-300"],
  ["system", "System", Monitor, "bg-linear-to-r from-slate-100 from-50% to-slate-900 to-50% text-slate-500"],
] as const;

export function Theme() {
  const { t } = useI18n();
  const { theme, transparency, setTheme, onSetTransparency } = useTheme();
  return (
    <SettingsSection id="theme" title={t("Theme Customization")} icon={Palette}
      description={t("Choose a theme or follow your system settings.")}>
      <div className="grid grid-cols-3 gap-2 @lg:gap-3">
        {choices.map(([value, label, Icon, preview]) => (
          <label key={value} className="relative min-w-0 rounded-xl border p-1.5 transition-colors hover:border-primary/50 has-checked:border-primary has-checked:bg-primary/5 has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-primary">
            <input className="sr-only" type="radio" name="theme" value={value}
              checked={value === theme} onChange={() => setTheme(value)} />
            <span aria-hidden="true" className={"flex h-16 gap-2 rounded-lg border p-2 @lg:h-20 @lg:p-3 " + preview}>
              <span className="w-1/4 rounded bg-current/20" />
              <span className="my-auto grid flex-1 gap-1.5">
                <span className="h-1.5 w-2/3 rounded-full bg-teal-500" />
                <span className="h-1.5 rounded-full bg-current/35" />
                <span className="h-1.5 w-4/5 rounded-full bg-current/20" />
              </span>
            </span>
            <span className="mt-2 mb-1 flex items-center justify-center gap-1.5 text-xs font-medium @lg:text-sm">
              <Icon aria-hidden="true" className="hidden size-4 @sm:block" />{t(label)}
            </span>
            {theme === value && <Check aria-hidden="true" className="absolute top-3 right-3 size-5 rounded-full bg-primary p-1 text-primary-foreground" />}
          </label>
        ))}
      </div>
      <div className="border-t pt-4">
        <RangeField label={t("Window Transparency")} value={transparency} onChange={onSetTransparency} />
      </div>
    </SettingsSection>
  );
}
