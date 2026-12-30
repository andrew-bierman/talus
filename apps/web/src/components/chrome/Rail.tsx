import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { LiquidSurface, LiquidTabBar } from "@/components/liquid";

export type View = "map" | "trips" | "library" | "reference";
export type Health = "ok" | "warn" | "error";

const ITEMS: { view: View; label: string; fullLabel: string; shortcut: string }[] = [
  { view: "map", label: "Map", fullLabel: "Map", shortcut: "1" },
  { view: "trips", label: "Trips", fullLabel: "Trips & packs", shortcut: "2" },
  { view: "library", label: "Library", fullLabel: "Library & catalog", shortcut: "3" },
  { view: "reference", label: "Rig", fullLabel: "Field & rig", shortcut: "4" },
];

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "⌘K", label: "Quick jump" },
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

// Floating top-center iOS 26 Liquid Glass capsule navigation with Motion spring pill morphing
// and Radix/shadcn Popover keyboard-shortcuts sheet.
export function Rail({ view, onView, health, expiredAdvisories, onOpenPalette }: {
  view: View;
  onView(view: View): void;
  health: Health;
  expiredAdvisories: number;
  onOpenPalette?(): void;
}) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const overSolidSheet = view === "library" || view === "reference";

  return (
    <nav
      aria-label="Workspace"
      className="pointer-events-none absolute inset-x-0 top-3.5 z-40 flex justify-center px-3 max-lg:bottom-3 max-lg:top-auto"
    >
      <LiquidSurface
        variant={overSolidSheet ? "solid" : "capsule"}
        className="pointer-events-auto flex h-10 items-center gap-1 px-1.5"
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

        <LiquidTabBar<View>
          layoutId="workspace-nav-pill"
          ariaLabel="Workspace views"
          value={view}
          onChange={next => onView(next === view && next !== "map" ? "map" : next)}
          items={ITEMS.map(item => ({
            value: item.view,
            label: item.label,
            ariaLabel: item.view === "reference" && expiredAdvisories > 0
              ? `${item.fullLabel}, ${expiredAdvisories} expired ${expiredAdvisories === 1 ? "advisory" : "advisories"}`
              : item.fullLabel,
            title: `${item.fullLabel} (${item.shortcut})`,
            dataView: item.view,
            badge: item.view === "reference" && expiredAdvisories > 0 ? (
              <span
                id="rail-alert-count"
                className="num inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-badge px-1 text-[11px] font-bold text-white"
              >
                {expiredAdvisories}
              </span>
            ) : undefined,
          }))}
        />

        <span className="mx-0.5 h-4 w-[0.5px] bg-line max-sm:hidden" aria-hidden="true" />

        <button
          id="rail-palette-btn"
          type="button"
          aria-label="Open quick jump"
          title="Quick jump (⌘K / Ctrl K)"
          onClick={onOpenPalette}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-panel-2 hover:text-fg"
        >
          <Search size={13.5} strokeWidth={2.2} aria-hidden="true" />
        </button>

        <div className="max-sm:hidden">
          <Popover open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
            <PopoverTrigger asChild>
              <button
                id="rail-shortcuts-btn"
                type="button"
                aria-label="Keyboard shortcuts"
                title="Keyboard shortcuts"
                className={cn(
                  "num flex h-7 w-7 items-center justify-center rounded-full text-[12px] font-semibold transition-colors",
                  shortcutsOpen ? "bg-accent-soft text-accent" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
                )}
              >
                ?
              </button>
            </PopoverTrigger>
            <PopoverContent
              id="rail-shortcuts-popover"
              align="end"
              sideOffset={10}
              aria-label="Keyboard shortcuts"
              className="w-[236px] p-3.5"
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
                      <kbd className="num inline-flex min-w-[24px] items-center justify-center rounded-[6px] bg-panel-2 px-1.5 py-[2px] text-[11px] font-semibold text-fg">
                        {row.keys}
                      </kbd>
                    </dt>
                  </div>
                ))}
              </dl>
            </PopoverContent>
          </Popover>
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
            className={cn("h-2 w-2 rounded-full ring-4", {
              ok: "bg-ok ring-ok/16",
              warn: "bg-warn ring-warn/20",
              error: "bg-danger ring-danger/20",
            }[health])}
          />
        </button>
      </LiquidSurface>
    </nav>
  );
}
