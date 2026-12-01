import { BookOpenText, LibraryBig, Map as MapIcon, Route } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "./ui";

export type View = "map" | "trips" | "library" | "reference";
export type Health = "ok" | "warn" | "error";

const ITEMS: { view: View; label: string; icon: ReactNode }[] = [
  { view: "map", label: "Map", icon: <MapIcon size={19} strokeWidth={1.8} /> },
  { view: "trips", label: "Trips & packs", icon: <Route size={19} strokeWidth={1.8} /> },
  { view: "library", label: "Library & catalog", icon: <LibraryBig size={19} strokeWidth={1.8} /> },
  { view: "reference", label: "Field reference & rig", icon: <BookOpenText size={19} strokeWidth={1.8} /> },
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
  return (
    <nav aria-label="Workspace" className="z-30 flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line bg-panel-solid py-2.5">
      <a href="/" className="mb-2 flex h-9 w-9 items-center justify-center" aria-label="Talus home">
        <img src="/talus.svg" alt="" width={28} height={28} />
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
              "group relative flex h-10 w-10 items-center justify-center rounded-[10px] transition-colors",
              active ? "bg-accent-soft text-accent" : "text-fg-3 hover:bg-panel-2 hover:text-fg",
            )}
          >
            {item.icon}
            {item.view === "reference" && expiredAdvisories > 0 && (
              <span id="rail-alert-count" className="num absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9.5px] font-bold text-white">
                {expiredAdvisories}
              </span>
            )}
            <span className="pointer-events-none absolute left-[46px] z-50 hidden whitespace-nowrap rounded-md border border-line bg-panel-solid px-2 py-1 text-[11.5px] font-semibold text-fg shadow-float group-hover:block group-focus-visible:block">
              {item.label}
            </span>
          </button>
        );
      })}
      <button
        id="health-dot"
        type="button"
        data-health={health}
        aria-label={`Rig health: ${HEALTH_LABEL[health]}`}
        title={HEALTH_LABEL[health]}
        onClick={() => onView("reference")}
        className="mt-auto flex h-10 w-10 items-center justify-center rounded-[10px] hover:bg-panel-2"
      >
        <span className={cx("h-2.5 w-2.5 rounded-full ring-4", {
          ok: "bg-ok ring-ok/15",
          warn: "bg-warn ring-warn/20",
          error: "bg-danger ring-danger/20",
        }[health])} />
      </button>
    </nav>
  );
}
