import { Layers, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { Bounds, LibraryEntry } from "../lib/api";
import { AGENCY_COLORS, MVUM_COLORS, overlaySwatch } from "../lib/cartography";
import { formatBounds, formatBytes, intersectsBounds, roleLabel } from "../lib/geo";
import type { LayerControl } from "../map/engine";
import { cx, InfoToggle, Segmented, Slider, Switch } from "./ui";

export const LEGEND_AGENCIES = [
  { key: "blm", label: "BLM", color: AGENCY_COLORS.blm },
  { key: "usfs", label: "USFS", color: AGENCY_COLORS.usfs },
  { key: "nps", label: "NPS", color: AGENCY_COLORS.nps },
  { key: "state", label: "State", color: AGENCY_COLORS.state },
  { key: "private", label: "Private", color: AGENCY_COLORS.private },
] as const;

export type LayerScope = "view" | "all";

export function LayersPopover({
  basemaps,
  rasters,
  overlays,
  activeBasemap,
  viewBounds,
  controls,
  open,
  onOpenChange,
  onSelectBasemap,
  onControl,
  emptyMessage,
}: {
  basemaps: LibraryEntry[];
  rasters: LibraryEntry[];
  overlays: LibraryEntry[];
  activeBasemap: string | null;
  viewBounds: Bounds | null;
  controls: Record<string, LayerControl>;
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelectBasemap(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, control: LayerControl): void;
  emptyMessage: string;
}) {
  const [scope, setScope] = useState<LayerScope>("view");
  const totalCount = basemaps.length + rasters.length + overlays.length;

  const inViewMatch = useMemo(() => {
    if (!viewBounds) return { basemaps, rasters, overlays, count: totalCount };
    const inBox = (entry: LibraryEntry) => intersectsBounds(entry.bounds, viewBounds);
    const b = basemaps.filter(inBox);
    const r = rasters.filter(inBox);
    const o = overlays.filter(inBox);
    return { basemaps: b, rasters: r, overlays: o, count: b.length + r.length + o.length };
  }, [basemaps, rasters, overlays, viewBounds, totalCount]);

  // Fall back to all layers if panned completely outside every archive's bounds so controls never vanish.
  const effective = scope === "view" && inViewMatch.count > 0
    ? inViewMatch
    : { basemaps, rasters, overlays, count: totalCount };

  const hasAccessLayers = effective.overlays.some(entry => entry.role === "land-management" || entry.role === "mvum");

  return (
    <div className="flex flex-col items-end gap-1.5">
      <button
        id="layers-toggle"
        type="button"
        aria-expanded={open}
        aria-controls="layers-panel"
        title="Map layers (L)"
        onClick={() => onOpenChange(!open)}
        className={cx(
          "float-panel relative flex h-9 items-center gap-2 px-3 text-[12.5px] font-medium text-fg max-sm:px-2.5",
          open && "border-accent text-accent",
        )}
      >
        <Layers size={15} />
        <span>Layers</span>
        {totalCount > effective.count && (
          <span className="num text-[11px] text-fg-3 max-sm:hidden">{effective.count}/{totalCount}</span>
        )}
      </button>

      <div
        id="layers-panel"
        hidden={!open}
        className="float-panel absolute right-0 top-[42px] z-30 flex max-h-[calc(100vh-136px)] w-[min(336px,calc(100vw-76px))] flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <span className="text-[13px] font-semibold text-fg">Layers</span>
          <div className="flex items-center gap-1.5">
            {totalCount > 1 && (
              <Segmented<LayerScope>
                id="layers-scope-filter"
                label="Filter layers by viewport"
                value={scope}
                onChange={setScope}
                compact
                options={[
                  { value: "view", label: `In view (${inViewMatch.count})` },
                  { value: "all", label: `All (${totalCount})` },
                ]}
              />
            )}
            <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Close layers" onClick={() => onOpenChange(false)}>
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="flex flex-col divide-y divide-line overflow-y-auto">
          {emptyMessage && <p id="empty" className="m-0 px-3.5 py-3 text-[12.5px] text-fg-2">{emptyMessage}</p>}

          {effective.basemaps.length > 0 && (
            <section className="px-3.5 py-2.5">
              <div className="mb-1.5 flex items-baseline justify-between">
                <h3 className="m-0 text-[12px] font-semibold text-fg-2">Basemap</h3>
                <span className="num text-[11px] text-fg-3">{effective.basemaps.length}</span>
              </div>
              <ul id="archives" className="m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.basemaps.map(entry => (
                  <BasemapRow
                    key={entry.id}
                    entry={entry}
                    selected={entry.id === activeBasemap}
                    control={controls[entry.id]}
                    onSelect={() => onSelectBasemap(entry)}
                    onControl={control => onControl(entry, control)}
                  />
                ))}
              </ul>
            </section>
          )}

          {effective.rasters.length > 0 && (
            <section className="px-3.5 py-2.5">
              <div className="mb-1.5 flex items-baseline justify-between">
                <h3 className="m-0 text-[12px] font-semibold text-fg-2">Terrain &amp; imagery</h3>
                <span className="num text-[11px] text-fg-3">{effective.rasters.length}</span>
              </div>
              <ul id="raster-list" className="m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.rasters.map(entry => (
                  <LayerRow
                    key={entry.id}
                    entry={entry}
                    control={controls[entry.id]}
                    onControl={control => onControl(entry, control)}
                    kind="raster"
                    swatch={entry.role === "terrain" ? "#64748b" : "#0284c7"}
                  />
                ))}
              </ul>
            </section>
          )}

          {effective.overlays.length > 0 && (
            <section className="px-3.5 py-2.5">
              <div className="mb-1.5 flex items-baseline justify-between">
                <h3 className="m-0 text-[12px] font-semibold text-fg-2">Land, contours &amp; access</h3>
                <span className="num text-[11px] text-fg-3">{effective.overlays.length}</span>
              </div>
              <ul id="overlay-list" className="m-0 flex list-none flex-col divide-y divide-line p-0">
                {effective.overlays.map((entry, index) => (
                  <LayerRow
                    key={entry.id}
                    entry={entry}
                    control={controls[entry.id]}
                    onControl={control => onControl(entry, control)}
                    kind="overlay"
                    swatch={overlaySwatch(entry, index)}
                  />
                ))}
              </ul>
            </section>
          )}

          {hasAccessLayers && (
            <div className="px-3.5 py-2.5">
              <Legend />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Legend({ compact }: { compact?: boolean }) {
  return (
    <div id={compact ? undefined : "cartography-legend"} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {LEGEND_AGENCIES.map(agency => (
          <span key={agency.key} className="inline-flex items-center gap-1 text-[11px] text-fg-2">
            <i
              data-agency={compact ? undefined : agency.key}
              className="inline-block h-2 w-2 rounded-full"
              style={{
                background: agency.key === "private" ? "transparent" : agency.color,
                boxShadow: agency.key === "private" ? `inset 0 0 0 1.5px ${agency.color}` : undefined,
              }}
            />
            {agency.label}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-fg-2">
          <i data-mvum={compact ? undefined : "yearlong"} className="inline-block w-3.5 border-t-2" style={{ borderColor: MVUM_COLORS.yearlong }} />
          MVUM year-round
        </span>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-fg-2">
          <i data-mvum={compact ? undefined : "seasonal"} className="inline-block w-3.5 border-t-2 border-dashed" style={{ borderColor: MVUM_COLORS.seasonal }} />
          Seasonal
        </span>
      </div>
    </div>
  );
}

function micro(entry: LibraryEntry) {
  const parts = [roleLabel(entry.role, entry.format)];
  if (entry.maxZoom) parts.push(`z${entry.minZoom ?? 0}–${entry.maxZoom}`);
  parts.push(formatBytes(entry.bytes));
  return parts.join(" · ");
}

function Provenance({ entry }: { entry: LibraryEntry }) {
  return (
    <div className="layer-info mt-2 flex flex-col gap-1.5 border-t border-line pt-2 text-[11px] leading-snug" role="note">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {entry.vintage && <><dt className="text-fg-3">Vintage</dt><dd className="m-0 text-fg-2">{entry.vintage}</dd></>}
        <dt className="text-fg-3">License</dt><dd className="m-0 text-fg-2">{entry.license}</dd>
        <dt className="text-fg-3">Bounds</dt><dd className="num m-0 text-fg-2">{formatBounds(entry.bounds)}</dd>
      </dl>
      {entry.accessNote && <p className="m-0 text-fg-3">{entry.accessNote}</p>}
      <a href={entry.source} className="truncate text-fg-3 underline decoration-line-strong underline-offset-2 hover:text-fg">{entry.attribution}</a>
    </div>
  );
}

function BasemapRow({ entry, selected, control, onSelect, onControl }: {
  entry: LibraryEntry;
  selected: boolean;
  control: LayerControl | undefined;
  onSelect(): void;
  onControl(control: LayerControl): void;
}) {
  const [info, setInfo] = useState(false);
  const value = control ?? { visible: true, opacity: 1 };
  return (
    <li className="py-2 first:pt-0.5 last:pb-0.5">
      <div className="flex items-center gap-2">
        <span className={cx("h-2 w-2 shrink-0 rounded-full", selected ? "bg-accent" : "border border-line-strong")} aria-hidden="true" />
        <button type="button" className="archive-select min-w-0 flex-1 text-left" aria-pressed={selected} onClick={onSelect}>
          <span className={cx("block truncate text-[12.5px]", selected ? "font-semibold text-fg" : "font-medium text-fg-2 hover:text-fg")}>{entry.title}</span>
          <span className="num block text-[11px] text-fg-3">{micro(entry)}</span>
        </button>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
        {selected && <Switch data-basemap-toggle="true" checked={value.visible} label={`Show ${entry.title}`} onChange={visible => onControl({ ...value, visible })} />}
      </div>
      {selected && (
        <div className="mt-1.5 pl-4">
          <Slider data-opacity-role="basemap" label={`${entry.title} opacity`} value={Math.round(value.opacity * 100)} onChange={pct => onControl({ ...value, opacity: pct / 100 })} />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
}

function LayerRow({ entry, control, onControl, kind, swatch }: {
  entry: LibraryEntry;
  control: LayerControl | undefined;
  onControl(control: LayerControl): void;
  kind: "raster" | "overlay";
  swatch: string;
}) {
  const [info, setInfo] = useState(false);
  const value = control ?? { visible: false, opacity: 1 };
  const role = entry.role || kind;
  const roleAttribute = kind === "raster" ? { "data-raster-role": role } : { "data-overlay-role": role };
  return (
    <li className="py-2 first:pt-0.5 last:pb-0.5" data-layer-id={entry.id}>
      <div className="flex items-center gap-2.5">
        <Switch checked={value.visible} label={`Show ${entry.title}`} onChange={visible => onControl({ ...value, visible })} {...roleAttribute} />
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: swatch }} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-[12.5px] font-medium text-fg">{entry.title}</span>
          <span className="num block truncate text-[11px] text-fg-3">{micro(entry)}</span>
        </div>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
      </div>
      {value.visible && (
        <div className="mt-1 pl-[42px]">
          <Slider data-opacity-role={role} label={`${entry.title} opacity`} value={Math.round(value.opacity * 100)} onChange={pct => onControl({ ...value, opacity: pct / 100 })} />
        </div>
      )}
      {info && <Provenance entry={entry} />}
    </li>
  );
}
