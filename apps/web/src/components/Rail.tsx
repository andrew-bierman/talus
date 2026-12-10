import { BookOpenText, LibraryBig, Map as MapIcon, Route } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./ui";

export type View = "map" | "trips" | "library" | "reference";
export type Health = "ok" | "warn" | "error";

const ITEMS: { view: View; label: string; shortcut: string; icon: ReactNode }[] = [
  { view: "map", label: "Map", shortcut: "1", icon: <MapIcon size={18} strokeWidth={1.75} /> },
  { view: "trips", label: "Trips & packs", shortcut: "2", icon: <Route size={18} strokeWidth={1.75} /> },
  { view: "library", label: "Library & catalog", shortcut: "3", icon: <LibraryBig size={18} strokeWidth={1.75} /> },
  { view: "reference", label: "Field reference & rig", shortcut: "4", icon: <BookOpenText size={18} strokeWidth={1.75} /> },
];

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "/", label: "Search places" },
  { keys: "L", label: "Toggle map layers" },
  { keys: "D", label: "Daylight / Night Cabin" },
  { keys: "1–4", label: "Switch workspace view" },
  { keys: "Esc", label: "Close active panel or tool" },
];

const HEALTH_LABEL: Record<Health, string> = {
  ok: "All installed engines ready",
  warn: "A configured engine is unreachable",
  error: "Basemap or library unavailable",
};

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

  return (
    <nav aria-label="Workspace" className="relative z-30 flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line bg-panel-solid py-2.5">
      <a href="/" className="mb-2 flex h-9 w-9 items-center justify-center rounded-[7px] transition-colors hover:bg-panel-2" aria-label="Talus home">
        <img src="/talus.svg" alt="" width={26} height={26} />
      </a>
      {ITEMS.map(item => {
        const active = view === item.view;
        return (
          <button
            key={item.view}
            type="button"
            data-view={item.view}
            aria-pressed={active}
            aria-label={item.label}
            onClick={() => onView(active && item.view !== "map" ? "map" : item.view)}
            className={cx(
              "group relative flex h-9 w-9 items-center justify-center rounded-[7px] transition-colors",
              active ? "bg-accent-soft text-accent" : "text-fg-3 hover:bg-panel-2 hover:text-fg",
            )}
          >
            {item.icon}
            {item.view === "reference" && expiredAdvisories > 0 && (
              <span id="rail-alert-count" className="num absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9.5px] font-bold text-white">
                {expiredAdvisories}
              </span>
            )}
            <span className="pointer-events-none absolute left-[46px] z-50 hidden items-center gap-2 whitespace-nowrap rounded-[6px] border border-line bg-panel-solid px-2 py-1 text-[11.5px] font-medium text-fg shadow-float group-hover:inline-flex group-focus-visible:inline-flex">
              <span>{item.label}</span>
              <kbd className="num rounded border border-line bg-panel-2 px-1 py-[1px] text-[10px] text-fg-3">{item.shortcut}</kbd>
            </span>
          </button>
        );
      })}

      <div className="mt-auto flex flex-col items-center gap-1">
        <div ref={shortcutsWrapRef} className="relative">
          <button
            id="rail-shortcuts-btn"
            type="button"
            aria-label="Keyboard shortcuts"
            aria-expanded={shortcutsOpen}
            aria-controls="rail-shortcuts-popover"
            title="Keyboard shortcuts"
            onClick={() => setShortcutsOpen(open => !open)}
            className={cx(
              "num flex h-8 w-8 items-center justify-center rounded-[7px] text-[13px] font-semibold transition-colors",
              shortcutsOpen ? "bg-panel-2 text-fg" : "text-fg-3 hover:bg-panel-2 hover:text-fg",
            )}
          >
            ?
          </button>
          {shortcutsOpen && (
            <div
              id="rail-shortcuts-popover"
              role="dialog"
              aria-label="Keyboard shortcuts"
              className="float-panel absolute bottom-0 left-[46px] z-50 w-[232px] rounded-lg border border-line bg-panel-solid p-3 shadow-float"
            >
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-fg">Keyboard shortcuts</span>
                <span className="text-[11px] text-fg-3">Map &amp; workspace</span>
              </div>
              <dl className="m-0 flex flex-col divide-y divide-line">
                {SHORTCUTS.map(row => (
                  <div key={row.keys} className="flex items-center justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0">
                    <dd className="m-0 text-[12px] text-fg-2">{row.label}</dd>
                    <dt className="shrink-0">
                      <kbd className="num inline-flex min-w-[24px] items-center justify-center rounded-[4px] border border-line bg-panel-2 px-1.5 py-[1px] text-[10.5px] font-medium text-fg">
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
          className="flex h-9 w-9 items-center justify-center rounded-[7px] hover:bg-panel-2"
        >
          <span className={cx("h-2 w-2 rounded-full ring-4", {
            ok: "bg-ok ring-ok/15",
            warn: "bg-warn ring-warn/20",
            error: "bg-danger ring-danger/20",
          }[health])} />
        </button>
      </div>
    </nav>
  );
}
