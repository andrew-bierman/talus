import { useEffect, useRef, useState } from "react";
import { cx } from "./ui";

export type View = "map" | "trips" | "library" | "reference";
export type Health = "ok" | "warn" | "error";

const ITEMS: { view: View; label: string; fullLabel: string; shortcut: string }[] = [
  { view: "map", label: "Map", fullLabel: "Map", shortcut: "1" },
  { view: "trips", label: "Trips", fullLabel: "Trips & packs", shortcut: "2" },
  { view: "library", label: "Library", fullLabel: "Library & catalog", shortcut: "3" },
  { view: "reference", label: "Rig", fullLabel: "Field & rig", shortcut: "4" },
];

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "/", label: "Search places" },
  { keys: "L", label: "Toggle map layers" },
  { keys: "D", label: "Light / Dark appearance" },
  { keys: "1–4", label: "Switch workspace view" },
  { keys: "Esc", label: "Dismiss active sheet" },
];

const HEALTH_LABEL: Record<Health, string> = {
  ok: "All installed engines ready",
  warn: "A configured engine is unreachable",
  error: "Basemap or library unavailable",
};

// Floating top-center Apple Maps / iPadOS 18 frosted-glass capsule navigation.
export function Rail({ view, onView, health, expiredAdvisories }: {
  view: View;
  onView(view: View): void;
  health: Health;
  expiredAdvisories: number;
}) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shortcutsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShortcutsOpen(false);
    };
    const onPointer = (event: MouseEvent) => {
      if (shortcutsWrapRef.current && !shortcutsWrapRef.current.contains(event.target as Node)) {
        setShortcutsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [shortcutsOpen]);

  const overSolidSheet = view === "library" || view === "reference";

  return (
    <nav
      aria-label="Workspace"
      className="pointer-events-none absolute inset-x-0 top-3.5 z-40 flex justify-center px-3 max-sm:bottom-11 max-sm:top-auto"
    >
      <div
        className={cx(
          "pointer-events-auto flex h-10 items-center gap-1 rounded-full px-1.5",
          overSolidSheet
            ? "bg-panel-solid shadow-[0_1px_3px_rgba(0,0,0,0.08),0_8px_24px_rgba(0,0,0,0.08),0_0_0_0.5px_rgba(0,0,0,0.08)]"
            : "glass-capsule",
        )}
      >
        <a
          href="/"
          onClick={event => {
            event.preventDefault();
            onView("map");
          }}
          className="ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-transform duration-150 hover:scale-105"
          aria-label="Talus home"
          title="Talus offline field explorer"
        >
          <img src="/talus.svg" alt="" width={21} height={21} className="rounded-full" />
        </a>

        <div className="flex items-center rounded-full bg-panel-2 p-[2.5px]">
          {ITEMS.map(item => {
            const active = view === item.view;
            return (
              <button
                key={item.view}
                type="button"
                data-view={item.view}
                aria-pressed={active}
                aria-label={item.fullLabel}
                title={`${item.fullLabel} (${item.shortcut})`}
                onClick={() => onView(active && item.view !== "map" ? "map" : item.view)}
                className={cx(
                  "relative inline-flex h-[29px] items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium tracking-[-0.01em] transition-colors duration-150 ease-out max-sm:px-2.5 max-sm:text-[12px]",
                  active
                    ? "bg-seg-active font-semibold text-fg shadow-xs"
                    : "text-fg-2 hover:text-fg",
                )}
              >
                <span>{item.label}</span>
                {item.view === "reference" && expiredAdvisories > 0 && (
                  <span
                    id="rail-alert-count"
                    className="num inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white"
                  >
                    {expiredAdvisories}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <span className="mx-0.5 h-4 w-[0.5px] bg-line max-sm:hidden" aria-hidden="true" />

        <div ref={shortcutsWrapRef} className="relative max-sm:hidden">
          <button
            id="rail-shortcuts-btn"
            type="button"
            aria-label="Keyboard shortcuts"
            aria-expanded={shortcutsOpen}
            aria-controls="rail-shortcuts-popover"
            title="Keyboard shortcuts"
            onClick={() => setShortcutsOpen(open => !open)}
            className={cx(
              "num flex h-7 w-7 items-center justify-center rounded-full text-[12px] font-semibold transition-colors",
              shortcutsOpen ? "bg-accent-soft text-accent" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
            )}
          >
            ?
          </button>
          {shortcutsOpen && (
            <div
              id="rail-shortcuts-popover"
              role="dialog"
              aria-label="Keyboard shortcuts"
              className="float-panel absolute right-0 top-[42px] z-50 w-[236px] p-3.5"
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[13px] font-semibold tracking-[-0.01em] text-fg">Shortcuts</span>
                <span className="text-[11px] text-fg-3">Keyboard</span>
              </div>
              <dl className="m-0 flex flex-col divide-y divide-line">
                {SHORTCUTS.map(row => (
                  <div key={row.keys} className="flex items-center justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0">
                    <dd className="m-0 text-[12.5px] text-fg-2">{row.label}</dd>
                    <dt className="shrink-0">
                      <kbd className="num inline-flex min-w-[24px] items-center justify-center rounded-[6px] bg-panel-2 px-1.5 py-[2px] text-[10.5px] font-semibold text-fg">
                        {row.keys}
                      </kbd>
                    </dt>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>

        <button
          id="health-dot"
          type="button"
          data-health={health}
          aria-label={`Rig health: ${HEALTH_LABEL[health]}`}
          title={HEALTH_LABEL[health]}
          onClick={() => onView("reference")}
          className="mr-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-panel-2"
        >
          <span
            className={cx("h-2 w-2 rounded-full ring-4", {
              ok: "bg-ok ring-ok/16",
              warn: "bg-warn ring-warn/20",
              error: "bg-danger ring-danger/20",
            }[health])}
          />
        </button>
      </div>
    </nav>
  );
}
