import { Check, ChevronRight, Copy, Info, X } from "lucide-react";
import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

export const cx = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");

type DataAttributes = { [key: `data-${string}`]: string | undefined };

export function Switch({ checked, onChange, label, className, ...rest }: {
  checked: boolean;
  onChange(next: boolean): void;
  label: string;
  className?: string;
} & DataAttributes) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors",
        checked ? "border-accent bg-accent" : "border-line-strong bg-panel-2",
        className,
      )}
      {...rest}
    >
      <span
        className={cx(
          "absolute top-[2px] h-3 w-3 rounded-full shadow-sm transition-transform",
          checked ? "translate-x-[15px] bg-accent-fg" : "translate-x-[2px] bg-fg-3",
        )}
      />
    </button>
  );
}

export function Slider({ value, onChange, label, min = 0, max = 100, step = 5, suffix = "%", id, ...rest }: {
  value: number;
  onChange(next: number): void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  id?: string;
} & DataAttributes) {
  const fill = `${((value - min) / (max - min)) * 100}%`;
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="range"
        className="slider"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ["--fill" as string]: fill }}
        onChange={event => onChange(Number(event.currentTarget.value))}
        {...rest}
      />
      <span className="num w-10 shrink-0 text-right text-[11px] text-fg-3">{value}{suffix}</span>
    </div>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export function Segmented<T extends string>({ value, options, onChange, label, id, compact }: {
  value: T;
  options: SegmentOption<T>[];
  onChange(next: T): void;
  label: string;
  id?: string;
  compact?: boolean;
}) {
  return (
    <div id={id} role="radiogroup" aria-label={label} className="inline-flex rounded-[7px] border border-line bg-panel-2 p-[2px]">
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={option.value}
            title={option.label}
            onClick={() => onChange(option.value)}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-[5px] font-medium transition-colors",
              compact ? "h-6.5 px-2 text-[11.5px]" : "h-7 px-2.5 text-[12px]",
              active ? "bg-panel-solid font-semibold text-fg shadow-xs ring-1 ring-line" : "text-fg-3 hover:text-fg",
            )}
          >
            {option.icon}
            <span className={option.icon && compact ? "sr-only" : undefined}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// A one-line command or URL that truncates instead of scrolling.
export function CopyChip({ text, className, label }: { text: string; className?: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1400);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      title={text}
      aria-label={label ?? `Copy ${text}`}
      onClick={async () => setState((await copyText(text)) ? "copied" : "failed")}
      className={cx(
        "copy-chip group flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-[6px] border border-line bg-panel-2 px-2.5 py-1.5 text-left transition-colors hover:border-line-strong",
        className,
      )}
    >
      <code className="num min-w-0 flex-1 truncate text-[11.5px] text-fg-2">{text}</code>
      <span className="shrink-0 text-[11px] font-semibold text-fg-3 group-hover:text-fg">
        {state === "copied" ? <Check size={13} className="text-ok" /> : state === "failed" ? "Select" : <Copy size={13} />}
      </span>
    </button>
  );
}

export function Badge({ tone = "neutral", children, className, id, ...rest }: {
  tone?: "neutral" | "ok" | "warn" | "danger" | "accent";
  children: ReactNode;
  className?: string;
  id?: string;
} & DataAttributes) {
  const tones = {
    neutral: "border-line bg-panel-2 text-fg-2",
    ok: "border-ok/25 bg-ok/10 text-ok",
    warn: "border-warn/25 bg-warn/10 text-warn",
    danger: "border-transparent bg-danger text-white",
    accent: "border-accent/25 bg-accent-soft text-accent",
  };
  return (
    <span id={id} className={cx("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] border px-1.5 py-[1px] text-[10.5px] font-medium", tones[tone], className)} {...rest}>
      {children}
    </span>
  );
}

export function StatusDot({ state }: { state: "ok" | "warn" | "error" | "off" }) {
  const color = { ok: "bg-ok", warn: "bg-warn", error: "bg-danger", off: "bg-fg-3/50" }[state];
  return <span className={cx("inline-block h-2 w-2 shrink-0 rounded-full", color)} aria-hidden="true" />;
}

// ⓘ button that discloses provenance and legal-access detail inline.
export function InfoToggle({ open, onToggle, label }: { open: boolean; onToggle(): void; label: string }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={cx("layer-info-btn inline-flex h-6 w-6 items-center justify-center rounded-md text-fg-3 hover:bg-panel-2 hover:text-fg", open && "bg-panel-2 text-fg")}
    >
      <Info size={14} />
    </button>
  );
}

export function SectionHeader({ title, count, showZeroCount, open, onToggle, action, className }: {
  title: string;
  count?: number | undefined;
  showZeroCount?: boolean;
  open?: boolean;
  onToggle?(): void;
  action?: ReactNode;
  className?: string;
}) {
  const showCount = count !== undefined && (count > 0 || showZeroCount || Boolean(onToggle));
  const label = (
    <>
      <span>{title}</span>
      {showCount && <span className="num ml-1.5 text-[12px] font-normal text-fg-3">{count}</span>}
    </>
  );
  return (
    <div className={cx("mb-2 flex items-center justify-between gap-2", className)}>
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="group -ml-1 inline-flex min-w-0 items-center gap-1 rounded-[5px] px-1 py-0.5 text-left text-[13px] font-semibold tracking-[-0.01em] text-fg transition-colors hover:bg-panel-2"
        >
          <ChevronRight
            size={14}
            className={cx("shrink-0 text-fg-3 transition-transform duration-150 group-hover:text-fg", open && "rotate-90")}
          />
          {label}
        </button>
      ) : (
        <h3 className="m-0 text-[13px] font-semibold tracking-[-0.01em] text-fg">
          {label}
        </h3>
      )}
      {action && <div className=" flex shrink-0 items-center gap-1.5">{action}</div>}
    </div>
  );
}

export function CloseButton({ onClick, label }: { onClick(): void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="btn btn-ghost btn-icon h-8">
      <X size={16} />
    </button>
  );
}

export function Message({ id, text, error, className }: { id?: string; text: string; error?: boolean; className?: string }) {
  return (
    <p id={id} role="status" hidden={!text} data-error={String(Boolean(error))} className={cx("m-0 text-[12px] leading-snug", error ? "text-danger" : "text-fg-2", className)}>
      {text}
    </p>
  );
}

export function IconButton({ label, children, className, ...rest }: { label: string; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement> & DataAttributes) {
  return (
    <button type="button" aria-label={label} title={label} className={cx("btn btn-icon", className)} {...rest}>
      {children}
    </button>
  );
}

export function useStableId(prefix: string) {
  return `${prefix}-${useId().replaceAll(":", "")}`;
}
