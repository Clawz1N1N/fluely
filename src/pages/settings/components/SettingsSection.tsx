import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export const fieldStyle = "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-sm tabular-nums shadow-xs outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-60";
const baseButton = "inline-flex min-h-9 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45";
export const secondaryButton = baseButton + " border bg-background hover:bg-accent";
export const primaryButton = baseButton + " bg-primary text-primary-foreground hover:bg-primary/90";

export function SettingsSection({ id, title, icon: Icon, description, children }: {
  id?: string;
  title: string;
  icon: LucideIcon;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-card-foreground shadow-xs @lg:p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="my-auto">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

export function RangeField({ label, value, min = 0, max = 100, suffix = "%", onChange }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-sm">
      <span className="flex items-center justify-between gap-2">
        {label}
        <span className="rounded-md bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary tabular-nums">
          {value}{suffix}
        </span>
      </span>
      <input type="range" aria-label={label} aria-valuetext={value + suffix} min={min} max={max} value={value}
        className="h-5 w-full min-w-0 accent-primary"
        onChange={event => onChange(event.target.valueAsNumber)} />
    </label>
  );
}
