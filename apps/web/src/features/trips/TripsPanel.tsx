import { useAtom } from "jotai";
import { ChevronDown, Download, Scissors, Search, X } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, APIError, readOperatorToken, type Bounds, type LngLat, type Pack, type Track, type Waypoint, type WaypointCategory, type WaypointPatch } from "@/lib/api";
import { operatorTokenAtom, unitsAtom } from "@/lib/atoms";
import { boundsMetrics, formatAreaKm2, formatBounds, formatBytes } from "@/lib/geo";
import type { GpxTelemetry } from "@/lib/gpx";
import { GpxTelemetrySummary } from "./GpxTelemetry";
import { LiquidSheet } from "@/components/liquid";
import {
  filterAndSortPacks,
  PACK_SORT_OPTIONS,
  packCountLabel,
  packDisplayName,
  packPlacesLabel,
  packTotals,
  type PackSort,
} from "./packList";
import { WaypointForm, WaypointListBody } from "./WaypointParts";
import type { WaypointCategoryFilter } from "./waypointFilter";
import {
  ConfirmDelete,
  deleteButtonOf,
  deleteFromForm,
  HIDE_WHILE_CONFIRMING,
  type DeleteOutcome,
} from "@/components/ui/ConfirmDelete";
import { Badge, CloseButton, CopyChip, cx, Message, SectionHeader, Segmented, Slider } from "@/components/ui/primitives";

export type SliceMode = "viewport" | "corridor" | "bbox";

const SLICE_MODE_OPTIONS: { value: SliceMode; label: string }[] = [
  { value: "viewport", label: "View" },
  { value: "corridor", label: "Corridor" },
  { value: "bbox", label: "Draw box" },
];
const BASE_ORIGIN = typeof location !== "undefined" ? location.origin : "http://talus.local";
const TRACK_SLUG_NON_ALNUM_RE = /[^a-z0-9]+/g;
const TRACK_SLUG_EDGE_DASH_RE = /^-+|-+$/g;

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
  filterQuery: string;
  filterCategory: WaypointCategoryFilter;
  onFilterQuery(next: string): void;
  onFilterCategory(next: WaypointCategoryFilter): void;
  onClearFilter(): void;
  picked: LngLat | null;
  picking: boolean;
  onPick(): void;
  onCancelPick?(): void;
  onCreate(input: { name: string; coords: string; notes: string; category?: WaypointCategory | "" }): Promise<boolean>;
  onUpdate?(waypoint: Waypoint, patch: WaypointPatch): Promise<boolean>;
  onFly(waypoint: Waypoint): void;
  onRouteTo(waypoint: Waypoint): void;
  onDelete(waypoint: Waypoint): Promise<DeleteOutcome>;
  status: { text: string; error: boolean };
}

export interface TrackProps {
  gpxName: string | null;
  gpxSaved: boolean;
  gpxStatus: { text: string; error: boolean };
  gpxTelemetry: GpxTelemetry | null;
  onFile(file: File): void;
  onFocus(): void;
  onClear(): void;
  saveName: string;
  onSaveName(name: string): void;
  onSave(): void;
  saveStatus: { text: string; error: boolean };
  tracks: Track[] | null;
  onLoad(track: Track): void;
  onDelete(track: Track): Promise<DeleteOutcome>;
}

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
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="m-0 text-[17px] font-bold tracking-[-0.02em] text-fg">Trips &amp; Packs</h2>
          <p className="m-0 truncate text-[12px] text-fg-3">Offline pack slices, saved pins, and GPX tracks.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <a
            id="trips-export-gpx"
            href={api.exportUserGpxURL}
            download="talus-export.gpx"
            className="btn btn-sm px-2.5 text-[12px]"
            title="Export all saved waypoints and GPX tracks as GPX 1.1"
          >
            <Download size={13} /> Export GPX
          </a>
          <CloseButton onClick={onClose} label="Close trips panel" />
        </div>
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

const Slicer = memo(function Slicer(props: SlicerProps) {
  const [open, setOpen] = useState(true);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    props.onSlice(String(new FormData(event.currentTarget).get("name") ?? "").trim());
  }

  const drawnMetrics = useMemo(
    () => (props.drawnBounds ? boundsMetrics(props.drawnBounds) : null),
    [props.drawnBounds],
  );
  const targetText = useMemo(
    () => (props.target ? formatBounds(props.target) : props.targetHint),
    [props.target, props.targetHint],
  );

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
            options={SLICE_MODE_OPTIONS}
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
          {targetText}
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
});

const SavedPacks = memo(function SavedPacks(props: SlicerProps) {
  const [operatorToken, setOperatorToken] = useAtom(operatorTokenAtom);
  const [open, setOpen] = useState(true);
  const [pendingTokenPack, setPendingTokenPack] = useState<Pack | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string>(() => readOperatorToken() || operatorToken);
  const [deleteStatus, setDeleteStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [filterQuery, setFilterQuery] = useState("");
  const [sort, setSort] = useState<PackSort>("recent");
  const [authorizing, setAuthorizing] = useState(false);
  const authorizingRef = useRef(false);
  const tokenInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pendingTokenPack) tokenInputRef.current?.focus();
  }, [pendingTokenPack]);

  // A copy, so that asking again for the same pack also moves the focus.
  const askForToken = (pack: Pack) => setPendingTokenPack({ ...pack });

  async function runDelete(pack: Pack, authToken = readOperatorToken() || operatorToken): Promise<DeleteOutcome> {
    if (!props.onDeletePack) return "failed";
    const trimmed = authToken.trim();
    if (!trimmed) {
      askForToken(pack);
      setDeleteStatus({ text: "Enter TALUS_OPERATOR_TOKEN to delete saved packs.", error: false });
      return "authorize";
    }
    setDeleteStatus({ text: "", error: false });
    try {
      const res = await props.onDeletePack(pack, trimmed);
      setPendingTokenPack(null);
      setDeleteStatus({ text: `Deleted “${pack.name || pack.id}” · freed ${formatBytes(res.freedBytes)}`, error: false });
      return "deleted";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not delete pack.";
      setDeleteStatus({ text: message, error: true });
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        askForToken(pack);
        return "authorize";
      }
      setPendingTokenPack(null);
      return "failed";
    }
  }

  async function submitTokenAndDelete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const tok = tokenDraft.trim();
    if (!tok || !pendingTokenPack || authorizingRef.current) return;
    setOperatorToken(tok);
    authorizingRef.current = true;
    setAuthorizing(true);
    await deleteFromForm([event.currentTarget], "pack", pendingTokenPack.id, () => runDelete(pendingTokenPack, tok));
    authorizingRef.current = false;
    setAuthorizing(false);
  }

  const runDeleteRef = useRef(runDelete);
  runDeleteRef.current = runDelete;
  const handleDeletePack = useCallback((pack: Pack) => runDeleteRef.current(pack), []);

  const packs = props.packs;
  const visiblePacks = useMemo(
    () => filterAndSortPacks(packs ?? [], filterQuery, sort),
    [packs, filterQuery, sort],
  );
  const totals = useMemo(() => packTotals(visiblePacks), [visiblePacks]);
  const hasFilter = filterQuery.trim().length > 0;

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
          <form id="trips-operator-token-form" onSubmit={event => void submitTokenAndDelete(event)} noValidate className="inset-group mb-2 flex flex-col gap-2 p-3">
            <span className="text-[12.5px] font-semibold text-fg [overflow-wrap:anywhere]">
              Operator token required to delete “{pendingTokenPack.name || pendingTokenPack.id}”
            </span>
            <div className="flex gap-1.5">
              <input
                id="trips-operator-token-input"
                ref={tokenInputRef}
                type="password"
                value={tokenDraft}
                onChange={event => setTokenDraft(event.currentTarget.value)}
                placeholder="TALUS_OPERATOR_TOKEN"
                autoComplete="off"
                aria-label="Operator bearer token for pack deletion"
                className="field-input num"
              />
              <button id="trips-operator-token-submit" type="submit" aria-disabled={authorizing} className="btn btn-sm btn-primary shrink-0">
                {authorizing ? "Deleting…" : "Authorize"}
              </button>
              <button
                type="button"
                aria-disabled={authorizing}
                className="btn btn-sm btn-subtle shrink-0"
                onClick={() => {
                  if (authorizingRef.current) return;
                  deleteButtonOf("pack", pendingTokenPack.id)?.focus();
                  setPendingTokenPack(null);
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
          <>
            {props.packs.length > 1 && (
              <div className="mb-2 flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Search
                    size={13}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3"
                  />
                  <input
                    id="pack-filter"
                    type="search"
                    value={filterQuery}
                    onChange={event => setFilterQuery(event.currentTarget.value)}
                    placeholder="Filter by name or id"
                    aria-label="Filter saved packs"
                    autoComplete="off"
                    className="field-input h-8 py-0 pl-8 pr-7 text-[12px]"
                  />
                  {filterQuery && (
                    <button
                      type="button"
                      aria-label="Clear pack filter"
                      onClick={() => setFilterQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-fg-3 transition-colors hover:text-fg"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="relative w-[7.5rem] shrink-0">
                  <select
                    id="pack-sort"
                    value={sort}
                    onChange={event => setSort(event.currentTarget.value as PackSort)}
                    aria-label="Sort saved packs"
                    className="field-input h-8 w-full appearance-none py-0 pl-2 pr-6 text-[12px]"
                  >
                    {PACK_SORT_OPTIONS.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <ChevronDown
                    size={12}
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-fg-3"
                  />
                </div>
              </div>
            )}
            <div
              id="saved-packs-summary"
              className="num mb-1.5 flex items-center justify-between gap-2 px-1 text-[11px] text-fg-3"
            >
              <span>
                {hasFilter ? `${visiblePacks.length} of ${packCountLabel(props.packs.length)}` : packCountLabel(props.packs.length)}
              </span>
              <span>{formatBytes(totals.bytes)} · {packPlacesLabel(totals.places)}</span>
            </div>
            {visiblePacks.length === 0 ? (
              <div id="pack-filter-empty" className="inset-group flex items-center justify-between gap-2 px-3.5 py-3 text-[12.5px] text-fg-3">
                <span className="min-w-0 truncate">No packs match “{filterQuery.trim()}”.</span>
                <button type="button" className="btn btn-sm shrink-0 px-2.5" onClick={() => setFilterQuery("")}>Clear</button>
              </div>
            ) : (
              <ul id="sliced-pack-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                {visiblePacks.map(pack => (
                  <SavedPackRow
                    key={pack.id}
                    pack={pack}
                    canDelete={Boolean(props.onDeletePack && pack.id !== "default")}
                    onShowPack={props.onShowPack}
                    onShowPackQR={props.onShowPackQR}
                    onDeletePack={handleDeletePack}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
});

const SavedPackRow = memo(function SavedPackRow({
  pack,
  canDelete,
  onShowPack,
  onShowPackQR,
  onDeletePack,
}: {
  pack: Pack;
  canDelete: boolean;
  onShowPack(pack: Pack): void;
  onShowPackQR(pack: Pack, manifestURL: string): void;
  onDeletePack(pack: Pack): Promise<DeleteOutcome>;
}) {
  const manifest = useMemo(
    () => new URL(pack.manifestUrl || `/packs/${encodeURIComponent(pack.id)}/manifest.json`, BASE_ORIGIN).href,
    [pack.id, pack.manifestUrl],
  );
  const boundsTitle = useMemo(() => formatBounds(pack.bounds), [pack.bounds]);
  const displayName = packDisplayName(pack);

  return (
    <li data-pack-id={pack.id} className="pack-item group/row flex flex-col gap-1.5 px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <strong className="truncate text-[13.5px] font-semibold leading-tight tracking-[-0.01em] text-fg">{displayName}</strong>
          {pack.signed && <Badge tone="ok">Verified</Badge>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" className={cx("btn btn-sm px-2.5 text-[11.5px]", HIDE_WHILE_CONFIRMING)} onClick={() => onShowPack(pack)}>Show</button>
          <button type="button" className={cx("pack-qr-btn btn btn-sm px-2 text-[11.5px]", HIDE_WHILE_CONFIRMING)} onClick={() => onShowPackQR(pack, manifest)}>
            QR
          </button>
          <a className={cx("pack-manifest-link btn btn-sm btn-ghost px-2 text-[11.5px]", HIDE_WHILE_CONFIRMING)} href={manifest}>Manifest</a>
          {canDelete && <ConfirmDelete kind="pack" id={pack.id} name={displayName} onDelete={() => onDeletePack(pack)} className="h-6 w-6" />}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="num m-0 min-w-0 truncate text-[11.5px] text-fg-3" title={boundsTitle}>
          {formatBytes(pack.bytes)} · {pack.placeCount.toLocaleString()} places
        </p>
        <CopyChip text={manifest} shortLabel="Copy URL" label={`Copy manifest URL for ${pack.name}`} className="copy-pack-url shrink-0" />
      </div>
    </li>
  );
});

const Waypoints = memo(function Waypoints(props: WaypointProps) {
  const [open, setOpen] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [category, setCategory] = useState<WaypointCategory | "">("");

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
      category,
    });
    if (created) {
      form.reset();
      setCategory("");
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
        category={category}
        onCategoryChange={setCategory}
        onPick={props.onPick}
        onSubmit={submit}
        onCancel={closeForm}
      />

      <div hidden={!isSectionOpen}>
        <Message id="waypoint-status" text={props.status.text} error={props.status.error} className="mb-1.5 px-1" />
        <WaypointListBody
          waypoints={props.waypoints}
          filterQuery={props.filterQuery}
          filterCategory={props.filterCategory}
          onFilterQuery={props.onFilterQuery}
          onFilterCategory={props.onFilterCategory}
          onClearFilter={props.onClearFilter}
          onFly={props.onFly}
          onRouteTo={props.onRouteTo}
          onUpdate={props.onUpdate}
          onDelete={props.onDelete}
        />
      </div>
    </section>
  );
});

export function slugifyTrackFilename(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(TRACK_SLUG_NON_ALNUM_RE, "-")
    .replace(TRACK_SLUG_EDGE_DASH_RE, "");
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

const Tracks = memo(function Tracks(props: TrackProps) {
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
});

const ActiveGpxCard = memo(function ActiveGpxCard(props: TrackProps) {
  const [units] = useAtom(unitsAtom);
  const statusMatchesTitle = Boolean(props.gpxName && !props.gpxStatus.error && props.gpxStatus.text === props.gpxName);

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
      {props.gpxName && props.gpxTelemetry && <GpxTelemetrySummary telemetry={props.gpxTelemetry} units={units} />}
      {props.gpxName && !props.gpxSaved && (
        <div id="track-save-box" className="flex gap-1.5">
          <input id="track-save-name" className="field-input" value={props.saveName} onChange={event => props.onSaveName(event.currentTarget.value)} aria-label="Track name on rig" />
          <button id="track-save-btn" type="button" className="btn btn-sm btn-primary shrink-0" onClick={props.onSave}>Save</button>
        </div>
      )}
      <Message id="track-store-status" text={props.saveStatus.text} error={props.saveStatus.error} />
    </div>
  );
});

const SavedTracksList = memo(function SavedTracksList({ tracks, onLoad, onDelete }: {
  tracks: Track[] | null;
  onLoad(track: Track): void;
  onDelete(track: Track): Promise<DeleteOutcome>;
}) {
  const [filterQuery, setFilterQuery] = useState("");
  const normalizedFilter = filterQuery.trim().toLowerCase();
  const visibleTracks = useMemo(() => {
    if (!tracks) return [];
    if (!normalizedFilter) return tracks;
    return tracks.filter(track =>
      track.name.toLowerCase().includes(normalizedFilter) || track.id.toLowerCase().includes(normalizedFilter),
    );
  }, [tracks, normalizedFilter]);

  if (tracks === null) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">The track store is not enabled on this rig.</p>;
  }
  if (tracks.length === 0) {
    return <p className="m-0 px-1 text-[12.5px] text-fg-3">No GPX tracks saved on this rig yet.</p>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      {tracks.length > 1 && (
        <div className="relative min-w-0">
          <Search
            size={13}
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-3"
          />
          <input
            id="track-filter"
            type="search"
            value={filterQuery}
            onChange={event => setFilterQuery(event.currentTarget.value)}
            placeholder="Filter saved tracks"
            aria-label="Filter saved tracks"
            autoComplete="off"
            className="field-input h-8 py-0 pl-8 pr-7 text-[12px]"
          />
          {filterQuery && (
            <button
              type="button"
              aria-label="Clear track filter"
              onClick={() => setFilterQuery("")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-fg-3 transition-colors hover:text-fg"
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}
      {normalizedFilter && (
        <div className="num flex items-center justify-between gap-2 px-1 text-[11px] text-fg-3">
          <span>{visibleTracks.length} of {tracks.length} tracks</span>
        </div>
      )}
      {visibleTracks.length === 0 ? (
        <div id="track-filter-empty" className="inset-group flex items-center justify-between gap-2 px-3.5 py-3 text-[12.5px] text-fg-3">
          <span className="min-w-0 truncate">No tracks match “{filterQuery.trim()}”.</span>
          <button type="button" className="btn btn-sm shrink-0 px-2.5" onClick={() => setFilterQuery("")}>Clear</button>
        </div>
      ) : (
        <ul id="saved-track-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
          {visibleTracks.map(track => (
            <SavedTrackRow key={track.id} track={track} onLoad={onLoad} onDelete={onDelete} />
          ))}
        </ul>
      )}
    </div>
  );
});

const SavedTrackRow = memo(function SavedTrackRow({ track, onLoad, onDelete }: {
  track: Track;
  onLoad(track: Track): void;
  onDelete(track: Track): Promise<DeleteOutcome>;
}) {
  const boundsLabel = useMemo(() => formatBounds(track.bounds), [track.bounds]);
  return (
    <li className="track-item group/row flex items-center gap-2.5 px-3.5 py-2.5">
      <span className="h-[3px] w-3.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
      <button type="button" className="track-load-btn min-w-0 flex-1 text-left" onClick={() => onLoad(track)}>
        <span className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{track.name}</span>
        <span className="num block truncate text-[11.5px] text-fg-3">{track.points} pts · {boundsLabel}</span>
      </button>
      <button
        type="button"
        className={cx("track-download-btn btn btn-sm px-2.5", HIDE_WHILE_CONFIRMING)}
        aria-label={`Download ${track.name} GPX`}
        onClick={() => downloadTrackGPX(track)}
      >
        GPX
      </button>
      <ConfirmDelete kind="track" id={track.id} name={track.name} onDelete={() => onDelete(track)} />
    </li>
  );
});
