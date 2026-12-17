import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Search, Sparkles } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { GithubIcon } from "@/components/Icons";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useMenuItems } from "@/hooks/useMenuItems";
import { useVersion } from "@/hooks/useVersion";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { tabs } from "@/pages/settings/tabs";

const linkStyle = "flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-[1.25] font-medium transition-colors hover:bg-muted hover:text-foreground lg:min-h-10 lg:text-sm";

export const Sidebar = () => {
  const { t } = useI18n();
  const { version, error } = useVersion();
  const { groups, modules, footerItems } = useMenuItems();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [linkError, setLinkError] = useState("");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !(event.ctrlKey || event.metaKey) || event.code !== "KeyK" || event.altKey || event.shiftKey) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { setOpen(false); }, [pathname]);

  const select = (href: string) => {
    setOpen(false);
    navigate(href);
  };
  const run = async (action: () => Promise<unknown>, fallback?: string) => {
    setLinkError("");
    try { await action(); }
    catch (reason) { setLinkError(fallback || String(reason)); }
  };
  const searchGroups = [
    ...groups,
    {
      label: t("AI modules"),
      items: modules.map(({ label, icon, kind }) => ({ label, icon, href: "/dev?kind=" + kind })),
    },
    {
      label: t("Settings"),
      items: tabs.map(([id, title, icon]) => ({ label: t(title), icon, href: "/settings?tab=" + id })),
    },
  ];

  return (
    <aside data-sidebar="sidebar" className="flex w-[192px] shrink-0 select-none flex-col overflow-y-auto border-r border-sidebar-border px-2.5 text-sidebar-foreground max-[740px]:w-16 lg:w-[232px] lg:px-3">
      <Link to="/dashboard" aria-label="Fluely" className="flex items-center gap-2.5 rounded-lg px-1.5 py-4 lg:py-6">
        <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-linear-to-br from-teal-500 to-blue-700 text-white shadow-sm">
          <Sparkles aria-hidden className="size-[19px]" />
        </span>
        <span className="text-lg font-bold tracking-tight text-foreground max-[740px]:hidden">Fluely</span>
        {!error && version && <span className="mt-1 text-[11px] text-muted-foreground max-[740px]:hidden">v{version}</span>}
      </Link>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger title={t("Search sections")} aria-label={t("Search sections")} className="flex min-h-8 items-center justify-center gap-2 rounded-lg border bg-background/70 px-2 text-xs text-muted-foreground hover:border-primary/50 lg:min-h-9">
          <Search aria-hidden className="size-4 shrink-0" />
          <span className="mr-auto max-[740px]:hidden">{t("Search")}</span>
          <kbd className="rounded border bg-card px-1 text-[10px] max-[740px]:hidden">{/Macintosh/.test(navigator.userAgent) ? "⌘K" : "Ctrl K"}</kbd>
        </DialogTrigger>
        <DialogContent aria-describedby={undefined} className="overflow-hidden p-0">
          <DialogTitle className="sr-only">{t("Search sections")}</DialogTitle>
          <Command label={t("Search sections")}>
            <CommandInput placeholder={t("Search sections")} className="pr-10" />
            <CommandList className="max-h-[min(65vh,420px)] p-1">
              <CommandEmpty>{t("No matching sections")}</CommandEmpty>
              {searchGroups.map(group => (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.items.map(item => (
                    <CommandItem key={item.href} value={item.label} keywords={item.href.endsWith("=appearance") ? [item.href, t("Interface Language"), t("Language, theme and overlay")] : [item.href]} onSelect={() => select(item.href)} className="py-2">
                      <item.icon aria-hidden className="size-4" />
                      {item.label}
                    </CommandItem>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>

      <nav aria-label={t("Navigation")} className="flex-1 space-y-3 py-3 lg:space-y-5 lg:py-5">
        {groups.map(group => (
          <div key={group.label}>
            <p className="mb-1 px-2.5 text-[10px] font-semibold uppercase tracking-[.1em] text-muted-foreground max-[740px]:sr-only">{group.label}</p>
            {group.items.map(item => {
              const active = pathname === item.href || pathname.startsWith(item.href + "/") || (item.href === "/dev" && pathname === "/dev-space");
              return (
                <Link key={item.href} to={item.href} title={item.label} aria-label={item.label} aria-current={active ? "page" : undefined}
                  className={cn(linkStyle, active && "bg-sidebar-accent text-sidebar-accent-foreground font-semibold hover:bg-sidebar-accent hover:text-sidebar-accent-foreground")}>
                  <item.icon className="size-[17px] shrink-0" aria-hidden />
                  <span className="max-[740px]:hidden">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {linkError && <p role="alert" className="select-text wrap-anywhere text-xs text-destructive">{linkError}</p>}
      <div className="dashboard-footer border-t py-2">
        <button type="button" title="GitHub" aria-label="GitHub" className={linkStyle}
          onClick={() => void run(() => invoke("open_repository"), t("Could not open the browser.") + " https://github.com/Clawz1N1N/fluely")}>
          <GithubIcon className="size-4 shrink-0" />
          <span className="max-[740px]:hidden">GitHub</span>
          <ArrowUpRight aria-hidden className="ml-auto size-3.5 opacity-60 max-[740px]:hidden" />
        </button>
        {footerItems.map(({ label, icon: Icon, href, action }) => (
          <button type="button" key={label} title={label} aria-label={label} className={cn(linkStyle, !href && "hover:bg-destructive/10 hover:text-destructive")}
            onClick={() => void run(() => href !== undefined ? openUrl(href) : action())}>
            <Icon aria-hidden className="size-4 shrink-0" />
            <span className="max-[740px]:hidden">{label}</span>
            {href && <ArrowUpRight aria-hidden className="ml-auto size-3.5 shrink-0 opacity-60 max-[740px]:hidden" />}
          </button>
        ))}
      </div>
    </aside>
  );
};
