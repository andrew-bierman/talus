import { Check, ChevronRight, Copy, Info, X } from "lucide-react";
import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { handleRadioGroupKeyDown } from "@/lib/a11y";
import { cn } from "@/lib/utils";
import { LiquidSlider } from "@/components/liquid/LiquidSlider";
import { LiquidSwitch } from "@/components/liquid/LiquidSwitch";

export const cx = cn;

type DataAttributes = { [key: `data-${string}`]: string | undefined };

export { LiquidSlider as Slider, LiquidSwitch as Switch };

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

const MOBILE_GRID_COLS: Record<number, string> = {
  2: "max-sm:grid-cols-2",
  3: "max-sm:grid-cols-3",
  4: "max-sm:grid-cols-4",
  5: "max-sm:grid-cols-5",
};

export function Segmented<T extends string>({ value, options, onChange, label, id, compact, mobileGrid, disabled }: {
  value: T;
  options: SegmentOption<T>[];
  onChange(next: T): void;
  label: string;
  id?: string;
  compact?: boolean;
  mobileGrid?: boolean;
  disabled?: boolean;
}) {
  const useMobileGrid = mobileGrid ?? !compact;
  const mobileCols = useMobileGrid ? MOBILE_GRID_COLS[options.length] : undefined;
  const tabStop = options.some(option => option.value === value) ? value : options[0]?.value;
  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onKeyDown={handleRadioGroupKeyDown}
      className={cx(
        "items-center rounded-full bg-panel-2 p-[2.5px]",
        mobileCols ? cx("max-sm:grid max-sm:w-full sm:inline-flex sm:w-fit", mobileCols) : "inline-flex w-fit",
        disabled && "opacity-60",
      )}
    >
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={option.value === tabStop ? 0 : -1}
            disabled={disabled}
            data-value={option.value}
            title={option.label}
            onClick={() => onChange(option.value)}
            className={cx(
              "inline-flex min-w-0 items-center justify-center gap-1.5 rounded-full font-medium transition-colors duration-150 ease-out",
              compact ? "h-[25px] px-2.5 text-[11.5px]" : "h-[28px] px-3 text-[12.5px]",
              active
                ? "bg-seg-active font-semibold text-fg shadow-xs"
                : "text-fg-2 hover:text-fg",
              disabled && "pointer-events-none",
            )}
          >
            {option.icon}
            <span className={option.icon && compact ? "sr-only" : "truncate"}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// Browsers withhold navigator.clipboard on plain HTTP, which is how devices on
// the rig's Wi-Fi open Talus, so fall back to copying a selection.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copySelection(text);
  }
}

function copySelection(text: string): boolean {
  const focused = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.opacity = "0";
  // An open dialog traps focus, so a selection made outside it would be lost.
  const dialogs = document.querySelectorAll('[role="dialog"]');
  (dialogs[dialogs.length - 1] ?? document.body).appendChild(area);
  try {
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

// One-line Apple inset code pill (or compact action chip when shortLabel is set) without nested border clutter.
export function CopyChip({ text, className, label, shortLabel }: {
  text: string;
  className?: string;
  label?: string;
  shortLabel?: string;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 1400);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <>
      <button
        type="button"
        title={text}
        aria-label={label ?? `Copy ${text}`}
        onClick={async () => setState((await copyText(text)) ? "copied" : "failed")}
        className={cx(
          "copy-chip group flex min-w-0 items-center gap-1.5 overflow-hidden bg-panel-2 text-left transition-colors duration-180 hover:bg-panel-3",
          shortLabel ? "inline-flex rounded-full px-2.5 py-1" : "w-full rounded-[10px] px-3 py-1.5",
          className,
        )}
      >
        {shortLabel ? (
          <span className="text-[11.5px] font-medium text-fg-2">
            {state === "copied" ? "Copied" : state === "failed" ? "Select" : shortLabel}
          </span>
        ) : (
          <code className="num min-w-0 flex-1 truncate text-[11.5px] text-fg-2">{text}</code>
        )}
        <span className="shrink-0 text-[11px] font-semibold text-accent">
          {state === "copied" ? <Check size={12.5} className="text-ok-fg" /> : state === "failed" ? "!" : <Copy size={12.5} />}
        </span>
      </button>
      <span role="status" className="sr-only">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed. Select the text to copy it." : ""}
      </span>
    </>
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
    ok: "bg-ok/15 text-ok-fg",
    warn: "bg-warn/16 text-warn-fg",
    danger: "bg-danger-badge text-white",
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
          data-section-heading=""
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
        <h3 data-section-heading="" tabIndex={-1} className="m-0 text-[14px] font-semibold tracking-[-0.015em] text-fg">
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

// Set quiet for text that updates continuously; screen readers would otherwise
// read out every change. Errors are always announced.
export function Message({ id, text, error, quiet, className }: {
  id?: string;
  text: string;
  error?: boolean;
  quiet?: boolean;
  className?: string;
}) {
  return (
    <p id={id} role={error ? "alert" : "status"} aria-live={quiet && !error ? "off" : undefined} hidden={!text} data-error={String(Boolean(error))} className={cx("m-0 text-[12.5px] leading-snug", error ? "text-danger-fg" : "text-fg-2", className)}>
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
