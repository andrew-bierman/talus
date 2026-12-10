import { Check, ChevronRight, Copy, Info, X } from "lucide-react";
import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

export const cx = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(" ");

type DataAttributes = { [key: `data-${string}`]: string | undefined };

// iOS 18 / macOS Sonoma pill toggle switch in Apple Green (#34C759 / #30D158).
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
        "relative inline-flex h-[24px] w-[42px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-200 ease-out",
        checked ? "bg-ok" : "bg-panel-3",
        className,
      )}
      {...rest}
    >
      <span
        className={cx(
          "h-[20px] w-[20px] rounded-full bg-white shadow-[0_2px_5px_rgba(0,0,0,0.22),0_0.5px_1px_rgba(0,0,0,0.12)] transition-transform duration-200 ease-out",
          checked ? "translate-x-[18px]" : "translate-x-0",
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
    <div className="flex items-center gap-2.5">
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
      <span className="num w-10 shrink-0 text-right text-[11.5px] text-fg-3">{value}{suffix}</span>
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
    <div id={id} role="radiogroup" aria-label={label} className="inline-flex items-center rounded-full bg-panel-2 p-[2.5px]">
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
              "inline-flex items-center justify-center gap-1.5 rounded-full font-medium transition-colors duration-150 ease-out",
              compact ? "h-[25px] px-2.5 text-[11.5px]" : "h-[28px] px-3 text-[12.5px]",
              active
                ? "bg-seg-active font-semibold text-fg shadow-xs"
                : "text-fg-2 hover:text-fg",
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

// One-line Apple inset code pill that copies cleanly without nested border clutter.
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
        "copy-chip group flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-[10px] bg-panel-2 px-3 py-1.5 text-left transition-colors duration-180 hover:bg-panel-3",
        className,
      )}
    >
      <code className="num min-w-0 flex-1 truncate text-[11.5px] text-fg-2">{text}</code>
      <span className="shrink-0 text-[11px] font-semibold text-accent">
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
    neutral: "bg-panel-2 text-fg-2",
    ok: "bg-ok/14 text-ok",
    warn: "bg-warn/15 text-warn",
    danger: "bg-danger text-white",
    accent: "bg-accent-soft text-accent",
  };
  return (
    <span id={id} className={cx("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-[2px] text-[11px] font-semibold", tones[tone], className)} {...rest}>
      {children}
    </span>
  );
}

export function StatusDot({ state }: { state: "ok" | "warn" | "error" | "off" }) {
  const color = { ok: "bg-ok", warn: "bg-warn", error: "bg-danger", off: "bg-fg-3/50" }[state];
  return <span className={cx("inline-block h-2 w-2 shrink-0 rounded-full", color)} aria-hidden="true" />;
}

// ⓘ circular disclosure button matching Apple Maps layer/place detail disclosures.
export function InfoToggle({ open, onToggle, label }: { open: boolean; onToggle(): void; label: string }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
      className={cx(
        "layer-info-btn inline-flex h-7 w-7 items-center justify-center rounded-full text-fg-3 transition-colors hover:bg-panel-2 hover:text-fg",
        open && "bg-accent-soft text-accent",
      )}
    >
      <Info size={14.5} />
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
      {showCount && <span className="num ml-1.5 text-[12.5px] font-normal text-fg-3">{count}</span>}
    </>
  );
  return (
    <div className={cx("mb-2 flex items-center justify-between gap-2 px-1", className)}>
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="group -ml-1.5 inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-left text-[14px] font-semibold tracking-[-0.015em] text-fg transition-colors hover:bg-panel-2"
        >
          <ChevronRight
            size={15}
            className={cx("shrink-0 text-fg-3 transition-transform duration-150 ease-out group-hover:text-fg", open && "rotate-90")}
          />
          {label}
        </button>
      ) : (
        <h3 className="m-0 text-[14px] font-semibold tracking-[-0.015em] text-fg">
          {label}
        </h3>
      )}
      {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
    </div>
  );
}

// Apple Maps circular translucent close button.
export function CloseButton({ onClick, label }: { onClick(): void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-panel-2 text-fg-2 transition-colors hover:bg-panel-3 hover:text-fg"
    >
      <X size={14} strokeWidth={2.25} />
    </button>
  );
}

export function Message({ id, text, error, className }: { id?: string; text: string; error?: boolean; className?: string }) {
  return (
    <p id={id} role="status" hidden={!text} data-error={String(Boolean(error))} className={cx("m-0 text-[12.5px] leading-snug", error ? "text-danger" : "text-fg-2", className)}>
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
