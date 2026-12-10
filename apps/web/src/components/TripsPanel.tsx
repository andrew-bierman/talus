import { FileUp, MapPin, Scissors, Search, Trash, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { Bounds, LngLat, Pack, Track, Waypoint } from "../lib/api";
import { boundsMetrics, formatAreaKm2, formatBounds, formatBytes } from "../lib/geo";
import { Badge, CloseButton, CopyChip, cx, Message, SectionHeader, Segmented, Slider } from "./ui";

export type SliceMode = "viewport" | "corridor" | "bbox";

export interface SlicerProps {
  mode: SliceMode;
  onMode(mode: SliceMode): void;
  bufferKm: number;
  onBuffer(km: number): void;
  drawingBBox: boolean;
  drawnBounds: Bounds | null;
  onToggleDraw(): void;
  onClearDraw(): void;
  target: Bounds | null;
  targetHint: string;
  onPreview(): void;
  onSlice(name: string): void;
  busy: boolean;
  status: { text: string; error: boolean };
  packs: Pack[] | null;
  onShowPack(pack: Pack): void;
  onShowPackQR(pack: Pack, manifestURL: string): void;
}

export interface WaypointProps {
  waypoints: Waypoint[] | null;
  picked: LngLat | null;
  picking: boolean;
  onPick(): void;
  onCreate(input: { name: string; coords: string; notes: string }): Promise<boolean>;
  onFly(waypoint: Waypoint): void;
  onRouteTo(waypoint: Waypoint): void;
  onDelete(waypoint: Waypoint): void;
  status: { text: string; error: boolean };
}

export interface TrackProps {
  gpxName: string | null;
  gpxStatus: { text: string; error: boolean };
  onFile(file: File): void;
  onFocus(): void;
  onClear(): void;
  saveName: string;
  onSaveName(name: string): void;
  onSave(): void;
  saveStatus: { text: string; error: boolean };
  tracks: Track[] | null;
  onLoad(track: Track): void;
  onDelete(track: Track): void;
}

export function TripsPanel({ onClose, slicer, waypoints, tracks }: {
  onClose(): void;
  slicer: SlicerProps;
  waypoints: WaypointProps;
  tracks: TrackProps;
}) {
  return (
    <aside id="panel-trips" aria-label="Trips and packs" className="absolute inset-y-0 left-0 z-20 flex w-full flex-col border-r border-line bg-panel-solid shadow-float sm:w-[404px]">
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-fg">Trips &amp; packs</h2>
          <p className="m-0 text-[12px] text-fg-3">Slice offline packs, manage waypoints, and export GPX.</p>
        </div>
        <CloseButton onClick={onClose} label="Close trips panel" />
      </header>
      <div className="flex flex-1 flex-col divide-y divide-line overflow-y-auto">
        <Slicer {...slicer} />
        <SavedPacks {...slicer} />
        <Waypoints {...waypoints} />
        <Tracks {...tracks} />
      </div>
    </aside>
  );
}

function Slicer(props: SlicerProps) {
  const [open, setOpen] = useState(true);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    props.onSlice(String(new FormData(event.currentTarget).get("name") ?? "").trim());
  }

  const drawnMetrics = props.drawnBounds ? boundsMetrics(props.drawnBounds) : null;

  return (
    <section aria-labelledby="slicer-heading" className="px-4 py-3.5">
      <SectionHeader
        title="Pack slicer"
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2.5" : "mb-0"}
      />
      <h3 id="slicer-heading" className="sr-only">Pack slicer</h3>
      <form id="pack-slice-form" hidden={!open} onSubmit={submit} noValidate className="flex flex-col gap-2.5">
        <input
          id="slice-name"
          name="name"
          className="field-input"
          placeholder="Pack name, e.g. Alpine Loop weekend"
          maxLength={80}
          autoComplete="off"
          aria-label="Pack name"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-fg-2">Coverage</span>
          <Segmented<SliceMode>
            id="slice-mode"
            label="Slice coverage source"
            compact
            value={props.mode}
            onChange={props.onMode}
            options={[
              { value: "viewport", label: "Map view" },
              { value: "corridor", label: "GPX corridor" },
              { value: "bbox", label: "Draw box" },
            ]}
          />
        </div>
        {props.mode === "corridor" && (
          <div className="flex items-center gap-3">
            <span className="w-14 shrink-0 text-[12px] text-fg-2">Buffer</span>
            <div className="flex-1">
              <Slider id="slice-buffer" label="Corridor buffer in kilometers" min={2} max={20} step={1} suffix=" km" value={props.bufferKm} onChange={props.onBuffer} />
            </div>
          </div>
        )}
        {props.mode === "bbox" && (
          <div className="flex items-center justify-between gap-2 rounded-[6px] border border-line bg-panel-2 px-2.5 py-2">
            <span id="slice-bbox-area" className="num min-w-0 truncate text-[11.5px] font-medium text-fg">
              {drawnMetrics
                ? `${formatAreaKm2(drawnMetrics.areaKm2)} · ${drawnMetrics.widthKm.toFixed(1)} × ${drawnMetrics.heightKm.toFixed(1)} km`
                : props.drawingBBox
                  ? "Drag rectangle on map…"
                  : "No box drawn yet"}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                id="slice-draw-btn"
                type="button"
                data-drawing={String(props.drawingBBox)}
                className={cx("btn btn-sm", props.drawingBBox && "border-accent bg-accent text-accent-fg")}
                onClick={props.onToggleDraw}
              >
                {props.drawingBBox ? "Drawing…" : props.drawnBounds ? "Redraw" : "Draw"}
              </button>
              {props.drawnBounds && (
                <button id="slice-clear-box-btn" type="button" className="btn btn-sm btn-ghost" onClick={props.onClearDraw} title="Clear drawn box">
                  Clear
                </button>
              )}
            </div>
          </div>
        )}
        <p id="slice-bounds-readout" className="num m-0 text-[11.5px] text-fg-3">
          {props.target ? formatBounds(props.target) : props.targetHint}
        </p>
        <div className="flex gap-1.5">
          <button id="slice-preview-btn" type="button" className="btn btn-sm" onClick={props.onPreview}>
            Preview
          </button>
          <button id="slice-submit-btn" type="submit" className="btn btn-sm btn-primary flex-1" disabled={props.busy}>
            <Scissors size={13} /> {props.busy ? "Slicing…" : "Slice trip pack"}
          </button>
        </div>
        <Message id="slice-status" text={props.status.text} error={props.status.error} />
      </form>
    </section>
  );
}

function SavedPacks(props: SlicerProps) {
  const [open, setOpen] = useState(true);

  return (
    <section aria-label="Saved packs" className="px-4 py-3.5">
      <SectionHeader
        title="Saved packs"
        count={props.packs?.length}
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
      />
      <div hidden={!open}>
        {props.packs === null ? (
          <p className="m-0 text-[12px] text-fg-3">Pack sharing is not enabled on this rig.</p>
        ) : props.packs.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-3">No packs yet. Slice a map view or GPX corridor above.</p>
        ) : (
          <ul id="sliced-pack-list" className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {props.packs.map(pack => {
              const manifest = new URL(pack.manifestUrl || `/packs/${encodeURIComponent(pack.id)}/manifest.json`, location.origin).href;
              return (
                <li key={pack.id} className="pack-item flex flex-col gap-1.5 py-2.5 first:pt-0.5 last:pb-0">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-[13px] font-medium leading-tight text-fg">{pack.name || pack.id}</strong>
                    {pack.signed && <Badge tone="ok">Signed</Badge>}
                  </div>
                  <p className="num m-0 text-[11.5px] text-fg-3">
                    {formatBytes(pack.bytes)} · {pack.placeCount} places · {formatBounds(pack.bounds)}
                  </p>
                  <CopyChip text={manifest} label={`Copy manifest URL for ${pack.name}`} className="copy-pack-url" />
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onShowPack(pack)}>Show box</button>
                    <button type="button" className="pack-qr-btn btn btn-sm btn-ghost" onClick={() => props.onShowPackQR(pack, manifest)}>
                      QR
                    </button>
                    <a className="pack-manifest-link btn btn-sm btn-ghost" href={manifest}>Manifest</a>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function Waypoints(props: WaypointProps) {
  const [open, setOpen] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const coordsRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (props.picked || props.picking) {
      setOpen(true);
      setFormOpen(true);
    }
    if (props.picked && coordsRef.current) {
      coordsRef.current.value = `${props.picked[0]}, ${props.picked[1]}`;
    }
  }, [props.picked, props.picking]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const created = await props.onCreate({
      name: String(data.get("name") ?? "").trim(),
      coords: String(data.get("coords") ?? ""),
      notes: String(data.get("notes") ?? "").trim(),
    });
    if (created) {
      form.reset();
      setFormOpen(false);
    }
  }

  const showForm = open && (formOpen || Boolean(props.picked) || props.picking);
  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleWaypoints = useMemo(() => {
    if (!props.waypoints) return null;
    if (!normalizedFilter) return props.waypoints;
    return props.waypoints.filter(wp =>
      `${wp.name} ${wp.notes ?? ""} ${wp.lat.toFixed(4)} ${wp.lon.toFixed(4)}`.toLowerCase().includes(normalizedFilter),
    );
  }, [props.waypoints, normalizedFilter]);

  return (
    <section aria-label="Saved waypoints" className="px-4 py-3.5">
      <SectionHeader
        title="Waypoints"
        count={props.waypoints?.length}
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
        action={props.waypoints !== null && (
          <button
            id="waypoint-new-toggle"
            type="button"
            aria-expanded={showForm}
            aria-controls="waypoint-form"
            onClick={() => {
              setOpen(true);
              setFormOpen(v => !v);
            }}
            className="btn btn-sm btn-ghost px-2 text-[12px]"
          >
            {showForm ? "Cancel" : "+ New"}
          </button>
        )}
      />

      {/* Keep #waypoint-form mounted in DOM for programmatic form submission while hiding behind + New until opened */}
      <form
        id="waypoint-form"
        hidden={!showForm}
        onSubmit={submit}
        noValidate
        className="mb-2.5 flex flex-col gap-2 rounded-[6px] border border-line bg-panel-2/60 p-2.5"
      >
        <input
          id="waypoint-name"
          name="name"
          className="field-input"
          placeholder="Name, e.g. Camp or trailhead"
          maxLength={120}
          autoComplete="off"
          aria-label="Waypoint name"
        />
        <div className="flex gap-1.5">
          <input
            id="waypoint-coords"
            ref={coordsRef}
            name="coords"
            className="field-input num"
            placeholder="lon, lat"
            autoComplete="off"
            aria-label="Waypoint longitude, latitude"
          />
          <button
            id="waypoint-pick-map"
            type="button"
            data-picking={String(props.picking)}
            className="btn btn-icon shrink-0 data-[picking=true]:border-accent data-[picking=true]:bg-accent data-[picking=true]:text-accent-fg"
            onClick={props.onPick}
            aria-label="Pick waypoint on map"
            title="Pick on map"
          >
            <MapPin size={14} />
          </button>
        </div>
        <input
          id="waypoint-notes"
          name="notes"
          className="field-input"
          placeholder="Note: clearance, water, signal…"
          maxLength={280}
          autoComplete="off"
          aria-label="Waypoint note"
        />
        <div className="flex items-center justify-end gap-1.5">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFormOpen(false)}>Cancel</button>
          <button id="waypoint-submit" type="submit" className="btn btn-sm btn-primary">Save waypoint</button>
        </div>
      </form>

      <div hidden={!open}>
        <Message id="waypoint-status" text={props.status.text} error={props.status.error} className="mb-1.5" />

        {props.waypoints && props.waypoints.length > 3 && (
          <div className="relative mb-2">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3" />
            <input
              id="waypoint-filter"
              type="search"
              value={filterQuery}
              onChange={event => setFilterQuery(event.currentTarget.value)}
              placeholder="Filter waypoints…"
              aria-label="Filter waypoints"
              className="field-input pl-7 pr-6 text-[12px]"
            />
            {filterQuery && (
              <button
                type="button"
                aria-label="Clear waypoint filter"
                onClick={() => setFilterQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-3 hover:text-fg"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {props.waypoints === null ? (
          <p className="m-0 text-[12px] text-fg-3">The waypoint store is not enabled on this rig.</p>
        ) : props.waypoints.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-3">No saved waypoints yet. Click + New to record a location.</p>
        ) : visibleWaypoints && visibleWaypoints.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-3">No waypoints match “{filterQuery}”.</p>
        ) : (
          <ul id="waypoint-list" className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {(visibleWaypoints ?? []).map(waypoint => (
              <li key={waypoint.id} className="waypoint-item group flex items-center gap-2 py-2 first:pt-0.5 last:pb-0">
                <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <button type="button" className="waypoint-fly min-w-0 flex-1 text-left" onClick={() => props.onFly(waypoint)}>
                  <span className="block truncate text-[13px] font-medium text-fg">{waypoint.name}</span>
                  <span className="block truncate text-[11.5px] text-fg-3">
                    <span className="num">{waypoint.lat.toFixed(4)}, {waypoint.lon.toFixed(4)}</span>
                    {waypoint.notes && ` · ${waypoint.notes}`}
                  </span>
                </button>
                <button type="button" className="btn btn-sm btn-ghost px-2" onClick={() => props.onRouteTo(waypoint)}>Route to</button>
                <button type="button" className="waypoint-delete btn btn-sm btn-ghost btn-icon" aria-label={`Delete ${waypoint.name}`} onClick={() => props.onDelete(waypoint)}>
                  <Trash size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function slugifyTrackFilename(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${cleaned || "talus-track"}.gpx`;
}

function downloadTrackGPX(track: Track) {
  const blob = new Blob([track.gpx], { type: "application/gpx+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = slugifyTrackFilename(track.name || track.id);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Tracks(props: TrackProps) {
  const [open, setOpen] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <section aria-label="GPX tracks" className="px-4 py-3.5">
      <SectionHeader
        title="GPX tracks"
        count={props.tracks?.length}
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
        action={(
          <label className="btn btn-sm btn-ghost cursor-pointer px-2 text-[12px]">
            <FileUp size={12.5} /> Open GPX
            <input
              id="gpx-file"
              ref={fileRef}
              type="file"
              accept=".gpx,application/gpx+xml"
              className="sr-only"
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) {
                  setOpen(true);
                  props.onFile(file);
                }
              }}
            />
          </label>
        )}
      />

      <div hidden={!open} className="flex flex-col gap-2">
        {(props.gpxName || props.gpxStatus.text || props.saveStatus.text) && (
          <div className="flex flex-col gap-2 rounded-[6px] border border-line bg-panel-2/60 p-2.5">
            {props.gpxName && (
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[12px] font-medium text-fg">{props.gpxName}</span>
                <div className="flex shrink-0 items-center gap-1">
                  <button id="gpx-focus" type="button" className="btn btn-sm btn-ghost" onClick={props.onFocus}>Show</button>
                  <button id="gpx-clear" type="button" className="btn btn-sm btn-ghost" onClick={props.onClear}>Clear</button>
                </div>
              </div>
            )}
            <Message id="gpx-status" text={props.gpxStatus.text} error={props.gpxStatus.error} className={cx(!props.gpxStatus.error && "font-medium text-fg")} />
            {props.gpxName && (
              <div id="track-save-box" className="flex gap-1.5">
                <input id="track-save-name" className="field-input" value={props.saveName} onChange={event => props.onSaveName(event.currentTarget.value)} aria-label="Track name on rig" />
                <button id="track-save-btn" type="button" className="btn btn-sm btn-primary shrink-0" onClick={props.onSave}>Save to rig</button>
              </div>
            )}
            <Message id="track-store-status" text={props.saveStatus.text} error={props.saveStatus.error} />
          </div>
        )}

        {props.tracks === null ? (
          <p className="m-0 text-[12px] text-fg-3">The track store is not enabled on this rig.</p>
        ) : props.tracks.length === 0 ? (
          <p className="m-0 text-[12px] text-fg-3">No GPX tracks saved on this rig yet.</p>
        ) : (
          <ul id="saved-track-list" className="m-0 flex list-none flex-col divide-y divide-line p-0">
            {props.tracks.map(track => (
              <li key={track.id} className="track-item flex items-center gap-2 py-2 first:pt-0.5 last:pb-0">
                <span className="h-[2.5px] w-3 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <button type="button" className="track-load-btn min-w-0 flex-1 text-left" onClick={() => props.onLoad(track)}>
                  <span className="block truncate text-[13px] font-medium text-fg">{track.name}</span>
                  <span className="num block truncate text-[11.5px] text-fg-3">{track.points} pts · {formatBounds(track.bounds)}</span>
                </button>
                <button
                  type="button"
                  className="track-download-btn btn btn-sm btn-ghost px-2"
                  aria-label={`Download ${track.name} GPX`}
                  onClick={() => downloadTrackGPX(track)}
                >
                  GPX
                </button>
                <button type="button" className="track-delete-btn btn btn-sm btn-ghost btn-icon" aria-label={`Delete ${track.name}`} onClick={() => props.onDelete(track)}>
                  <Trash size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
