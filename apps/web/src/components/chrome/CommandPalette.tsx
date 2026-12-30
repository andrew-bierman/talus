import {
  ArrowLeftRight,
  FileText,
  Layers,
  Library,
  Map as MapIcon,
  MapPin,
  Moon,
  Mountain,
  Navigation,
  Package,
  Route as RouteIcon,
  Ruler,
  Scissors,
  Search,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  groupCommandEntries,
  rankCommandEntries,
  type CommandGroupResult,
} from "./commandPaletteRanking";
import type { PaletteEntry, PaletteIcon } from "./commandPaletteEntries";

const ICONS: Record<PaletteIcon, LucideIcon> = {
  "view-map": MapIcon,
  "view-trips": Package,
  "view-library": Library,
  "view-rig": Wrench,
  "action-search": Search,
  "action-route": RouteIcon,
  "action-layers": Layers,
  "action-measure": Ruler,
  "action-bbox": Scissors,
  "action-theme": Moon,
  "action-units": ArrowLeftRight,
  "action-terrain": Mountain,
  waypoint: MapPin,
  pack: Package,
  track: Navigation,
  region: MapIcon,
  advisory: TriangleAlert,
  manual: FileText,
};

function itemId(index: number): string {
  return `command-item-${index}`;
}

export function CommandPaletteResults({
  groups,
  activeIndex,
  query,
  onHover,
  onSelect,
}: {
  groups: CommandGroupResult<PaletteEntry>[];
  activeIndex: number;
  query: string;
  onHover(index: number): void;
  onSelect(entry: PaletteEntry): void;
}) {
  if (groups.length === 0) {
    return (
      <div id="command-palette-empty" className="px-5 py-10 text-center">
        <div className="mx-auto mb-2.5 flex h-9 w-9 items-center justify-center rounded-full bg-panel-2 text-fg-3">
          <Search size={15} aria-hidden="true" />
        </div>
        <p className="m-0 text-[13px] font-medium text-fg">No matching views, actions, or saved items</p>
        <p className="m-0 mt-1 text-[12px] text-fg-3">
          {query.trim() ? <>Nothing matches “{query.trim()}”. Try a shorter search.</> : "Start typing to search across the rig."}
        </p>
      </div>
    );
  }

  let offset = 0;
  return (
    <div
      id="command-palette-list"
      role="listbox"
      aria-label="Quick jump results"
      className="max-h-[min(430px,54vh)] overflow-y-auto overscroll-contain p-1.5"
    >
      {groups.map(group => {
        const start = offset;
        offset += group.items.length;
        return (
          <div key={group.group} role="group" aria-label={group.group} className="mb-1 last:mb-0">
            <div
              aria-hidden="true"
              className="flex items-center justify-between px-2.5 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-fg-3"
            >
              <span>{group.group}</span>
              <span className="num text-[10px] font-medium normal-case tracking-normal text-fg-3/80">{group.items.length}</span>
            </div>
            {group.items.map((entry, itemOffset) => {
              const index = start + itemOffset;
              const active = index === activeIndex;
              const Icon = ICONS[entry.icon];
              return (
                <button
                  key={entry.id}
                  id={itemId(index)}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  data-command-id={entry.id}
                  data-command-kind={entry.kind}
                  onPointerMove={() => {
                    if (!active) onHover(index);
                  }}
                  onClick={() => onSelect(entry)}
                  className={cn(
                    "group flex w-full items-center gap-2.5 rounded-[12px] px-2.5 py-[7px] text-left outline-none transition-colors",
                    active ? "bg-accent-soft" : "hover:bg-panel-2",
                  )}
                >
                  <span
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] transition-colors",
                      active ? "bg-accent text-accent-fg" : "bg-panel-2 text-fg-2 group-hover:text-fg",
                    )}
                    aria-hidden="true"
                  >
                    <Icon size={14} strokeWidth={2} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-[13px] font-medium tracking-[-0.01em]", active ? "text-accent" : "text-fg")}>
                      {entry.title}
                    </span>
                    {entry.subtitle && (
                      <span className="block truncate text-[11.5px] text-fg-3">{entry.subtitle}</span>
                    )}
                  </span>
                  {entry.shortcut && (
                    <kbd className="num shrink-0 rounded-[6px] bg-panel-2 px-1.5 py-[2px] text-[10.5px] font-semibold text-fg-2 group-hover:bg-panel-3">
                      {entry.shortcut}
                    </kbd>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// Cmd/Ctrl+K quick jump across workspace views, map actions, and saved rig data.
export function CommandPalette({
  open,
  onOpenChange,
  entries,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  entries: PaletteEntry[];
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
  }, [open]);

  const groups = useMemo(
    () => (open ? groupCommandEntries(rankCommandEntries(entries, query)) : []),
    [entries, open, query],
  );
  const flat = useMemo(() => groups.flatMap(group => group.items), [groups]);
  const safeActive = flat.length === 0 ? -1 : Math.min(activeIndex, flat.length - 1);
  const activeEntry = safeActive >= 0 ? flat[safeActive] : undefined;
  const activeId = activeEntry ? itemId(safeActive) : undefined;

  useEffect(() => {
    if (!open || !activeId || typeof document === "undefined") return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, open]);

  const select = (entry: PaletteEntry) => {
    onOpenChange(false);
    entry.run();
  };

  const move = (delta: number) => {
    if (flat.length === 0) return;
    setActiveIndex(current => {
      const base = Math.min(current, flat.length - 1);
      return (base + delta + flat.length) % flat.length;
    });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "Enter" && event.target === inputRef.current) {
      event.preventDefault();
      if (activeEntry) select(activeEntry);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) setQuery("");
        onOpenChange(next);
      }}
    >
      <DialogContent
        id="command-palette"
        aria-label="Quick jump"
        showCloseButton={false}
        onOpenAutoFocus={event => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onKeyDown={handleKeyDown}
        className="top-[11vh] max-h-[min(620px,calc(100vh-15vh))] w-[min(620px,calc(100vw-24px))] max-w-[620px] translate-y-0 gap-0 overflow-hidden rounded-[20px] p-0"
      >
        <DialogTitle className="sr-only">Quick jump</DialogTitle>
        <DialogDescription className="sr-only">
          Search workspace views, map actions, waypoints, offline packs, saved tracks, catalog regions, advisories, and manuals.
        </DialogDescription>

        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <Search size={16} className="shrink-0 text-fg-3" aria-hidden="true" />
          <input
            ref={inputRef}
            id="command-palette-input"
            type="text"
            role="combobox"
            aria-label="Search commands and saved items"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={groups.length > 0 ? "command-palette-list" : "command-palette-empty"}
            aria-activedescendant={activeId}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to view, action, waypoint, pack…"
            className="h-8 min-w-0 flex-1 border-0 bg-transparent p-0 text-[14px] tracking-[-0.01em] text-fg outline-none placeholder:text-fg-3"
          />
          <kbd className="num shrink-0 rounded-[6px] bg-panel-2 px-1.5 py-[2px] text-[10.5px] font-semibold text-fg-3">
            esc
          </kbd>
        </div>

        <CommandPaletteResults
          groups={groups}
          activeIndex={safeActive}
          query={query}
          onHover={setActiveIndex}
          onSelect={select}
        />

        <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2 text-[11px] text-fg-3">
          <span role="status" aria-live="polite">
            {flat.length === 0 ? "No matches" : `${flat.length} ${flat.length === 1 ? "result" : "results"}`}
          </span>
          <span className="flex items-center gap-2.5 max-sm:hidden">
            <span className="flex items-center gap-1">
              <kbd className="num rounded-[5px] bg-panel-2 px-1.5 py-[1px] font-semibold text-fg-2">↑</kbd>
              <kbd className="num rounded-[5px] bg-panel-2 px-1.5 py-[1px] font-semibold text-fg-2">↓</kbd>
              navigate
            </span>
            <span className="flex items-center gap-1">
              <kbd className="num rounded-[5px] bg-panel-2 px-1.5 py-[1px] font-semibold text-fg-2">↵</kbd>
              open
            </span>
            <span className="flex items-center gap-1">
              <kbd className="num rounded-[5px] bg-panel-2 px-1.5 py-[1px] font-semibold text-fg-2">esc</kbd>
              close
            </span>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
