import { ChevronRight, Crosshair, Layers, MapPin, Moon, Navigation, Ruler, Sun, X } from "lucide-react";
import { memo, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Bounds, LibraryEntry } from "@/lib/api";
import type { Theme } from "@/lib/cartography";
import { intersectsBounds, type QuickRegion } from "@/lib/geo";
import type { LayerControl } from "./engine";
import { RegionQuickJump } from "./Cockpit";
import { LayersSheetBody, Legend, LEGEND_AGENCIES, type EffectiveLayerSet } from "./LayersSheetRows";
import { LiquidSheet, LiquidSurface } from "@/components/liquid";
import { CloseButton, cx, Segmented } from "@/components/ui/primitives";
import { useReturnFocus } from "@/lib/a11y";

export { Legend, LEGEND_AGENCIES };

export type LayerScope = "view" | "all";

const EMPTY_DEMS: LibraryEntry[] = [];

// Top-right region pill + vertical Liquid Glass map control stack.
export function LayersPopover({
  basemaps,
  rasters,
  dems = EMPTY_DEMS,
  overlays,
  activeBasemap,
  viewBounds,
  controls,
  open,
  onOpenChange,
  onDismissInspector,
  onSelectBasemap,
  onControl,
  emptyMessage,
  regions,
  activeRegionID,
  onSelectRegion,
  theme,
  onTheme,
  terrain3d = false,
  onTerrain3d,
  measure,
  locate,
  follow,
}: {
  basemaps: LibraryEntry[];
  rasters: LibraryEntry[];
  dems?: LibraryEntry[];
  overlays: LibraryEntry[];
  activeBasemap: string | null;
  viewBounds: Bounds | null;
  controls: Record<string, LayerControl>;
  open: boolean;
  onOpenChange(open: boolean): void;
  onDismissInspector?(): void;
  onSelectBasemap(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, control: LayerControl): void;
  emptyMessage: string;
  regions: QuickRegion[];
  activeRegionID: string | null;
  onSelectRegion(region: QuickRegion): void;
  theme: Theme;
  onTheme(theme: Theme): void;
  terrain3d?: boolean;
  onTerrain3d?(next: boolean): void;
  measure?: { active: boolean; onToggle(): void };
  locate: { pending: boolean; active: boolean; onLocate(): void; onClear(): void };
  follow: { active: boolean; onToggle(): void };
}) {
  const [scope, setScope] = useState<LayerScope>("view");
  const [regionsWanted, setRegionsWanted] = useState(false);
  const regionsOpen = regionsWanted && !open;
  const totalCount = basemaps.length + rasters.length + dems.length + overlays.length;
  const activeRegion = useMemo(
    () => regions.find(region => region.id === activeRegionID) ?? regions[0] ?? null,
    [regions, activeRegionID],
  );

  const allLayers = useMemo<EffectiveLayerSet>(
    () => ({ basemaps, rasters, dems, overlays, count: totalCount }),
    [basemaps, rasters, dems, overlays, totalCount],
  );

  const inViewMatch = useMemo<EffectiveLayerSet>(() => {
    if (!viewBounds) return allLayers;
    const inBox = (entry: LibraryEntry) => intersectsBounds(entry.bounds, viewBounds);
    const b = basemaps.filter(inBox);
    const r = rasters.filter(inBox);
    const d = dems.filter(inBox);
    const o = overlays.filter(inBox);
    return { basemaps: b, rasters: r, dems: d, overlays: o, count: b.length + r.length + d.length + o.length };
  }, [allLayers, basemaps, rasters, dems, overlays, viewBounds]);

  const effective = scope === "view" && inViewMatch.count > 0 ? inViewMatch : allLayers;

  const hasAccessLayers = useMemo(
    () => effective.overlays.some(entry => entry.role === "land-management" || entry.role === "mvum"),
    [effective.overlays],
  );
  const showRegionPrefix = scope === "all" || effective.basemaps.length > 1;
  const showFallbackHint = scope === "view" && inViewMatch.count === 0 && totalCount > 0;

  function toggleLayers() {
    if (!open) setRegionsWanted(false);
    onOpenChange(!open);
  }

  function toggleRegions() {
    const next = !regionsOpen;
    if (next) {
      onOpenChange(false);
      onDismissInspector?.();
    }
    setRegionsWanted(next);
  }

  return (
    <div className="relative flex flex-col items-end gap-2 sm:flex-row sm:items-start">
      <RegionPillButton activeRegion={activeRegion} regionsOpen={regionsOpen} onToggle={toggleRegions} />

      <MapControlStacks
        open={open}
        onToggleLayers={toggleLayers}
        terrain3d={terrain3d}
        demAvailable={effective.dems.length > 0}
        onTerrain3d={onTerrain3d}
        measure={measure}
        locate={locate}
        follow={follow}
        theme={theme}
        onTheme={onTheme}
      />

      <div id="theme-toggle" role="radiogroup" aria-label="Display theme" className="sr-only">
        <button type="button" role="radio" tabIndex={-1} aria-checked={theme === "day"} data-value="day" onClick={() => onTheme("day")}>Daylight</button>
        <button type="button" role="radio" tabIndex={-1} aria-checked={theme === "night"} data-value="night" onClick={() => onTheme("night")}>Night cabin</button>
      </div>

      <RegionJumpPopover
        open={regionsOpen}
        regions={regions}
        activeRegionID={activeRegionID}
        onClose={() => setRegionsWanted(false)}
        onSelect={region => {
          onSelectRegion(region);
          setRegionsWanted(false);
        }}
      />

      <LiquidSheet
        id="layers-panel"
        open={open}
        onOpenChange={onOpenChange}
        title="Map Layers"
        description="Toggle offline basemaps, terrain hillshade, orthoimagery, BLM public lands, and USFS MVUM roads"
        keepMountedOnDesktop
        snapPoints={[0.62, 0.9]}
        defaultSnap={0.62}
        desktopClassName="absolute right-[48px] top-[48px] z-30 flex max-h-[calc(100vh-120px)] w-[min(352px,calc(100vw-76px))] flex-col overflow-hidden"
        mobileClassName="pb-6"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <span className="text-[15px] font-semibold tracking-[-0.015em] text-fg">Map Layers</span>
          <div className="flex items-center gap-1.5">
            {totalCount > 1 && (
              <Segmented<LayerScope>
                id="layers-scope-filter"
                label="Filter layers by viewport"
                compact
                value={scope}
                onChange={setScope}
                options={[
                  { value: "view", label: `In view (${inViewMatch.count})` },
                  { value: "all", label: `All (${totalCount})` },
                ]}
              />
            )}
            <CloseButton onClick={() => onOpenChange(false)} label="Close layers" />
          </div>
        </div>

        <LayersSheetBody
          effective={effective}
          showFallbackHint={showFallbackHint}
          totalCount={totalCount}
          emptyMessage={emptyMessage}
          activeBasemap={activeBasemap}
          controls={controls}
          showRegionPrefix={showRegionPrefix}
          hasAccessLayers={hasAccessLayers}
          terrain3d={terrain3d}
          onSelectBasemap={onSelectBasemap}
          onControl={onControl}
          onTerrain3d={onTerrain3d}
        />
      </LiquidSheet>
    </div>
  );
}

const RegionPillButton = memo(function RegionPillButton({ activeRegion, regionsOpen, onToggle }: {
  activeRegion: QuickRegion | null;
  regionsOpen: boolean;
  onToggle(): void;
}) {
  const ariaLabel = activeRegion ? `Active region: ${activeRegion.label}. Jump to installed region` : "Jump to installed region";
  const title = activeRegion ? `Region: ${activeRegion.label}` : "Installed regions";
  return (
    <button
      id="region-popover-toggle"
      type="button"
      aria-expanded={regionsOpen}
      aria-controls="region-popover"
      aria-label={ariaLabel}
      title={title}
      onClick={onToggle}
      className={cx(
        "glass-capsule liquid-surface flex h-10 items-center justify-center gap-1.5 px-3 text-[13px] font-semibold tracking-[-0.01em] transition-colors max-sm:w-10 max-sm:rounded-[15px] max-sm:px-0",
        regionsOpen ? "bg-accent-soft text-accent" : "text-fg hover:bg-panel-heavy",
      )}
    >
      <MapPin size={15.5} strokeWidth={1.9} className="shrink-0 text-accent" />
      <span className="max-w-[116px] truncate max-sm:hidden">{activeRegion?.label ?? "Regions"}</span>
      <ChevronRight size={13.5} className={cx("shrink-0 rotate-90 text-fg-3 transition-transform max-sm:hidden", regionsOpen && "-rotate-90 text-accent")} />
    </button>
  );
});

const MapControlStacks = memo(function MapControlStacks({
  open,
  onToggleLayers,
  terrain3d,
  demAvailable,
  onTerrain3d,
  measure,
  locate,
  follow,
  theme,
  onTheme,
}: {
  open: boolean;
  onToggleLayers(): void;
  terrain3d: boolean;
  demAvailable: boolean;
  onTerrain3d?(next: boolean): void;
  measure?: { active: boolean; onToggle(): void };
  locate: { pending: boolean; active: boolean; onLocate(): void; onClear(): void };
  follow: { active: boolean; onToggle(): void };
  theme: Theme;
  onTheme(theme: Theme): void;
}) {
  const terrainTitle = terrain3d ? "Switch to 2D map" : demAvailable ? "Enable 3D terrain (1.35× relief)" : "Enable 3D perspective tilt";
  const clearLabel = locate.active ? "Clear location" : "Cancel";
  const isDay = theme === "day";
  const measuring = Boolean(measure?.active);

  return (
    <div className="flex flex-col items-end gap-2">
      <LiquidSurface variant="stack">
        <button
          id="layers-toggle"
          type="button"
          aria-expanded={open}
          aria-controls="layers-panel"
          aria-label="Map layers (L)"
          title="Map layers (L)"
          onClick={onToggleLayers}
          className="glass-stack-btn"
        >
          <Layers size={17} strokeWidth={1.9} />
        </button>
        <button
          id="terrain-3d-toggle"
          type="button"
          aria-pressed={terrain3d}
          data-active={String(terrain3d)}
          data-dem-available={String(demAvailable)}
          aria-label="3D terrain"
          title={terrainTitle}
          onClick={() => onTerrain3d?.(!terrain3d)}
          className="glass-stack-btn num text-[11.5px] font-bold tracking-[-0.02em]"
        >
          3D
        </button>
        <button
          id="measure-toggle"
          type="button"
          aria-pressed={measuring}
          data-active={String(measuring)}
          aria-label="Measure distance and bearing"
          title={measuring ? "Stop measuring" : "Measure distance and bearing"}
          onClick={() => measure?.onToggle()}
          className="glass-stack-btn"
        >
          <Ruler size={16.5} strokeWidth={1.9} />
        </button>
      </LiquidSurface>

      <LiquidSurface variant="stack">
        <button
          id="locate"
          type="button"
          disabled={locate.pending}
          data-active={String(locate.active)}
          aria-label="Find my location"
          title="Find my location"
          onClick={locate.onLocate}
          className="glass-stack-btn"
        >
          <Crosshair size={17} strokeWidth={1.9} />
        </button>
        {(locate.active || locate.pending) && (
          <button
            id="location-clear"
            type="button"
            aria-label={clearLabel}
            title={clearLabel}
            onClick={locate.onClear}
            className="glass-stack-btn text-danger-fg"
          >
            <X size={15} />
          </button>
        )}
        <button
          id="gps-follow"
          type="button"
          aria-pressed={follow.active}
          data-active={String(follow.active)}
          aria-label="Follow live GPS position"
          title="Follow live GPS position"
          onClick={follow.onToggle}
          className="glass-stack-btn"
        >
          <Navigation size={16.5} strokeWidth={1.9} />
        </button>
        <button
          id="theme-cycle-btn"
          type="button"
          aria-label={isDay ? "Switch to Night Cabin" : "Switch to Daylight"}
          title={isDay ? "Night Cabin (D)" : "Daylight (D)"}
          onClick={() => onTheme(isDay ? "night" : "day")}
          className="glass-stack-btn"
        >
          {isDay ? <Moon size={16.5} strokeWidth={1.9} /> : <Sun size={17} strokeWidth={1.9} />}
        </button>
      </LiquidSurface>
    </div>
  );
});

function RegionJumpPopover({ open, regions, activeRegionID, onClose, onSelect }: {
  open: boolean;
  regions: QuickRegion[];
  activeRegionID: string | null;
  onClose(): void;
  onSelect(region: QuickRegion): void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useReturnFocus(panelRef, open);

  const handleEscapeClose = useEffectEvent(onClose);

  // Runs ahead of the workspace Escape handler, which does not know about this popover.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      handleEscapeClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  return (
    <div
      ref={panelRef}
      id="region-popover"
      hidden={!open}
      className="float-panel absolute right-[48px] top-0 z-30 flex w-[min(276px,calc(100vw-84px))] flex-col gap-2.5 p-3.5 sm:right-[48px] sm:top-[48px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13.5px] font-semibold tracking-[-0.012em] text-fg">Installed Regions</span>
        <CloseButton onClick={onClose} label="Close regions" />
      </div>
      {regions.length > 0 ? (
        <RegionQuickJump regions={regions} activeRegionID={activeRegionID} onSelect={onSelect} />
      ) : (
        <p className="m-0 text-[12px] text-fg-3">No regional basemaps installed yet.</p>
      )}
    </div>
  );
}
