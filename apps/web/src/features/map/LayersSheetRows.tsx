import { memo, useState } from "react";
import type { LibraryEntry } from "@/lib/api";
import { AGENCY_COLORS, MVUM_COLORS, overlaySwatch } from "@/lib/cartography";
import { conciseLayerTitle, formatBounds, formatBytes, roleLabel, shortRegionLabel } from "@/lib/geo";
import type { LayerControl } from "./engine";
import { cx, InfoToggle, Slider, Switch } from "@/components/ui/primitives";

const DEFAULT_VISIBLE_CONTROL: LayerControl = { visible: true, opacity: 1 };
const DEFAULT_HIDDEN_CONTROL: LayerControl = { visible: false, opacity: 1 };
const BASEMAP_SUFFIX_RE = /\s+(?:Vector\s+)?Basemap$/i;

export const LEGEND_AGENCIES = [
  { key: "blm", label: "BLM", color: AGENCY_COLORS.blm },
  { key: "usfs", label: "USFS", color: AGENCY_COLORS.usfs },
  { key: "nps", label: "NPS", color: AGENCY_COLORS.nps },
  { key: "state", label: "State", color: AGENCY_COLORS.state },
  { key: "private", label: "Private", color: AGENCY_COLORS.private },
] as const;

export interface EffectiveLayerSet {
  basemaps: LibraryEntry[];
  rasters: LibraryEntry[];
  dems: LibraryEntry[];
  overlays: LibraryEntry[];
  count: number;
}

export const LayersSheetBody = memo(function LayersSheetBody({
  effective,
  showFallbackHint,
  totalCount,
  emptyMessage,
  activeBasemap,
  controls,
  showRegionPrefix,
  hasAccessLayers,
  terrain3d,
  onSelectBasemap,
  onControl,
  onTerrain3d,
}: {
  effective: EffectiveLayerSet;
  showFallbackHint: boolean;
  totalCount: number;
  emptyMessage: string;
  activeBasemap: string | null;
  controls: Record<string, LayerControl>;
  showRegionPrefix: boolean;
  hasAccessLayers: boolean;
  terrain3d: boolean;
  onSelectBasemap(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, control: LayerControl): void;
  onTerrain3d?(next: boolean): void;
}) {
  return (
    <div className="flex flex-col gap-4 overflow-y-auto px-4 py-3.5">
      {showFallbackHint && (
        <p className="m-0 rounded-[10px] bg-panel-2 px-3 py-2 text-[11.5px] text-fg-3">
          No layers intersect this view. Showing all {totalCount} installed archives.
        </p>
      )}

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
              const control = controls[entry.id] ?? DEFAULT_VISIBLE_CONTROL;
              return (
                <BasemapRow
                  key={entry.id}
                  entry={entry}
                  selected={selected}
                  control={control}
                  onSelect={onSelectBasemap}
                  onControl={onControl}
                />
              );
            })}
          </ul>
        )}
      </div>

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
                control={controls[entry.id] ?? DEFAULT_HIDDEN_CONTROL}
                onControl={onControl}
              />
            ))}
            {effective.dems.map(entry => (
              <DemRow
                key={entry.id}
                entry={entry}
                showRegionPrefix={showRegionPrefix}
                active={terrain3d}
                onToggle={onTerrain3d}
              />
            ))}
          </ul>
        </div>
      )}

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
                control={controls[entry.id] ?? DEFAULT_VISIBLE_CONTROL}
                onControl={onControl}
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
  );
});

const BasemapRow = memo(function BasemapRow({ entry, selected, control, onSelect, onControl }: {
  entry: LibraryEntry;
  selected: boolean;
  control: LayerControl;
  onSelect(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, next: LayerControl): void;
}) {
  const [info, setInfo] = useState(false);
  const cleanTitle = entry.title.replace(BASEMAP_SUFFIX_RE, "").trim() || entry.title;
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex items-center gap-2.5">
        <button type="button" aria-pressed={selected} title={entry.title} onClick={() => onSelect(entry)} className="archive-select flex min-w-0 flex-1 items-center gap-2.5 text-left">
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
            onChange={visible => onControl(entry, { ...control, visible })}
          />
        )}
      </div>
      {selected && control.visible && (
        <div className="mt-2 pl-5">
          <Slider
            label={`${entry.title} opacity`}
            data-basemap-opacity={entry.id}
            value={Math.round(control.opacity * 100)}
            onChange={value => onControl(entry, { ...control, opacity: value / 100 })}
          />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
});

const LayerRow = memo(function LayerRow({ entry, showRegionPrefix, swatch, control, onControl }: {
  entry: LibraryEntry;
  showRegionPrefix?: boolean;
  swatch: string;
  control: LayerControl;
  onControl(entry: LibraryEntry, next: LayerControl): void;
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
          onChange={visible => onControl(entry, { ...control, visible })}
        />
      </div>
      {control.visible && (
        <div className="mt-2 pl-5">
          <Slider
            label={`${entry.title} opacity`}
            {...opacityAttr}
            value={Math.round(control.opacity * 100)}
            onChange={value => onControl(entry, { ...control, opacity: value / 100 })}
          />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
});

const DemRow = memo(function DemRow({ entry, showRegionPrefix, active, onToggle }: {
  entry: LibraryEntry;
  showRegionPrefix?: boolean;
  active: boolean;
  onToggle?(next: boolean): void;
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
          onChange={next => onToggle?.(next)}
        />
      </div>
      {info && <Provenance entry={entry} />}
    </li>
  );
});

const Provenance = memo(function Provenance({ entry }: { entry: LibraryEntry }) {
  const meta = [entry.attribution, entry.license].filter(Boolean).join(" · ");
  return (
    <div className="layer-info layer-provenance mt-2 flex flex-col gap-1 border-t border-line pt-2 pl-5 text-[11.5px] leading-snug text-fg-3">
      {entry.vintage && <span>Source date: {entry.vintage}</span>}
      <span className="num">Coverage: {formatBounds(entry.bounds)}</span>
      {meta && <span>{meta}</span>}
      {entry.accessNote && <span className="text-warn-fg">{entry.accessNote}</span>}
    </div>
  );
});

export const Legend = memo(function Legend({ compact }: { compact?: boolean }) {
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
});
