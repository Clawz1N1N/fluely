import { Languages } from "lucide-react";
import { useI18n, type InterfaceLanguage } from "@/lib/i18n";
import { SettingsSection, fieldStyle } from "./SettingsSection";

export function InterfaceLanguage() {
  const { language, setLanguage, t } = useI18n();
  return (
    <SettingsSection id="interface-language" title={t("Interface Language")} icon={Languages}>
      <div className="flex flex-col gap-3 @lg:flex-row @lg:items-center @lg:justify-between">
        <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
          {t("Choose the language for menus and settings. The system language is used on first launch.")}
        </p>
        <select id="interface-language-select" aria-label={t("Interface Language")}
          className={fieldStyle + " @lg:w-48 @lg:shrink-0"}
          value={language} onChange={event => setLanguage(event.target.value as InterfaceLanguage)}>
          <option lang="uk" value="uk">Українська</option>
          <option lang="ru" value="ru">Русский</option>
          <option lang="en" value="en">English</option>
        </select>
      </div>
    </SettingsSection>
  );
}
