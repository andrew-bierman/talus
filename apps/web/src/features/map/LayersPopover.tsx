import { ChevronRight, Crosshair, Layers, MapPin, Moon, Navigation, Sun, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Bounds, LibraryEntry } from "@/lib/api";
import { AGENCY_COLORS, MVUM_COLORS, overlaySwatch, type Theme } from "@/lib/cartography";
import { conciseLayerTitle, formatBounds, formatBytes, intersectsBounds, roleLabel, shortRegionLabel, type QuickRegion } from "@/lib/geo";
import type { LayerControl } from "./engine";
import { RegionQuickJump } from "./Cockpit";
import { LiquidSheet, LiquidSurface } from "@/components/liquid";
import { CloseButton, cx, InfoToggle, Segmented, Slider, Switch } from "@/components/ui/primitives";

export const LEGEND_AGENCIES = [
  { key: "blm", label: "BLM", color: AGENCY_COLORS.blm },
  { key: "usfs", label: "USFS", color: AGENCY_COLORS.usfs },
  { key: "nps", label: "NPS", color: AGENCY_COLORS.nps },
  { key: "state", label: "State", color: AGENCY_COLORS.state },
  { key: "private", label: "Private", color: AGENCY_COLORS.private },
] as const;

export type LayerScope = "view" | "all";

const EMPTY_DEMS: LibraryEntry[] = [];

// Top-Right Region Pill + Vertical Apple Maps Liquid Glass Tool Stack.
// (MapLibre's + / - / Compass camera stack sits cleanly in the bottom-right camera zone.)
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
  locate: { pending: boolean; active: boolean; onLocate(): void; onClear(): void };
  follow: { active: boolean; onToggle(): void };
}) {
  const [scope, setScope] = useState<LayerScope>("view");
  const [regionsOpen, setRegionsOpen] = useState(false);
  const totalCount = basemaps.length + rasters.length + dems.length + overlays.length;
  const activeRegion = useMemo(
    () => regions.find(region => region.id === activeRegionID) ?? regions[0] ?? null,
    [regions, activeRegionID],
  );

  useEffect(() => {
    if (open) setRegionsOpen(false);
  }, [open]);

  const inViewMatch = useMemo(() => {
    if (!viewBounds) return { basemaps, rasters, dems, overlays, count: totalCount };
    const inBox = (entry: LibraryEntry) => intersectsBounds(entry.bounds, viewBounds);
    const b = basemaps.filter(inBox);
    const r = rasters.filter(inBox);
    const d = dems.filter(inBox);
    const o = overlays.filter(inBox);
    return { basemaps: b, rasters: r, dems: d, overlays: o, count: b.length + r.length + d.length + o.length };
  }, [basemaps, rasters, dems, overlays, viewBounds, totalCount]);

  // Fall back to all layers if panned outside every archive's bounds so controls never vanish.
  const effective = scope === "view" && inViewMatch.count > 0
    ? inViewMatch
    : { basemaps, rasters, dems, overlays, count: totalCount };

  const hasAccessLayers = effective.overlays.some(entry => entry.role === "land-management" || entry.role === "mvum");
  const showRegionPrefix = scope === "all" || effective.basemaps.length > 1;

  function toggleLayers() {
    if (!open) setRegionsOpen(false);
    onOpenChange(!open);
  }

  function toggleRegions() {
    if (!regionsOpen) {
      onOpenChange(false);
      onDismissInspector?.();
    }
    setRegionsOpen(v => !v);
  }

  return (
    <div className="relative flex flex-col items-end gap-2 sm:flex-row sm:items-start">
      {/* Labeled Active-Region Capsule on sm:+ (collapses to 40x40 Globe button on <640px) */}
      <button
        id="region-popover-toggle"
        type="button"
        aria-expanded={regionsOpen}
        aria-controls="region-popover"
        aria-label={activeRegion ? `Active region: ${activeRegion.label}. Jump to installed region` : "Jump to installed region"}
        title={activeRegion ? `Region: ${activeRegion.label}` : "Installed regions"}
        onClick={toggleRegions}
        className={cx(
          "glass-capsule liquid-surface flex h-10 items-center justify-center gap-1.5 px-3 text-[13px] font-semibold tracking-[-0.01em] transition-colors max-sm:w-10 max-sm:rounded-[15px] max-sm:px-0",
          regionsOpen ? "bg-accent-soft text-accent" : "text-fg hover:bg-panel-heavy",
        )}
      >
        <MapPin size={15.5} strokeWidth={1.9} className="shrink-0 text-accent" />
        <span className="max-w-[116px] truncate max-sm:hidden">{activeRegion?.label ?? "Regions"}</span>
        <ChevronRight size={13.5} className={cx("shrink-0 rotate-90 text-fg-3 transition-transform max-sm:hidden", regionsOpen && "-rotate-90 text-accent")} />
      </button>

      <div className="flex flex-col items-end gap-2">
        {/* Capsule 1: Map Layers & 3D Terrain */}
        <LiquidSurface variant="stack">
          <button
            id="layers-toggle"
            type="button"
            aria-expanded={open}
            aria-controls="layers-panel"
            aria-label="Map layers (L)"
            title="Map layers (L)"
            onClick={toggleLayers}
            className="glass-stack-btn"
          >
            <Layers size={17} strokeWidth={1.9} />
          </button>
          <button
            id="terrain-3d-toggle"
            type="button"
            aria-pressed={terrain3d}
            data-active={String(terrain3d)}
            data-dem-available={String(effective.dems.length > 0)}
            aria-label="3D terrain"
            title={terrain3d ? "Switch to 2D map" : effective.dems.length > 0 ? "Enable 3D terrain (1.35× relief)" : "Enable 3D perspective tilt"}
            onClick={() => onTerrain3d?.(!terrain3d)}
            className="glass-stack-btn num text-[11.5px] font-bold tracking-[-0.02em]"
          >
            3D
          </button>
        </LiquidSurface>

        {/* Capsule 2: Locate / Follow GPS + Light / Dark */}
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
              aria-label={locate.active ? "Clear location" : "Cancel"}
              title={locate.active ? "Clear location" : "Cancel"}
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
            aria-label={theme === "day" ? "Switch to Night Cabin" : "Switch to Daylight"}
            title={theme === "day" ? "Night Cabin (D)" : "Daylight (D)"}
            onClick={() => onTheme(theme === "day" ? "night" : "day")}
            className="glass-stack-btn"
          >
            {theme === "day" ? <Moon size={16.5} strokeWidth={1.9} /> : <Sun size={17} strokeWidth={1.9} />}
          </button>
        </LiquidSurface>
      </div>

      {/* Accessible radio mirror so programmatic #theme-toggle [data-value="day"|"night"] selectors stay 100% compatible */}
      <div id="theme-toggle" role="radiogroup" aria-label="Display theme" className="sr-only">
        <button type="button" role="radio" aria-checked={theme === "day"} data-value="day" onClick={() => onTheme("day")}>Daylight</button>
        <button type="button" role="radio" aria-checked={theme === "night"} data-value="night" onClick={() => onTheme("night")}>Night cabin</button>
      </div>

      {/* Compact Region Jump Popover (kept mounted in DOM so #region-switcher .region-jump-btn is always reachable) */}
      <div
        id="region-popover"
        hidden={!regionsOpen}
        className="float-panel absolute right-[48px] top-0 z-30 flex w-[min(276px,calc(100vw-84px))] flex-col gap-2.5 p-3.5 sm:right-[48px] sm:top-[48px]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13.5px] font-semibold tracking-[-0.012em] text-fg">Installed Regions</span>
          <CloseButton onClick={() => setRegionsOpen(false)} label="Close regions" />
        </div>
        {regions.length > 0 ? (
          <RegionQuickJump
            regions={regions}
            activeRegionID={activeRegionID}
            onSelect={region => {
              onSelectRegion(region);
              setRegionsOpen(false);
            }}
          />
        ) : (
          <p className="m-0 text-[12px] text-fg-3">No regional basemaps installed yet.</p>
        )}
      </div>

      {/* Apple Maps Liquid Glass Layers Sheet (floating refractive popover on desktop, Vaul swipeable iOS sheet on mobile) */}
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

        <div className="flex flex-col gap-4 overflow-y-auto px-4 py-3.5">
          {scope === "view" && inViewMatch.count === 0 && totalCount > 0 && (
            <p className="m-0 rounded-[10px] bg-panel-2 px-3 py-2 text-[11.5px] text-fg-3">
              No layers intersect this view — showing all {totalCount} installed archives.
            </p>
          )}

          {/* Basemaps */}
          <div>
            <div className="mb-1.5 flex items-baseline justify-between px-1">
              <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-fg-2">Basemap</span>
              <span className="num text-[11.5px] text-fg-3">{effective.basemaps.length}</span>
            </div>
            {effective.basemaps.length === 0 ? (
              <p className="m-0 px-1 text-[12.5px] text-fg-3">{emptyMessage || "No basemap archives installed."}</p>
            ) : (
              <ul id="archives" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.basemaps.map(entry => {
                  const selected = entry.id === activeBasemap;
                  const control = controls[entry.id] ?? { visible: true, opacity: 1 };
                  return (
                    <BasemapRow
                      key={entry.id}
                      entry={entry}
                      selected={selected}
                      control={control}
                      onSelect={() => onSelectBasemap(entry)}
                      onControl={next => onControl(entry, next)}
                    />
                  );
                })}
              </ul>
            )}
          </div>

          {/* Terrain & Imagery */}
          {(effective.rasters.length > 0 || effective.dems.length > 0) && (
            <div>
              <div className="mb-1.5 flex items-baseline justify-between px-1">
                <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-fg-2">Terrain &amp; Imagery</span>
                <span className="num text-[11.5px] text-fg-3">{effective.rasters.length + effective.dems.length}</span>
              </div>
              <ul id="raster-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.rasters.map(entry => (
                  <LayerRow
                    key={entry.id}
                    entry={entry}
                    showRegionPrefix={showRegionPrefix}
                    swatch={entry.role === "terrain" ? "#8b7d6b" : "#007aff"}
                    control={controls[entry.id] ?? { visible: false, opacity: 1 }}
                    onControl={next => onControl(entry, next)}
                  />
                ))}
                {effective.dems.map(entry => (
                  <DemRow
                    key={entry.id}
                    entry={entry}
                    showRegionPrefix={showRegionPrefix}
                    active={terrain3d}
                    onToggle={next => onTerrain3d?.(next)}
                  />
                ))}
              </ul>
            </div>
          )}

          {/* Overlays: Contours, BLM, MVUM */}
          {effective.overlays.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-baseline justify-between px-1">
                <span className="text-[12.5px] font-semibold tracking-[-0.01em] text-fg-2">Land, Contours &amp; Access</span>
                <span className="num text-[11.5px] text-fg-3">{effective.overlays.length}</span>
              </div>
              <ul id="overlay-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.overlays.map((entry, index) => (
                  <LayerRow
                    key={entry.id}
                    entry={entry}
                    showRegionPrefix={showRegionPrefix}
                    swatch={overlaySwatch(entry, index)}
                    control={controls[entry.id] ?? { visible: true, opacity: 1 }}
                    onControl={next => onControl(entry, next)}
                  />
                ))}
              </ul>
              {hasAccessLayers && (
                <div className="mt-2.5 rounded-[12px] bg-panel-2 px-3 py-2.5">
                  <Legend />
                </div>
              )}
            </div>
          )}
        </div>
      </LiquidSheet>
    </div>
  );
}

function BasemapRow({ entry, selected, control, onSelect, onControl }: {
  entry: LibraryEntry;
  selected: boolean;
  control: LayerControl;
  onSelect(): void;
  onControl(next: LayerControl): void;
}) {
  const [info, setInfo] = useState(false);
  const cleanTitle = entry.title.replace(/\s+(?:Vector\s+)?Basemap$/i, "").trim() || entry.title;
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <button type="button" aria-pressed={selected} title={entry.title} onClick={onSelect} className="archive-select flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <span
            className={cx(
              "h-2.5 w-2.5 shrink-0 rounded-full transition-colors",
              selected ? "bg-accent ring-3 ring-accent-soft" : "border border-line-strong bg-transparent",
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold tracking-[-0.01em] text-fg">{cleanTitle}</span>
            <span className="num block truncate text-[11.5px] text-fg-3">
              {roleLabel(entry.role, entry.format)}
              {entry.maxZoom ? ` · z${entry.minZoom ?? 0}–${entry.maxZoom}` : ""} · {formatBytes(entry.bytes)}
            </span>
          </span>
        </button>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
        {selected && (
          <Switch
            checked={control.visible}
            label={`${entry.title} visibility`}
            data-basemap-toggle={entry.id}
            onChange={visible => onControl({ ...control, visible })}
          />
        )}
      </div>
      {selected && control.visible && (
        <div className="mt-2 pl-5">
          <Slider
            label={`${entry.title} opacity`}
            data-basemap-opacity={entry.id}
            value={Math.round(control.opacity * 100)}
            onChange={value => onControl({ ...control, opacity: value / 100 })}
          />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
}

function LayerRow({ entry, showRegionPrefix, swatch, control, onControl }: {
  entry: LibraryEntry;
  showRegionPrefix?: boolean;
  swatch: string;
  control: LayerControl;
  onControl(next: LayerControl): void;
}) {
  const [info, setInfo] = useState(false);
  const isOverlay = entry.format === "geojson" || entry.role === "contours" || entry.role === "land-management" || entry.role === "mvum";
  const toggleAttr = isOverlay
    ? { "data-overlay-toggle": entry.id, "data-overlay-role": entry.role }
    : { "data-raster-toggle": entry.id, "data-raster-role": entry.role };
  const opacityAttr = isOverlay
    ? { "data-overlay-opacity": entry.id, "data-opacity-role": entry.role }
    : { "data-raster-opacity": entry.id, "data-opacity-role": entry.role };
  const displayTitle = conciseLayerTitle(entry);
  const rLabel = roleLabel(entry.role, entry.format, entry.title);
  const showRole = !displayTitle.toLowerCase().includes(rLabel.toLowerCase());
  const regionTag = showRegionPrefix ? shortRegionLabel(entry.title) : "";

  return (
    <li data-layer-row={entry.id} className="px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: swatch }} aria-hidden="true" />
        <div className="min-w-0 flex-1" title={entry.title}>
          <span className="block truncate text-[13px] font-medium tracking-[-0.01em] text-fg">{displayTitle}</span>
          <span className="num block truncate text-[11.5px] text-fg-3">
            {[
              regionTag,
              showRole ? rLabel : "",
              entry.maxZoom ? `z${entry.minZoom ?? 0}–${entry.maxZoom}` : "",
              formatBytes(entry.bytes),
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
        <Switch
          checked={control.visible}
          label={`${entry.title} visibility`}
          {...toggleAttr}
          onChange={visible => onControl({ ...control, visible })}
        />
      </div>
      {control.visible && (
        <div className="mt-2 pl-5">
          <Slider
            label={`${entry.title} opacity`}
            {...opacityAttr}
            value={Math.round(control.opacity * 100)}
            onChange={value => onControl({ ...control, opacity: value / 100 })}
          />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
}

function DemRow({ entry, showRegionPrefix, active, onToggle }: {
  entry: LibraryEntry;
  showRegionPrefix?: boolean;
  active: boolean;
  onToggle(next: boolean): void;
}) {
  const [info, setInfo] = useState(false);
  const displayTitle = conciseLayerTitle(entry);
  const rLabel = roleLabel(entry.role, entry.format, entry.title);
  const showRole = !displayTitle.toLowerCase().includes(rLabel.toLowerCase());
  const regionTag = showRegionPrefix ? shortRegionLabel(entry.title) : "";

  return (
    <li data-layer-row={entry.id} className="px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <i className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#d97706]" aria-hidden="true" />
        <div className="min-w-0 flex-1" title={entry.title}>
          <span className="block truncate text-[13px] font-medium tracking-[-0.01em] text-fg">{displayTitle}</span>
          <span className="num block truncate text-[11.5px] text-fg-3">
            {[
              regionTag,
              showRole ? rLabel : "",
              entry.maxZoom ? `z${entry.minZoom ?? 0}–${entry.maxZoom}` : "",
              formatBytes(entry.bytes),
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
        <Switch
          checked={active}
          label={`${entry.title} 3D terrain`}
          data-dem-toggle={entry.id}
          data-raster-role="elevation-dem"
          onChange={onToggle}
        />
      </div>
      {info && <Provenance entry={entry} />}
    </li>
  );
}

function Provenance({ entry }: { entry: LibraryEntry }) {
  const meta = [entry.attribution, entry.license].filter(Boolean).join(" · ");
  return (
    <div className="layer-info layer-provenance mt-2 flex flex-col gap-1 border-t border-line pt-2 pl-5 text-[11.5px] leading-snug text-fg-3">
      {entry.vintage && <span>Source date: {entry.vintage}</span>}
      <span className="num">Coverage: {formatBounds(entry.bounds)}</span>
      {meta && <span>{meta}</span>}
      {entry.accessNote && <span className="text-warn-fg">{entry.accessNote}</span>}
    </div>
  );
}

export function Legend({ compact }: { compact?: boolean }) {
  return (
    <div id={compact ? undefined : "cartography-legend"} className="flex flex-col gap-1.5 text-[11px] text-fg-2">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {LEGEND_AGENCIES.map(agency => (
          <span key={agency.key} data-agency={agency.key} className="inline-flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-full" style={{ background: agency.color }} />
            {agency.label}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span data-mvum="yearlong" className="inline-flex items-center gap-1.5">
          <i className="h-0.5 w-3.5 rounded-full" style={{ background: MVUM_COLORS.yearlong }} />
          MVUM year-round
        </span>
        <span data-mvum="seasonal" className="inline-flex items-center gap-1.5">
          <i className="h-0 w-3.5 border-t-2 border-dashed" style={{ borderColor: MVUM_COLORS.seasonal }} />
          Seasonal
        </span>
      </div>
    </div>
  );
}
