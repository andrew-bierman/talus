import { useAtom } from "jotai";
import { Download, MapPin, Scissors, Search, Trash, X } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { APIError, readOperatorToken, type Bounds, type LngLat, type Pack, type Track, type Waypoint } from "@/lib/api";
import { operatorTokenAtom } from "@/lib/atoms";
import { boundsMetrics, formatAreaKm2, formatBounds, formatBytes } from "@/lib/geo";
import { LiquidSheet } from "@/components/liquid";
import { Badge, CloseButton, CopyChip, cx, Message, SectionHeader, Segmented, Slider } from "@/components/ui/primitives";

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
  onDeletePack?(pack: Pack, token: string): Promise<{ deleted: string | boolean; freedBytes: number }>;
}

export interface WaypointProps {
  waypoints: Waypoint[] | null;
  picked: LngLat | null;
  picking: boolean;
  onPick(): void;
  onCancelPick?(): void;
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

// Floating Liquid Glass sheet on desktop; Vaul draggable bottom sheet on mobile.
export function TripsPanel({ onClose, slicer, waypoints, tracks }: {
  onClose(): void;
  slicer: SlicerProps;
  waypoints: WaypointProps;
  tracks: TrackProps;
}) {
  return (
    <LiquidSheet
      id="panel-trips"
      open={true}
      onOpenChange={next => {
        if (!next) onClose();
      }}
      title="Trips and packs"
      description="Trip packs, waypoints, and GPX tracks"
      snapPoints={[0.58, 0.9]}
      defaultSnap={0.58}
      desktopClassName="absolute bottom-16 left-4 top-3.5 z-30 flex w-[min(392px,calc(100vw-32px))] flex-col overflow-hidden rounded-[20px] lg:bottom-4 lg:top-16 xl:top-3.5"
      mobileClassName="pb-6"
    >
      <header className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <h2 className="m-0 text-[17px] font-bold tracking-[-0.02em] text-fg">Trips &amp; Packs</h2>
          <p className="m-0 text-[12px] text-fg-3">Offline pack slices, saved pins, and GPX tracks.</p>
        </div>
        <CloseButton onClick={onClose} label="Close trips panel" />
      </header>
      <div className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 py-3">
        <Slicer {...slicer} />
        <SavedPacks {...slicer} />
        <Waypoints {...waypoints} />
        <Tracks {...tracks} />
      </div>
    </LiquidSheet>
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
    <section aria-labelledby="slicer-heading">
      <SectionHeader
        title="Pack Slicer"
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
      />
      <h3 id="slicer-heading" className="sr-only">Pack slicer</h3>
      <form id="pack-slice-form" hidden={!open} onSubmit={submit} noValidate className="inset-group flex flex-col gap-2 p-3">
        <input
          id="slice-name"
          name="name"
          className="field-input"
          placeholder="Pack name, e.g. Alpine Loop weekend"
          maxLength={80}
          autoComplete="off"
          aria-label="Pack name"
        />
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-[12.5px] font-medium text-fg-2">Source</span>
          <Segmented<SliceMode>
            id="slice-mode"
            label="Slice coverage source"
            compact
            mobileGrid
            value={props.mode}
            onChange={props.onMode}
            options={[
              { value: "viewport", label: "View" },
              { value: "corridor", label: "Corridor" },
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
          <div className="flex items-center justify-between gap-2 rounded-[10px] bg-panel-2 px-3 py-2">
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
                className={cx("btn btn-sm", props.drawingBBox && "btn-primary")}
                onClick={props.onToggleDraw}
              >
                {props.drawingBBox ? "Drawing…" : props.drawnBounds ? "Redraw" : "Draw"}
              </button>
              {props.drawnBounds && (
                <button id="slice-clear-box-btn" type="button" className="btn btn-sm btn-subtle" onClick={props.onClearDraw} title="Clear drawn box">
                  Clear
                </button>
              )}
            </div>
          </div>
        )}
        <p id="slice-bounds-readout" className="num m-0 text-[11px] text-fg-3">
          {props.target ? formatBounds(props.target) : props.targetHint}
        </p>
        <div className="flex gap-2">
          <button id="slice-preview-btn" type="button" className="btn btn-sm" onClick={props.onPreview}>
            Preview
          </button>
          <button id="slice-submit-btn" type="submit" className="btn btn-sm btn-primary flex-1" disabled={props.busy}>
            <Scissors size={13} /> {props.busy ? "Slicing…" : "Slice Pack"}
          </button>
        </div>
        <Message id="slice-status" text={props.status.text} error={props.status.error} />
      </form>
    </section>
  );
}

function SavedPacks(props: SlicerProps) {
  const [operatorToken, setOperatorToken] = useAtom(operatorTokenAtom);
  const [open, setOpen] = useState(true);
  const [confirmPackID, setConfirmPackID] = useState<string | null>(null);
  const [deletingPackID, setDeletingPackID] = useState<string | null>(null);
  const [pendingTokenPack, setPendingTokenPack] = useState<Pack | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string>(() => readOperatorToken() || operatorToken);
  const [deleteStatus, setDeleteStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });

  async function runDelete(pack: Pack, authToken = readOperatorToken() || operatorToken) {
    if (!props.onDeletePack) return;
    const trimmed = authToken.trim();
    if (!trimmed) {
      setPendingTokenPack(pack);
      setDeleteStatus({ text: "Enter TALUS_OPERATOR_TOKEN to delete saved packs.", error: false });
      return;
    }
    setDeletingPackID(pack.id);
    setDeleteStatus({ text: "", error: false });
    try {
      const res = await props.onDeletePack(pack, trimmed);
      setConfirmPackID(null);
      setPendingTokenPack(null);
      setDeleteStatus({ text: `Deleted “${pack.name || pack.id}” · freed ${formatBytes(res.freedBytes)}`, error: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not delete pack.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        setPendingTokenPack(pack);
        setDeleteStatus({ text: message, error: true });
      } else {
        setConfirmPackID(null);
        setDeleteStatus({ text: message, error: true });
      }
    } finally {
      setDeletingPackID(cur => (cur === pack.id ? null : cur));
    }
  }

  function submitTokenAndDelete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const tok = tokenDraft.trim();
    if (!tok || !pendingTokenPack) return;
    setOperatorToken(tok);
    void runDelete(pendingTokenPack, tok);
  }

  return (
    <section aria-label="Saved packs">
      <SectionHeader
        title="Saved Packs"
        count={props.packs?.length}
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
      />
      <div hidden={!open}>
        {pendingTokenPack && (
          <form id="trips-operator-token-form" onSubmit={submitTokenAndDelete} noValidate className="inset-group mb-2 flex flex-col gap-2 p-3">
            <span className="text-[12.5px] font-semibold text-fg">Operator Token Required</span>
            <div className="flex gap-1.5">
              <input
                id="trips-operator-token-input"
                type="password"
                value={tokenDraft}
                onChange={event => setTokenDraft(event.currentTarget.value)}
                placeholder="TALUS_OPERATOR_TOKEN"
                autoComplete="off"
                aria-label="Operator bearer token for pack deletion"
                className="field-input num"
              />
              <button id="trips-operator-token-submit" type="submit" className="btn btn-sm btn-primary shrink-0">
                Authorize
              </button>
              <button
                type="button"
                className="btn btn-sm btn-subtle shrink-0"
                onClick={() => {
                  setPendingTokenPack(null);
                  setConfirmPackID(null);
                  setDeleteStatus({ text: "", error: false });
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        <Message id="pack-delete-status" text={deleteStatus.text} error={deleteStatus.error} className="mb-1.5 px-1" />
        {props.packs === null ? (
          <p className="m-0 px-1 text-[12.5px] text-fg-3">Pack sharing is not enabled on this rig.</p>
        ) : props.packs.length === 0 ? (
          <p className="m-0 px-1 text-[12.5px] text-fg-3">No packs yet. Slice a map view or GPX corridor above.</p>
        ) : (
          <ul id="sliced-pack-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
            {props.packs.map(pack => (
              <SavedPackRow
                key={pack.id}
                pack={pack}
                canDelete={Boolean(props.onDeletePack && pack.id !== "default")}
                confirming={confirmPackID === pack.id}
                deleting={deletingPackID === pack.id}
                onShow={() => props.onShowPack(pack)}
                onShowQR={manifest => props.onShowPackQR(pack, manifest)}
                onStartDelete={() => {
                  setConfirmPackID(pack.id);
                  setDeleteStatus({ text: "", error: false });
                }}
                onConfirmDelete={() => void runDelete(pack)}
                onCancelDelete={() => setConfirmPackID(null)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function SavedPackRow({
  pack,
  canDelete,
  confirming,
  deleting,
  onShow,
  onShowQR,
  onStartDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  pack: Pack;
  canDelete: boolean;
  confirming: boolean;
  deleting: boolean;
  onShow(): void;
  onShowQR(manifestURL: string): void;
  onStartDelete(): void;
  onConfirmDelete(): void;
  onCancelDelete(): void;
}) {
  const baseOrigin = typeof location !== "undefined" ? location.origin : "http://talus.local";
  const manifest = new URL(pack.manifestUrl || `/packs/${encodeURIComponent(pack.id)}/manifest.json`, baseOrigin).href;
  const displayName = pack.name || pack.id;

  return (
    <li data-pack-id={pack.id} className="pack-item flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <strong className="truncate text-[13.5px] font-semibold leading-tight tracking-[-0.01em] text-fg">{displayName}</strong>
          {pack.signed && <Badge tone="ok">Verified</Badge>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className="btn btn-sm px-2.5 text-[11.5px]" onClick={onShow}>Show</button>
          <button type="button" className="pack-qr-btn btn btn-sm px-2 text-[11.5px]" onClick={() => onShowQR(manifest)}>
            QR
          </button>
          <a className="pack-manifest-link btn btn-sm btn-ghost px-2 text-[11.5px]" href={manifest}>Manifest</a>
          {canDelete && !confirming && (
            <button
              type="button"
              data-delete-pack={pack.id}
              aria-label={`Delete ${displayName}`}
              title="Delete saved pack"
              onClick={onStartDelete}
              className="pack-delete-btn btn btn-sm btn-subtle btn-icon h-6 w-6 text-fg-3 hover:text-danger-fg"
            >
              <Trash size={12.5} />
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="num m-0 min-w-0 truncate text-[11.5px] text-fg-3" title={formatBounds(pack.bounds)}>
          {formatBytes(pack.bytes)} · {pack.placeCount.toLocaleString()} places
        </p>
        {canDelete && confirming ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-confirm-delete-pack={pack.id}
              disabled={deleting}
              onClick={onConfirmDelete}
              className="pack-delete-confirm btn btn-sm bg-danger-badge px-2.5 text-[11.5px] font-semibold text-white hover:brightness-105"
            >
              {deleting ? "Deleting…" : "Confirm Delete"}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={onCancelDelete}
              className="btn btn-sm btn-subtle px-2 text-[11.5px]"
            >
              Cancel
            </button>
          </div>
        ) : (
          <CopyChip text={manifest} shortLabel="Copy URL" label={`Copy manifest URL for ${pack.name}`} className="copy-pack-url shrink-0" />
        )}
      </div>
    </li>
  );
}

function Waypoints(props: WaypointProps) {
  const [open, setOpen] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");

  const hasMapPick = Boolean(props.picked) || props.picking;
  const isSectionOpen = open || hasMapPick;
  const showForm = isSectionOpen && (formOpen || hasMapPick);
  const pickedCoordsText = props.picked ? `${props.picked[0]}, ${props.picked[1]}` : "";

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

  function closeForm() {
    setFormOpen(false);
    props.onCancelPick?.();
  }

  function toggleNewForm() {
    if (showForm) {
      closeForm();
    } else {
      setOpen(true);
      setFormOpen(true);
    }
  }

  return (
    <section aria-label="Saved waypoints">
      <SectionHeader
        title="Waypoints"
        count={props.waypoints?.length}
        open={isSectionOpen}
        onToggle={() => {
          if (isSectionOpen && hasMapPick) props.onCancelPick?.();
          setOpen(!isSectionOpen);
        }}
        className={isSectionOpen ? "mb-2" : "mb-0"}
        action={props.waypoints !== null && (
          <button
            id="waypoint-new-toggle"
            type="button"
            aria-expanded={showForm}
            aria-controls="waypoint-form"
            onClick={toggleNewForm}
            className="btn btn-sm btn-ghost px-2.5 text-[12px]"
          >
            {showForm ? "Cancel" : "+ New"}
          </button>
        )}
      />

      <WaypointForm
        hidden={!showForm}
        pickedCoordsText={pickedCoordsText}
        picking={props.picking}
        onPick={props.onPick}
        onSubmit={submit}
        onCancel={closeForm}
      />

      <div hidden={!isSectionOpen}>
        <Message id="waypoint-status" text={props.status.text} error={props.status.error} className="mb-1.5 px-1" />
        <WaypointListBody
          waypoints={props.waypoints}
          filterQuery={filterQuery}
          onFilterQuery={setFilterQuery}
          onFly={props.onFly}
          onRouteTo={props.onRouteTo}
          onDelete={props.onDelete}
        />
      </div>
    </section>
  );
}

function WaypointForm({
  hidden,
  pickedCoordsText,
  picking,
  onPick,
  onSubmit,
  onCancel,
}: {
  hidden: boolean;
  pickedCoordsText: string;
  picking: boolean;
  onPick(): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onCancel(): void;
}) {
  return (
    <form
      id="waypoint-form"
      hidden={hidden}
      onSubmit={onSubmit}
      noValidate
      className="inset-group mb-2.5 flex flex-col gap-2 p-3"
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
          key={pickedCoordsText}
          name="coords"
          defaultValue={pickedCoordsText}
          className="field-input num"
          placeholder="lon, lat"
          autoComplete="off"
          aria-label="Waypoint longitude, latitude"
        />
        <button
          id="waypoint-pick-map"
          type="button"
          data-picking={String(picking)}
          className={cx("btn btn-icon shrink-0", picking && "btn-primary")}
          onClick={onPick}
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
        <button type="button" className="btn btn-sm btn-subtle" onClick={onCancel}>Cancel</button>
        <button id="waypoint-submit" type="submit" className="btn btn-sm btn-primary">Save Pin</button>
      </div>
    </form>
  );
}

function WaypointListBody({
  waypoints,
  filterQuery,
  onFilterQuery,
  onFly,
  onRouteTo,
  onDelete,
}: {
  waypoints: Waypoint[] | null;
  filterQuery: string;
  onFilterQuery(next: string): void;
  onFly(waypoint: Waypoint): void;
  onRouteTo(waypoint: Waypoint): void;
  onDelete(waypoint: Waypoint): void;
}) {
  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleWaypoints = useMemo(() => {
    if (!waypoints) return null;
    if (!normalizedFilter) return waypoints;
    return waypoints.filter(wp =>
      `${wp.name} ${wp.notes ?? ""} ${wp.lat.toFixed(4)} ${wp.lon.toFixed(4)}`.toLowerCase().includes(normalizedFilter),
    );
  }, [waypoints, normalizedFilter]);

  if (waypoints === null) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">The waypoint store is not enabled on this rig.</p>;
  }
  if (waypoints.length === 0) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">No saved pins yet. Tap + New to record a location.</p>;
  }

  return (
    <>
      {waypoints.length > 3 && (
        <div className="relative mb-2">
          <Search size={13.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
          <input
            id="waypoint-filter"
            type="search"
            value={filterQuery}
            onChange={event => onFilterQuery(event.currentTarget.value)}
            placeholder="Filter waypoints…"
            aria-label="Filter waypoints"
            className="field-input rounded-full pl-8 pr-7 text-[12.5px]"
          />
          {filterQuery && (
            <button
              type="button"
              aria-label="Clear waypoint filter"
              onClick={() => onFilterQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-fg-3 hover:text-fg"
            >
              <X size={12.5} />
            </button>
          )}
        </div>
      )}

      {visibleWaypoints && visibleWaypoints.length === 0 ? (
        <p className="m-0 px-1 text-[12.5px] text-fg-3">No waypoints match “{filterQuery}”.</p>
      ) : (
        <ul id="waypoint-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
          {(visibleWaypoints ?? []).map(waypoint => (
            <li key={waypoint.id} className="waypoint-item group flex items-center gap-2.5 px-3.5 py-2.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-warn" aria-hidden="true" />
              <button type="button" className="waypoint-fly min-w-0 flex-1 text-left" onClick={() => onFly(waypoint)}>
                <span className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{waypoint.name}</span>
                <span className="block truncate text-[11.5px] text-fg-3">
                  <span className="num">{waypoint.lat.toFixed(4)}, {waypoint.lon.toFixed(4)}</span>
                  {waypoint.notes && ` · ${waypoint.notes}`}
                </span>
              </button>
              <button type="button" className="btn btn-sm btn-ghost px-2.5" onClick={() => onRouteTo(waypoint)}>Go</button>
              <button type="button" className="waypoint-delete btn btn-sm btn-subtle btn-icon text-fg-3 hover:text-danger" aria-label={`Delete ${waypoint.name}`} onClick={() => onDelete(waypoint)}>
                <Trash size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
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
  const showActiveCard = Boolean(props.gpxName || props.gpxStatus.text || props.saveStatus.text);

  return (
    <section aria-label="GPX tracks">
      <SectionHeader
        title="GPX Tracks"
        count={props.tracks?.length}
        open={open}
        onToggle={() => setOpen(v => !v)}
        className={open ? "mb-2" : "mb-0"}
        action={(
          <label className="btn btn-sm btn-ghost cursor-pointer px-2.5 text-[12px]">
            <Download size={13} className="rotate-180" /> Import GPX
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
        {showActiveCard && <ActiveGpxCard {...props} />}
        <SavedTracksList tracks={props.tracks} onLoad={props.onLoad} onDelete={props.onDelete} />
      </div>
    </section>
  );
}

function ActiveGpxCard(props: TrackProps) {
  const statusMatchesTitle = Boolean(props.gpxName && !props.gpxStatus.error && props.gpxStatus.text === props.gpxName);
  const alreadySaved = Boolean(props.gpxName && props.tracks?.some(track => track.name === props.gpxName));

  return (
    <div className="inset-group flex flex-col gap-2 px-3.5 py-2.5">
      {props.gpxName && (
        <div className="flex items-center justify-between gap-2">
          {statusMatchesTitle ? (
            <Message id="gpx-status" text={props.gpxStatus.text} error={false} className="truncate text-[13px] font-semibold text-fg" />
          ) : (
            <span className="truncate text-[13px] font-semibold text-fg">{props.gpxName}</span>
          )}
          <div className="flex shrink-0 items-center gap-1">
            <button id="gpx-focus" type="button" className="btn btn-sm btn-ghost px-2.5" onClick={props.onFocus}>Show</button>
            <button id="gpx-clear" type="button" className="btn btn-sm btn-subtle px-2.5" onClick={props.onClear}>Clear</button>
          </div>
        </div>
      )}
      {!statusMatchesTitle && (
        <Message id="gpx-status" text={props.gpxStatus.text} error={props.gpxStatus.error} className={cx(!props.gpxStatus.error && "font-medium text-fg")} />
      )}
      {props.gpxName && !alreadySaved && (
        <div id="track-save-box" className="flex gap-1.5">
          <input id="track-save-name" className="field-input" value={props.saveName} onChange={event => props.onSaveName(event.currentTarget.value)} aria-label="Track name on rig" />
          <button id="track-save-btn" type="button" className="btn btn-sm btn-primary shrink-0" onClick={props.onSave}>Save</button>
        </div>
      )}
      <Message id="track-store-status" text={props.saveStatus.text} error={props.saveStatus.error} />
    </div>
  );
}

function SavedTracksList({ tracks, onLoad, onDelete }: {
  tracks: Track[] | null;
  onLoad(track: Track): void;
  onDelete(track: Track): void;
}) {
  if (tracks === null) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">The track store is not enabled on this rig.</p>;
  }
  if (tracks.length === 0) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">No GPX tracks saved on this rig yet.</p>;
  }
  return (
    <ul id="saved-track-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
      {tracks.map(track => (
        <li key={track.id} className="track-item flex items-center gap-2.5 px-3.5 py-2.5">
          <span className="h-[3px] w-3.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          <button type="button" className="track-load-btn min-w-0 flex-1 text-left" onClick={() => onLoad(track)}>
            <span className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{track.name}</span>
            <span className="num block truncate text-[11.5px] text-fg-3">{track.points} pts · {formatBounds(track.bounds)}</span>
          </button>
          <button
            type="button"
            className="track-download-btn btn btn-sm px-2.5"
            aria-label={`Download ${track.name} GPX`}
            onClick={() => downloadTrackGPX(track)}
          >
            GPX
          </button>
          <button type="button" className="track-delete-btn btn btn-sm btn-subtle btn-icon text-fg-3 hover:text-danger" aria-label={`Delete ${track.name}`} onClick={() => onDelete(track)}>
            <Trash size={13} />
          </button>
        </li>
      ))}
    </ul>
  );
}
