import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { tabs } from "./tabs";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useI18n } from "@/lib/i18n";
import { PageLayout } from "@/layouts";
import { Theme } from "./components/Theme";
import { InterfaceLanguage } from "./components/InterfaceLanguage";
import { IdentitySettings } from "./components/IdentitySettings";
import { AppIconSettings } from "./components/AppIconSettings";
import { TelegramSettings } from "./components/TelegramSettings";
import { LayoutEditor } from "./components/LayoutEditor";
import { OverlayHotkeys } from "./components/OverlayHotkeys";
import { OverlaySettings, CaptureSettings } from "./components/OverlaySettings";

export default function Settings() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const requestedTab = params.get("tab");
  const active = tabs.find(([key]) => key === requestedTab)?.[0] ?? "appearance";
  const top = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState(() => new Set<string>());
  useEffect(() => {
    top.current?.scrollIntoView({ block: "nearest" });
    setVisited(previous => previous.has(active) ? previous : new Set(previous).add(active));
  }, [active]);
  // Mount draft editors on first use and keep their local edits across tab changes.
  const draftTab = (value: string) => ({
    value,
    forceMount: visited.has(value) ? true as const : undefined,
    hidden: active !== value,
    className: "min-w-0 space-y-4",
  });
  return (
    <PageLayout title={t("Settings")} description={t("Customize the interface, overlay and capture settings.")}>
      <Tabs value={active} onValueChange={tab => setParams({ tab }, { replace: true })} className="@container relative min-w-0 gap-5">
        <div ref={top} className="absolute top-0 scroll-mt-32" />
        <TabsList aria-label={t("Settings")} className="sticky top-0 z-10 grid h-auto w-full grid-cols-3 gap-1 rounded-xl border bg-muted p-1 @lg:grid-cols-5">
          {tabs.map(([value, title, Icon]) => (
            <TabsTrigger
              key={value}
              value={value}
              className="h-auto min-h-10 flex-col gap-1 rounded-lg px-1 py-2 text-xs whitespace-normal text-muted-foreground hover:text-foreground data-[state=active]:bg-card data-[state=active]:text-primary @2xl:flex-row @2xl:gap-2 @2xl:text-sm dark:data-[state=active]:bg-card dark:data-[state=active]:text-primary"
            >
              <Icon aria-hidden="true" />
              {t(title)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="appearance" className="space-y-4">
          <InterfaceLanguage />
          <Theme />
        </TabsContent>
        <TabsContent value="overlay" className="space-y-4">
          <OverlaySettings />
          <OverlayHotkeys />
        </TabsContent>
        <TabsContent {...draftTab("capture")}><CaptureSettings /></TabsContent>
        <TabsContent {...draftTab("layout")}><LayoutEditor /></TabsContent>
        <TabsContent {...draftTab("application")}>
          <TelegramSettings />
          <AppIconSettings />
          <IdentitySettings />
        </TabsContent>
      </Tabs>
    </PageLayout>
  );
}
