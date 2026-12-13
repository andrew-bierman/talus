import { ArrowUpDown, Crosshair, Download, Navigation, Route as RouteIcon, Scissors, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { api, type Bounds, type Capability, type Costing, type Pack, type RouteResponse, type SearchMatch } from "@/lib/api";
import { elevationSparkline, formatDistance, formatDuration, shortRegionLabel, type QuickRegion, type Units } from "@/lib/geo";
import { CloseButton, cx, Message, Segmented } from "@/components/ui/primitives";

export type PickMode = "" | "start" | "end" | "waypoint";

const COSTINGS: { value: Costing; label: string }[] = [
  { value: "auto", label: "Road" },
  { value: "overland_4x4", label: "4×4" },
  { value: "truck", label: "Rig" },
  { value: "bicycle", label: "Bike" },
  { value: "pedestrian", label: "Hike" },
];

export function RegionQuickJump({ regions, activeRegionID, onSelect }: {
  regions: QuickRegion[];
  activeRegionID: string | null;
  onSelect(region: QuickRegion): void;
}) {
  if (regions.length === 0) return null;
  return (
    <nav id="region-switcher" aria-label="Installed regions" className="flex flex-wrap items-center gap-1">
      {regions.map(region => {
        const active = region.id === activeRegionID;
        return (
          <button
            key={region.id}
            type="button"
            data-region-jump={region.id}
            data-region-pack={region.packId}
            aria-pressed={active}
            onClick={() => onSelect(region)}
            className={cx(
              "region-jump-btn inline-flex h-7 shrink-0 items-center rounded-full px-3 text-[12px] font-medium transition-colors duration-150 ease-out",
              active
                ? "bg-accent font-semibold text-accent-fg shadow-xs"
                : "bg-panel-2 text-fg-2 hover:bg-panel-3 hover:text-fg",
            )}
          >
            {region.label}
          </button>
        );
      })}
    </nav>
  );
}

// Apple Maps floating capsule search omnibox (zero raw <select> chrome).
export function SearchOmnibox({
  capability,
  packs,
  packID,
  activeRegionLabel,
  onPackIDChange,
  inputRef: externalInputRef,
  getViewBounds,
  onSelect,
  onRouteStop,
  onPin,
  routeOpen,
  onToggleRoute,
}: {
  capability: Capability | undefined;
  packs: Pack[] | null;
  packID: string;
  activeRegionLabel?: string | null;
  onPackIDChange(packID: string): void;
  inputRef?: RefObject<HTMLInputElement | null>;
  getViewBounds(): Bounds | null;
  onSelect(match: SearchMatch): void;
  onRouteStop(stop: "start" | "end", match: SearchMatch): void;
  onPin(match: SearchMatch): void;
  routeOpen: boolean;
  onToggleRoute(): void;
}) {
  const fallbackRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? fallbackRef;
  const version = useRef(0);
  const [inView, setInView] = useState(false);
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<SearchMatch[] | null>(null);
  const [credit, setCredit] = useState<{ text: string; href: string } | null>(null);
  const [status, setStatus] = useState({ text: "", error: false });

  const regionalPacks = packs?.filter(pack => pack.id !== "default") ?? [];
  const selectedPack = regionalPacks.some(pack => pack.id === packID) ? packID : "";
  const activePackObj = regionalPacks.find(pack => pack.id === selectedPack) ?? null;

  function resetResults() {
    version.current++;
    setResults(null);
    setCredit(null);
    setStatus({ text: "", error: false });
  }

  useEffect(() => {
    resetResults();
  }, [selectedPack]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    resetResults();
    if (!query) {
      setStatus({ text: "Enter a place name, trail, or peak to search.", error: true });
      return;
    }
    const current = version.current;
    setStatus({ text: "Searching offline places…", error: false });
    const params = new URLSearchParams({ q: query, limit: "12" });
    if (selectedPack) params.set("pack", selectedPack);
    const bounds = inView ? getViewBounds() : null;
    if (bounds) params.set("bbox", bounds.join(","));
    try {
      const body = await api.search(params);
      if (current !== version.current) return;
      setResults(body.results);
      setCredit(body.attribution ? { text: `${body.attribution}${body.license ? ` · ${body.license}` : ""}`, href: body.source } : null);
      setStatus(body.results.length
        ? { text: `${body.count} match${body.count === 1 ? "" : "es"} for “${body.query}”`, error: false }
        : { text: `No offline matches for “${body.query}”.`, error: false });
    } catch (error) {
      if (current !== version.current) return;
      setResults(null);
      setStatus({ text: error instanceof Error ? error.message : "Place search is unavailable.", error: true });
    }
  }

  function clear() {
    if (inputRef.current) inputRef.current.value = "";
    resetResults();
  }

  const expanded = Boolean(results || status.text || (focused && regionalPacks.length > 0));
  const placeholder = activePackObj
    ? `Search ${shortRegionLabel(activePackObj.name)}…`
    : activeRegionLabel
      ? `Search ${activeRegionLabel}…`
      : capability?.available
        ? "Search offline places, trails…"
        : "Search places, trails, peaks…";

  return (
    <div className="flex flex-col gap-2">
      {/* Pure Apple Maps floating Liquid Glass capsule search bar */}
      <form
        id="search-form"
        role="search"
        onSubmit={submit}
        noValidate
        className="glass-capsule liquid-surface flex h-10 items-center gap-1.5 pl-3.5 pr-1.5"
      >
        <Search size={15.5} className="shrink-0 text-fg-3" aria-hidden="true" />
        <input
          id="search-input"
          ref={inputRef}
          name="q"
          type="search"
          autoComplete="off"
          placeholder={placeholder}
          aria-label="Search offline places"
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 160)}
          className="h-9 min-w-0 flex-1 border-0 bg-transparent px-1 text-[13.5px] tracking-[-0.01em] text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />

        {/* Accessible hidden <select> mirror for programmatic pack switching — zero raw OS select chrome */}
        {regionalPacks.length > 0 && (
          <select
            id="search-pack"
            aria-label="Active search pack"
            value={selectedPack}
            onChange={event => onPackIDChange(event.currentTarget.value)}
            className="sr-only"
            tabIndex={-1}
          >
            <option value="">Default trip pack</option>
            {regionalPacks.map(pack => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
          </select>
        )}

        {!(results || status.text) && (
          <kbd className="num hidden rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-fg-3 sm:inline-block" aria-hidden="true">/</kbd>
        )}
        {(results || status.text) && (
          <button
            id="search-clear"
            type="button"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-panel-2 text-fg-2 transition-colors hover:bg-panel-3 hover:text-fg"
            aria-label="Clear search"
            onClick={clear}
          >
            <X size={13} />
          </button>
        )}
        <button
          id="search-in-view"
          type="button"
          aria-pressed={inView}
          className={cx(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors",
            inView ? "bg-accent text-accent-fg" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
          )}
          title="Limit results to current map view"
          onClick={() => setInView(!inView)}
        >
          <Crosshair size={14} />
          <span className="sr-only">Within current view</span>
        </button>
        <button
          id="route-toggle"
          type="button"
          aria-pressed={routeOpen}
          aria-label="Directions and route planner"
          title="Directions"
          className={cx(
            "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors",
            routeOpen ? "bg-accent text-accent-fg" : "bg-panel-2 text-accent hover:bg-accent-soft",
          )}
          onClick={onToggleRoute}
        >
          <RouteIcon size={14} />
          <span className="sr-only">Directions</span>
        </button>
      </form>

      {/* Frosted Liquid Glass results & regional pack pill sheet — appears only when active */}
      {expanded && (
        <div className="float-panel liquid-surface overflow-hidden">
          {regionalPacks.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
              <span className="mr-1 text-[11.5px] font-medium text-fg-3">Index</span>
              <button
                type="button"
                aria-pressed={selectedPack === ""}
                onMouseDown={event => event.preventDefault()}
                onClick={() => onPackIDChange("")}
                className={cx(
                  "rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors",
                  selectedPack === "" ? "bg-accent text-accent-fg" : "bg-panel-2 text-fg-2 hover:text-fg",
                )}
              >
                Default
              </button>
              {regionalPacks.map(pack => {
                const active = selectedPack === pack.id;
                const shortName = pack.name.split(",")[0] || pack.name;
                return (
                  <button
                    key={pack.id}
                    type="button"
                    aria-pressed={active}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => onPackIDChange(pack.id)}
                    className={cx(
                      "rounded-full px-2.5 py-0.5 text-[11.5px] font-medium transition-colors",
                      active ? "bg-accent text-accent-fg" : "bg-panel-2 text-fg-2 hover:text-fg",
                    )}
                  >
                    {shortName}
                  </button>
                );
              })}
            </div>
          )}

          {status.text && (
            <Message id="search-status" text={status.text} error={status.error} className="px-3.5 py-2" />
          )}

          {results && results.length > 0 && (
            <ul id="search-results" className="m-0 max-h-72 list-none divide-y divide-line overflow-y-auto p-0">
              {results.map((match, index) => (
                <li key={`${index}-${match.name}-${match.longitude}-${match.latitude}`} className="flex items-center gap-2 px-3.5 py-2.5 transition-colors hover:bg-panel-2/60">
                  <button type="button" className="search-hit min-w-0 flex-1 text-left" onClick={() => onSelect(match)}>
                    <span className="block truncate text-[13.5px] font-semibold tracking-[-0.01em] text-fg">{match.name}</span>
                    <span className="block truncate text-[11.5px] text-fg-3">
                      {match.category || "place"} · <span className="num">{match.latitude.toFixed(4)}, {match.longitude.toFixed(4)}</span>
                      {!match.inBounds && " · outside map"}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <button type="button" className="btn btn-sm btn-subtle px-2 text-[11px]" onClick={() => onRouteStop("start", match)}>From</button>
                    <button type="button" className="btn btn-sm btn-ghost px-2 text-[11px]" onClick={() => onRouteStop("end", match)}>To</button>
                    <button type="button" className="btn btn-sm btn-subtle px-2 text-[11px]" title="Save as waypoint" onClick={() => onPin(match)}>Pin</button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {credit && (
            <a
              id="search-credit"
              href={credit.href}
              className="block truncate border-t border-line px-3.5 py-1.5 text-[11px] text-fg-3 hover:text-fg"
            >
              {credit.text}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function RoutePanel({
  costing,
  onCosting,
  units,
  start,
  end,
  onStart,
  onEnd,
  pickMode,
  onPick,
  onSubmit,
  onSwap,
  onClear,
  onExportGPX,
  onSlice,
  busy,
  status,
  route,
  disclaimer,
  onClose,
}: {
  costing: Costing;
  onCosting(costing: Costing): void;
  units: Units;
  start: string;
  end: string;
  onStart(value: string): void;
  onEnd(value: string): void;
  pickMode: PickMode;
  onPick(mode: PickMode): void;
  onSubmit(startText?: string, endText?: string): void;
  onSwap(): void;
  onClear(): void;
  onExportGPX(): string;
  onSlice(): void;
  busy: boolean;
  status: { text: string; error: boolean };
  route: RouteResponse | null;
  disclaimer: string;
  onClose?(): void;
}) {
  const [lastExportBytes, setLastExportBytes] = useState(0);
  useEffect(() => {
    setLastExportBytes(0);
  }, [route]);

  return (
    <form
      id="route-form"
      className="float-panel liquid-surface flex max-h-[calc(100vh-124px)] flex-col gap-3 overflow-y-auto p-4"
      noValidate
      onSubmit={event => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        const startText = String(formData.get("start") ?? start);
        const endText = String(formData.get("end") ?? end);
        onStart(startText);
        onEnd(endText);
        onSubmit(startText, endText);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold tracking-[-0.015em] text-fg">Directions</span>
        {onClose && <CloseButton onClick={onClose} label="Close directions" />}
      </div>

      <Segmented<Costing>
        id="route-costing"
        label="Costing profile"
        compact
        value={costing}
        onChange={onCosting}
        options={COSTINGS}
      />

      {/* Inset grouped start/end waypoints with inline swap */}
      <div className="flex items-center gap-2 rounded-[12px] bg-panel-2 p-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {(["start", "end"] as const).map((stop, idx) => (
            <div key={stop} className="contents">
              {idx > 0 && <div className="ml-3.5 h-[0.5px] bg-line" />}
              <div className="flex items-center gap-1.5">
                <span className={cx("h-2 w-2 shrink-0 rounded-full", stop === "start" ? "bg-ok" : "bg-danger")} aria-hidden="true" />
                <input
                  id={`route-${stop}`}
                  name={stop}
                  value={stop === "start" ? start : end}
                  onChange={event => (stop === "start" ? onStart : onEnd)(event.currentTarget.value)}
                  placeholder={stop === "start" ? "Start lon, lat" : "Destination lon, lat"}
                  autoComplete="off"
                  aria-label={stop === "start" ? "Route start (longitude, latitude)" : "Route destination (longitude, latitude)"}
                  className="num h-7 min-w-0 flex-1 border-0 bg-transparent px-1 text-[12.5px] text-fg outline-none placeholder:text-fg-3"
                />
                <button
                  id={`route-pick-${stop}`}
                  type="button"
                  data-picking={String(pickMode === stop)}
                  aria-label={`Pick ${stop === "start" ? "start" : "destination"} on map`}
                  title={`Pick ${stop === "start" ? "start" : "destination"} on map`}
                  onClick={() => onPick(pickMode === stop ? "" : stop)}
                  className={cx(
                    "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors",
                    pickMode === stop ? "bg-accent text-accent-fg" : "text-fg-3 hover:bg-panel-3 hover:text-fg",
                  )}
                >
                  <Crosshair size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>

        <button
          id="route-swap"
          type="button"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-panel-solid text-fg-2 shadow-2xs transition-colors hover:text-fg"
          onClick={onSwap}
          aria-label="Swap start and destination"
          title="Swap start and destination"
        >
          <ArrowUpDown size={14} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button id="route-submit" type="submit" className="btn btn-sm btn-primary flex-1" disabled={busy}>
          <Navigation size={13} />
          {busy ? "Routing…" : "Go"}
        </button>
        <button id="route-slice-shortcut" type="button" className="btn btn-sm" onClick={onSlice} title="Slice a trip pack around this route">
          <Scissors size={13} /> Pack
        </button>
        {route && (
          <>
            <button
              id="route-export-gpx"
              type="button"
              data-exported-bytes={String(lastExportBytes)}
              className="btn btn-sm"
              onClick={() => {
                const xml = onExportGPX();
                setLastExportBytes(xml.length);
              }}
              title="Download route as GPX 1.1"
            >
              <Download size={13} /> GPX
            </button>
            <button id="route-clear" type="button" className="btn btn-sm btn-subtle" onClick={onClear}>
              Clear
            </button>
          </>
        )}
      </div>

      <Message id="route-status" text={status.text} error={status.error} />

      {route && (
        <div id="route-summary" className="flex flex-col gap-2 border-t border-line pt-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <p id="route-metrics" className="num m-0 text-[15px] font-bold tracking-[-0.015em] text-fg">
              {units === "imperial" ? (
                <>
                  {(route.distanceKm * 0.621371).toFixed(1)} mi <span className="text-[12px] font-normal text-fg-3">· {route.distanceKm.toFixed(1)} km</span>
                </>
              ) : (
                <>
                  {route.distanceKm.toFixed(1)} km <span className="text-[12px] font-normal text-fg-3">· {(route.distanceKm * 0.621371).toFixed(1)} mi</span>
                </>
              )}
            </p>
            <span className="num text-[12.5px] font-medium text-fg-2">~{formatDuration(route.durationSeconds)}</span>
          </div>

          {route.profileNote && <p id="route-profile-note" className="m-0 text-[11.5px] text-fg-2">{route.profileNote}</p>}
          <ElevationProfile route={route} units={units} />
          {route.coverageWarning && (
            <p id="route-coverage-warning" className="m-0 rounded-[10px] bg-danger-soft px-3 py-1.5 text-[11.5px] text-danger-fg">
              {route.coverageWarning}
            </p>
          )}
          {!route.withinMapBounds && !route.coverageWarning && (
            <p id="route-coverage" className="m-0 text-[11.5px] font-medium text-warn-fg">
              Part of this route leaves the installed basemap bounds.
            </p>
          )}
          {route.maneuvers && route.maneuvers.length > 0 && (
            <ol id="route-maneuvers" className="m-0 max-h-36 list-decimal space-y-1 overflow-y-auto pl-5 text-[12px] text-fg-2">
              {route.maneuvers.map((step, index) => (
                <li key={index}>
                  {step.instruction}{" "}
                  <span className="num text-fg-3">{formatDistance(step.distanceKm, units)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <p id="route-disclaimer" className="m-0 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
        {disclaimer}
      </p>
    </form>
  );
}

function ElevationProfile({ route, units }: { route: RouteResponse; units: Units }) {
  const profile = elevationSparkline(route.elevationProfile);
  if (!profile) return <div id="route-elevation" hidden />;
  const ft = (m: number) => Math.round(m * 3.28084).toLocaleString();
  const gainFt = Math.round(profile.gainM * 3.28084).toLocaleString();
  const gainM = Math.round(profile.gainM);
  return (
    <div id="route-elevation" className="rounded-[12px] bg-panel-2 p-2.5">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-fg-2">Elevation</span>
        <span id="route-elevation-stats" className="num text-[11px] text-fg-2">
          {units === "imperial"
            ? `${ft(profile.minM)}–${ft(profile.maxM)} ft · +${gainFt} ft (+${gainM} m)`
            : `${Math.round(profile.minM)}–${Math.round(profile.maxM)} m · +${gainM} m (${ft(profile.minM)}–${ft(profile.maxM)} ft)`}
        </span>
      </div>
      <svg id="route-elevation-svg" viewBox="0 0 320 64" preserveAspectRatio="none" role="img" aria-label="Route elevation profile" className="block h-13 w-full">
        <path d={profile.area} className="fill-accent/14" />
        <path d={profile.line} className="fill-none stroke-accent" strokeWidth={1.9} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
