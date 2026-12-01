import { Layers, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LibraryEntry } from "../lib/api";
import { AGENCY_COLORS, MVUM_COLORS, overlaySwatch } from "../lib/cartography";
import { formatBounds, formatBytes, roleLabel } from "../lib/geo";
import type { LayerControl } from "../map/engine";
import { cx, InfoToggle, Slider, Switch } from "./ui";

export const LEGEND_AGENCIES = [
  { key: "blm", label: "BLM", color: AGENCY_COLORS.blm },
  { key: "usfs", label: "USFS", color: AGENCY_COLORS.usfs },
  { key: "nps", label: "NPS", color: AGENCY_COLORS.nps },
  { key: "state", label: "State", color: AGENCY_COLORS.state },
  { key: "private", label: "Private", color: AGENCY_COLORS.private },
] as const;

export function LayersPopover({ basemaps, rasters, overlays, activeBasemap, controls, onSelectBasemap, onControl, emptyMessage }: {
  basemaps: LibraryEntry[];
  rasters: LibraryEntry[];
  overlays: LibraryEntry[];
  activeBasemap: string | null;
  controls: Record<string, LayerControl>;
  onSelectBasemap(entry: LibraryEntry): void;
  onControl(entry: LibraryEntry, control: LayerControl): void;
  emptyMessage: string;
}) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const hasAccessLayers = overlays.some(entry => entry.role === "land-management" || entry.role === "mvum");
  return (
    <div className="flex flex-col items-end gap-2">
      <button
        id="layers-toggle"
        type="button"
        aria-expanded={open}
        aria-controls="layers-panel"
        onClick={() => setOpen(!open)}
        className={cx("float-panel flex h-10 items-center gap-2 px-3 text-[13px] font-semibold", open && "ring-2 ring-accent")}
      >
        <Layers size={16} /> Layers
      </button>
      <div
        id="layers-panel"
        ref={panel}
        hidden={!open}
        className="float-panel flex max-h-[calc(100vh-140px)] w-[min(340px,calc(100vw-80px))] flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-line px-3 py-2">
          <span className="text-[13px] font-semibold">Map layers</span>
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Close layers" onClick={() => setOpen(false)}><X size={14} /></button>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto p-3">
          {emptyMessage && <p id="empty" className="m-0 text-[12.5px] text-fg-2">{emptyMessage}</p>}
          {basemaps.length > 0 && (
            <section>
              <h3 className="eyebrow mb-1.5 mt-0">Basemap</h3>
              <ul id="archives" className="m-0 flex list-none flex-col gap-1 p-0">
                {basemaps.map(entry => (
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
          {rasters.length > 0 && (
            <section>
              <h3 className="eyebrow mb-1.5 mt-0">Terrain &amp; imagery</h3>
              <ul id="raster-list" className="m-0 flex list-none flex-col gap-1 p-0">
                {rasters.map(entry => (
                  <LayerRow key={entry.id} entry={entry} control={controls[entry.id]} onControl={control => onControl(entry, control)} kind="raster" swatch={entry.role === "terrain" ? "#8a7a5c" : "#4f7c94"} />
                ))}
              </ul>
            </section>
          )}
          {overlays.length > 0 && (
            <section>
              <h3 className="eyebrow mb-1.5 mt-0">Land, contours &amp; access</h3>
              <ul id="overlay-list" className="m-0 flex list-none flex-col gap-1 p-0">
                {overlays.map((entry, index) => (
                  <LayerRow key={entry.id} entry={entry} control={controls[entry.id]} onControl={control => onControl(entry, control)} kind="overlay" swatch={overlaySwatch(entry, index)} />
                ))}
              </ul>
            </section>
          )}
          {hasAccessLayers && <Legend />}
        </div>
      </div>
    </div>
  );
}

export function Legend({ compact }: { compact?: boolean }) {
  return (
    <div id={compact ? undefined : "cartography-legend"} className={cx("flex flex-col gap-1.5", !compact && "rounded-lg border border-line bg-panel-2 p-2.5")}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {LEGEND_AGENCIES.map(agency => (
          <span key={agency.key} className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-2">
            <i
              data-agency={compact ? undefined : agency.key}
              className="inline-block h-2.5 w-2.5 rounded-[3px] border"
              style={{ background: agency.key === "private" ? "transparent" : `${agency.color}99`, borderColor: agency.color }}
            />
            {agency.label}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-fg-2">
          <i data-mvum={compact ? undefined : "yearlong"} className="inline-block w-4 border-t-[3px]" style={{ borderColor: MVUM_COLORS.yearlong }} />
          MVUM year-round
        </span>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-fg-2">
          <i data-mvum={compact ? undefined : "seasonal"} className="inline-block w-4 border-t-[3px] border-dashed" style={{ borderColor: MVUM_COLORS.seasonal }} />
          Seasonal / high-clearance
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
    <div className="layer-info mt-2 flex flex-col gap-1.5 rounded-lg border border-line bg-panel-2 p-2.5 text-[11.5px] leading-snug" role="note">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {entry.vintage && <><dt className="text-fg-3">Source date</dt><dd className="m-0 text-fg">{entry.vintage}</dd></>}
        <dt className="text-fg-3">License</dt><dd className="m-0 text-fg">{entry.license}</dd>
        <dt className="text-fg-3">Coverage</dt><dd className="num m-0 text-fg">{formatBounds(entry.bounds)}</dd>
      </dl>
      {entry.accessNote && <p className="m-0 border-l-2 border-warn pl-2 text-fg-2">{entry.accessNote}</p>}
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
    <li className={cx("rounded-lg border px-2.5 py-2", selected ? "border-accent bg-accent-soft" : "border-transparent hover:bg-panel-2")}>
      <div className="flex items-center gap-2">
        <button type="button" className="archive-select min-w-0 flex-1 text-left" aria-pressed={selected} onClick={onSelect}>
          <span className="block truncate text-[13px] font-semibold">{entry.title}</span>
          <span className="num block text-[11px] text-fg-3">{micro(entry)}</span>
        </button>
        <InfoToggle open={info} onToggle={() => setInfo(!info)} label={`About ${entry.title}`} />
        {selected && <Switch data-basemap-toggle="true" checked={value.visible} label={`Show ${entry.title}`} onChange={visible => onControl({ ...value, visible })} />}
      </div>
      {selected && (
        <div className="mt-1.5">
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
    <li className="rounded-lg px-2.5 py-2 hover:bg-panel-2" data-layer-id={entry.id}>
      <div className="flex items-center gap-2.5">
        <Switch checked={value.visible} label={`Show ${entry.title}`} onChange={visible => onControl({ ...value, visible })} {...roleAttribute} />
        <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: swatch }} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{entry.title}</span>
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
