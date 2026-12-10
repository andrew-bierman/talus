import { Download, Eye, FileUp, MapPin, Package, QrCode, Scissors, SquareDashedMousePointer, Trash, X } from "lucide-react";
import { useEffect, useRef, type FormEvent } from "react";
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
    <aside id="panel-trips" aria-label="Trips and packs" className="absolute inset-y-0 left-0 z-20 flex w-full flex-col border-r border-line bg-panel-solid shadow-float sm:w-[400px]">
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <h2 className="m-0 text-[15px] font-semibold">Trips &amp; packs</h2>
          <p className="m-0 text-[12px] text-fg-3">Slice offline packs, save waypoints and GPX tracks.</p>
        </div>
        <CloseButton onClick={onClose} label="Close trips panel" />
      </header>
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-4 py-4">
        <Slicer {...slicer} />
        <Waypoints {...waypoints} />
        <Tracks {...tracks} />
      </div>
    </aside>
  );
}

function Slicer(props: SlicerProps) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    props.onSlice(String(new FormData(event.currentTarget).get("name") ?? "").trim());
  }
  const drawnMetrics = props.drawnBounds ? boundsMetrics(props.drawnBounds) : null;
  return (
    <section aria-labelledby="slicer-heading">
      <SectionHeader title="Trip pack slicer" />
      <h3 id="slicer-heading" className="sr-only">Trip pack slicer</h3>
      <form id="pack-slice-form" onSubmit={submit} noValidate className="flex flex-col gap-2.5 rounded-xl border border-line p-3">
        <input id="slice-name" name="name" className="field-input" placeholder="Pack name, e.g. Alpine Loop weekend" maxLength={80} autoComplete="off" aria-label="Pack name" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-fg-2">Coverage</span>
          <Segmented<SliceMode>
            id="slice-mode"
            label="Slice coverage source"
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
          <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-panel-2 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span id="slice-bbox-area" className="num text-[11.5px] font-semibold text-fg">
                {drawnMetrics
                  ? `${formatAreaKm2(drawnMetrics.areaKm2)} · ${drawnMetrics.widthKm.toFixed(1)} × ${drawnMetrics.heightKm.toFixed(1)} km`
                  : props.drawingBBox
                    ? "Drag rectangle on map…"
                    : "No box drawn yet"}
              </span>
              <div className="flex items-center gap-1">
                <button
                  id="slice-draw-btn"
                  type="button"
                  data-drawing={String(props.drawingBBox)}
                  className={cx("btn btn-sm", props.drawingBBox && "border-accent bg-accent text-accent-fg")}
                  onClick={props.onToggleDraw}
                >
                  <SquareDashedMousePointer size={12} />
                  {props.drawingBBox ? "Drawing…" : props.drawnBounds ? "Redraw" : "Draw"}
                </button>
                {props.drawnBounds && (
                  <button id="slice-clear-box-btn" type="button" className="btn btn-sm btn-ghost" onClick={props.onClearDraw} title="Clear drawn box">
                    <X size={12} /> Clear
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        <p id="slice-bounds-readout" className="num m-0 text-[11.5px] text-fg-3">
          {props.target ? formatBounds(props.target) : props.targetHint}
        </p>
        <div className="flex gap-1.5">
          <button id="slice-preview-btn" type="button" className="btn" onClick={props.onPreview}>
            <Eye size={13} /> Preview
          </button>
          <button id="slice-submit-btn" type="submit" className="btn btn-primary flex-1" disabled={props.busy}>
            <Scissors size={13} /> {props.busy ? "Slicing…" : "Slice trip pack"}
          </button>
        </div>
        <Message id="slice-status" text={props.status.text} error={props.status.error} />
      </form>
      <SectionHeader title="Downloadable packs" count={props.packs?.length} />
      {props.packs === null ? (
        <p className="m-0 text-[12px] text-fg-3">Pack sharing is not enabled on this rig.</p>
      ) : props.packs.length === 0 ? (
        <p className="m-0 text-[12px] text-fg-3">No packs yet. Slice one above.</p>
      ) : (
        <ul id="sliced-pack-list" className="m-0 flex list-none flex-col gap-2 p-0">
          {props.packs.map(pack => {
            const manifest = new URL(pack.manifestUrl || `/packs/${encodeURIComponent(pack.id)}/manifest.json`, location.origin).href;
            return (
              <li key={pack.id} className="pack-item flex flex-col gap-1.5 rounded-xl border border-line p-3">
                <div className="flex items-start justify-between gap-2">
                  <strong className="text-[13px] font-semibold leading-tight">{pack.name || pack.id}</strong>
                  {pack.signed && <Badge tone="ok">Signed</Badge>}
                </div>
                <p className="num m-0 text-[11.5px] text-fg-3">
                  <Package size={11} className="mr-1 inline align-[-1px]" />
                  {formatBytes(pack.bytes)} · {pack.placeCount} places · {formatBounds(pack.bounds)}
                </p>
                <CopyChip text={manifest} label={`Copy manifest URL for ${pack.name}`} className="copy-pack-url" />
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className="btn btn-sm" onClick={() => props.onShowPack(pack)}><Eye size={12} /> Show box</button>
                  <button type="button" className="pack-qr-btn btn btn-sm" onClick={() => props.onShowPackQR(pack, manifest)}>
                    <QrCode size={12} /> QR
                  </button>
                  <a className="pack-manifest-link btn btn-sm btn-ghost" href={manifest}><Download size={12} /> Manifest</a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Waypoints(props: WaypointProps) {
  const coordsRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.picked && coordsRef.current) coordsRef.current.value = `${props.picked[0]}, ${props.picked[1]}`;
  }, [props.picked]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const created = await props.onCreate({
      name: String(data.get("name") ?? "").trim(),
      coords: String(data.get("coords") ?? ""),
      notes: String(data.get("notes") ?? "").trim(),
    });
    if (created) form.reset();
  }

  return (
    <section aria-label="Saved waypoints">
      <SectionHeader title="Waypoints" count={props.waypoints?.length} />
      <form id="waypoint-form" onSubmit={submit} noValidate className="mb-2 flex flex-col gap-2 rounded-xl border border-line p-3">
        <input id="waypoint-name" name="name" className="field-input" placeholder="Name, e.g. Camp or gate" maxLength={120} autoComplete="off" aria-label="Waypoint name" />
        <div className="flex gap-1.5">
          <input id="waypoint-coords" ref={coordsRef} name="coords" className="field-input num" placeholder="lon, lat" autoComplete="off" aria-label="Waypoint longitude, latitude" />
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
        <input id="waypoint-notes" name="notes" className="field-input" placeholder="Note: clearance, water, signal…" maxLength={280} autoComplete="off" aria-label="Waypoint note" />
        <button id="waypoint-submit" type="submit" className="btn btn-primary self-start">Save waypoint</button>
        <Message id="waypoint-status" text={props.status.text} error={props.status.error} />
      </form>
      {props.waypoints === null ? (
        <p className="m-0 text-[12px] text-fg-3">The waypoint store is not enabled on this rig.</p>
      ) : (
        <ul id="waypoint-list" className="m-0 flex list-none flex-col p-0">
          {props.waypoints.map(waypoint => (
            <li key={waypoint.id} className="waypoint-item group flex items-center gap-2 border-b border-line py-2 last:border-b-0">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-[#d68d18]" aria-hidden="true" />
              <button type="button" className="waypoint-fly min-w-0 flex-1 text-left" onClick={() => props.onFly(waypoint)}>
                <span className="block truncate text-[13px] font-semibold">{waypoint.name}</span>
                <span className="block truncate text-[11.5px] text-fg-3">
                  <span className="num">{waypoint.lat.toFixed(4)}, {waypoint.lon.toFixed(4)}</span>
                  {waypoint.notes && ` · ${waypoint.notes}`}
                </span>
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => props.onRouteTo(waypoint)}>Route to</button>
              <button type="button" className="waypoint-delete btn btn-sm btn-ghost btn-icon" aria-label={`Delete ${waypoint.name}`} onClick={() => props.onDelete(waypoint)}>
                <Trash size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Tracks(props: TrackProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <section aria-label="GPX tracks">
      <SectionHeader title="GPX tracks" count={props.tracks?.length} />
      <div className="mb-2 flex flex-col gap-2 rounded-xl border border-line p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="btn cursor-pointer">
            <FileUp size={13} /> Open GPX file
            <input
              id="gpx-file"
              ref={fileRef}
              type="file"
              accept=".gpx,application/gpx+xml"
              className="sr-only"
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) props.onFile(file);
              }}
            />
          </label>
          {props.gpxName && (
            <>
              <button id="gpx-focus" type="button" className="btn btn-ghost" onClick={props.onFocus}>Show</button>
              <button id="gpx-clear" type="button" className="btn btn-ghost" onClick={props.onClear}>Clear</button>
            </>
          )}
        </div>
        <Message id="gpx-status" text={props.gpxStatus.text} error={props.gpxStatus.error} className={cx(!props.gpxStatus.error && "font-semibold text-fg")} />
        {props.gpxName && (
          <div id="track-save-box" className="flex gap-1.5">
            <input id="track-save-name" className="field-input" value={props.saveName} onChange={event => props.onSaveName(event.currentTarget.value)} aria-label="Track name on rig" />
            <button id="track-save-btn" type="button" className="btn shrink-0" onClick={props.onSave}>Save to rig</button>
          </div>
        )}
        <Message id="track-store-status" text={props.saveStatus.text} error={props.saveStatus.error} />
      </div>
      {props.tracks === null ? (
        <p className="m-0 text-[12px] text-fg-3">The track store is not enabled on this rig.</p>
      ) : (
        <ul id="saved-track-list" className="m-0 flex list-none flex-col p-0">
          {props.tracks.map(track => (
            <li key={track.id} className="track-item flex items-center gap-2 border-b border-line py-2 last:border-b-0">
              <span className="h-[3px] w-3 shrink-0 rounded bg-[#792a70]" aria-hidden="true" />
              <button type="button" className="track-load-btn min-w-0 flex-1 text-left" onClick={() => props.onLoad(track)}>
                <span className="block truncate text-[13px] font-semibold">{track.name}</span>
                <span className="num block truncate text-[11.5px] text-fg-3">{track.points} pts · {formatBounds(track.bounds)}</span>
              </button>
              <button type="button" className="track-delete-btn btn btn-sm btn-ghost btn-icon" aria-label={`Delete ${track.name}`} onClick={() => props.onDelete(track)}>
                <Trash size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
