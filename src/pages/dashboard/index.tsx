import { ArrowUpRight, CheckCircle2, ChevronRight, CircleDashed, Keyboard, MessagesSquare, Palette, WandSparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { useMenuItems } from "@/hooks/useMenuItems";
import { useNeuralAvailability } from "@/hooks/useNeuralAvailability";
import { useI18n } from "@/lib/i18n";
import { PageLayout } from "@/layouts";

const Dashboard = () => {
  const { t } = useI18n();
  const availability = useNeuralAvailability();
  const { modules } = useMenuItems();
  const shortcuts = [
    { href: "/chats", label: t("Chats"), detail: t("Review saved conversations"), icon: MessagesSquare },
    { href: "/settings", label: t("Settings"), detail: t("Language, theme and overlay"), icon: Palette },
    { href: "/system-prompts", label: t("System prompts"), detail: t("Define how the assistant responds"), icon: WandSparkles },
    { href: "/shortcuts", label: t("Cursor & Shortcuts"), detail: t("Customize keyboard controls"), icon: Keyboard },
  ];

  return (
    <PageLayout title={t("Dashboard")} description="">
      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="relative overflow-hidden border-b bg-linear-to-r from-primary/10 to-blue-500/10 p-4 lg:p-5">
          <svg aria-hidden viewBox="0 0 320 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-y-0 right-0 h-full w-[42%] text-primary opacity-40">
            {Array.from({length: 14}, (_, i) => (
              <path key={i} d={`M0 110 C90 ${100 - i * 8}, 110 ${-75 + i * 12}, 185 48 S270 ${116 - i * 8}, 340 ${i * 6}`} stroke="currentColor" fill="none" />
            ))}
          </svg>
          <h2 className="relative text-lg font-semibold">{t("AI modules")}</h2>
          <p className="relative text-sm text-muted-foreground">
            {t("Configured: {count} of {total}", { count: modules.filter(({kind}) => availability[kind]).length, total: modules.length })}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2">
          {modules.map(({ kind, label, icon: Icon }) => (
            <Link key={kind} to={"/dev?kind=" + kind} className="group flex items-center gap-3 bg-card p-4 transition-colors hover:bg-accent focus-visible:-outline-offset-2 lg:p-5">
              <Icon aria-hidden className="size-5 shrink-0 text-primary" />
              <div className="min-w-0">
                <h3 className="text-sm font-medium">{label}</h3>
                {availability[kind] ?
                  <span className="mt-1 flex items-center gap-1 text-xs text-primary"><CheckCircle2 aria-hidden className="size-3.5" />{t("Configured")}</span> :
                  <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><CircleDashed aria-hidden className="size-3.5" />{t("Not configured")}</span>}
              </div>
              <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
            </Link>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-base font-semibold">{t("Quick access")}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {shortcuts.map(({ href, label, detail, icon: Icon }) => (
            <Link key={href} to={href} className="group flex items-start gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-primary/50">
              <Icon aria-hidden className="mt-0.5 size-[18px] shrink-0 text-primary" />
              <div>
                <h3 className="text-sm font-medium">{label}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</p>
              </div>
              <ArrowUpRight aria-hidden className="ml-auto size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
            </Link>
          ))}
        </div>
      </section>
    </PageLayout>
  );
};

export default Dashboard;
