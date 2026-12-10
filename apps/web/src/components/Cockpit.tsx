import { Crosshair, Route as RouteIcon, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { api, type Bounds, type Capability, type Costing, type Pack, type RouteResponse, type SearchMatch } from "../lib/api";
import { elevationSparkline, formatDistance, formatDuration, type QuickRegion, type Units } from "../lib/geo";
import { cx, Message, Segmented } from "./ui";

export type PickMode = "" | "start" | "end" | "waypoint";

export function RegionQuickJump({ regions, activeRegionID, onSelect }: {
  regions: QuickRegion[];
  activeRegionID: string | null;
  onSelect(region: QuickRegion): void;
}) {
  if (regions.length === 0) return null;
  return (
    <nav id="region-switcher" aria-label="Installed regions" className="float-panel pointer-events-auto inline-flex max-w-full items-center gap-0.5 overflow-x-auto p-1">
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
              "region-jump-btn h-7 shrink-0 rounded-[5px] px-2.5 text-[12px] font-medium transition-colors",
              active ? "bg-accent text-accent-fg font-semibold" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
            )}
          >
            {region.label}
          </button>
        );
      })}
    </nav>
  );
}

export function SearchOmnibox({
  capability,
  packs,
  packID,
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
  const [results, setResults] = useState<SearchMatch[] | null>(null);
  const [credit, setCredit] = useState<{ text: string; href: string } | null>(null);
  const [status, setStatus] = useState({ text: "", error: false });

  const regionalPacks = packs?.filter(pack => pack.id !== "default") ?? [];
  const selectedPack = regionalPacks.some(pack => pack.id === packID) ? packID : "";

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
      setStatus({ text: "Enter a place name or category to search.", error: true });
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

  const placeholder = !selectedPack && capability?.available ? `Search ${capability.count ?? ""} places…`.replace("  ", " ") : "Search places…";
  return (
    <div className="float-panel overflow-hidden">
      <form id="search-form" role="search" onSubmit={submit} className="flex items-center gap-1 px-2 py-1" noValidate>
        <Search size={15} className="ml-1 shrink-0 text-fg-3" aria-hidden="true" />
        <input
          id="search-input"
          ref={inputRef}
          name="q"
          type="search"
          autoComplete="off"
          placeholder={placeholder}
          aria-label="Search offline places"
          className="h-8 min-w-0 flex-1 border-0 bg-transparent px-1.5 text-[13px] text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />
        {!(results || status.text) && (
          <kbd className="num hidden rounded border border-line bg-panel-2 px-1.5 py-0.5 text-[10px] text-fg-3 sm:inline-block" aria-hidden="true">/</kbd>
        )}
        {(results || status.text) && (
          <button id="search-clear" type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Clear search" onClick={clear}>
            <X size={13} />
          </button>
        )}
        <button
          id="search-in-view"
          type="button"
          aria-pressed={inView}
          className={cx("btn btn-sm btn-ghost btn-icon", inView && "text-accent")}
          title="Limit results to current map view"
          onClick={() => setInView(!inView)}
        >
          <Crosshair size={14} /> <span className="sr-only">Within current view</span>
        </button>
        <span className="h-4 w-px bg-line" />
        <button
          id="route-toggle"
          type="button"
          aria-pressed={routeOpen}
          aria-label="Route planner"
          title="Route planner"
          className={cx("btn btn-sm btn-ghost px-2 max-sm:px-1.5", routeOpen && "bg-accent-soft text-accent")}
          onClick={onToggleRoute}
        >
          <RouteIcon size={14} />
          <span className="text-[11.5px] max-sm:hidden">Route</span>
        </button>
      </form>
      {regionalPacks.length > 0 && (
        <label className="flex items-center gap-2 border-t border-line px-3 py-1.5 text-[11.5px] text-fg-3">
          <span>Pack</span>
          <select
            id="search-pack"
            value={selectedPack}
            className="min-w-0 flex-1 rounded-[5px] border border-line bg-panel-solid px-1.5 py-0.5 text-[11.5px] text-fg"
            onChange={event => onPackIDChange(event.currentTarget.value)}
          >
            <option value="">Default trip pack</option>
            {regionalPacks.map(pack => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
          </select>
        </label>
      )}
      {(results || status.text) && (
        <div className="border-t border-line">
          <Message id="search-status" text={status.text} error={status.error} className="px-3 py-1.5" />
          {results && results.length > 0 && (
            <ul id="search-results" className="m-0 max-h-[min(300px,42vh)] list-none divide-y divide-line overflow-y-auto px-2 pb-1">
              {results.map((match, index) => (
                <li key={`${match.name}-${index}`} className="search-item group flex items-center gap-2 py-1.5">
                  <button type="button" className="search-hit min-w-0 flex-1 text-left" onClick={() => onSelect(match)}>
                    <span className="block truncate text-[12.5px] font-semibold text-fg">{match.name}</span>
                    <span className="num block truncate text-[11px] text-fg-3">
                      {match.category || "place"} · {match.latitude.toFixed(4)}, {match.longitude.toFixed(4)}
                    </span>
                  </button>
                  <span className="flex shrink-0 gap-0.5 opacity-75 group-hover:opacity-100">
                    <button type="button" className="btn btn-sm btn-ghost px-1.5" onClick={() => onRouteStop("start", match)}>Start</button>
                    <button type="button" className="btn btn-sm btn-ghost px-1.5" onClick={() => onRouteStop("end", match)}>End</button>
                    <button type="button" className="btn btn-sm btn-ghost px-1.5" onClick={() => onPin(match)} title="Save as waypoint">Pin</button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {credit && (
            <a id="search-credit" href={credit.href} className="block border-t border-line px-3 py-1.5 text-[11px] text-fg-3 hover:text-fg">
              {credit.text}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

const COSTINGS: { value: Costing; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "overland_4x4", label: "4x4" },
  { value: "truck", label: "Truck" },
  { value: "bicycle", label: "Bike" },
  { value: "pedestrian", label: "Foot" },
];

export function RoutePanel(props: {
  costing: Costing;
  onCosting(costing: Costing): void;
  units: Units;
  start: string;
  end: string;
  onStart(value: string): void;
  onEnd(value: string): void;
  pickMode: PickMode;
  onPick(mode: PickMode): void;
  onSubmit(start: string, end: string): void;
  onSwap(): void;
  onClear(): void;
  onExportGPX(): string;
  onSlice(): void;
  busy: boolean;
  status: { text: string; error: boolean };
  route: RouteResponse | null;
  disclaimer: string;
}) {
  const { route, units } = props;
  const [lastExportBytes, setLastExportBytes] = useState(0);

  return (
    <form
      id="route-form"
      noValidate
      onSubmit={event => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        const startText = String(formData.get("start") ?? props.start);
        const endText = String(formData.get("end") ?? props.end);
        props.onStart(startText);
        props.onEnd(endText);
        props.onSubmit(startText, endText);
      }}
      className="float-panel flex max-h-[calc(100vh-148px)] flex-col gap-2.5 overflow-y-auto p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-fg">Route</span>
        <Segmented<Costing> id="route-costing" label="Costing profile" value={props.costing} onChange={props.onCosting} options={COSTINGS} compact />
      </div>

      <div className="flex flex-col gap-1.5">
        {(["start", "end"] as const).map(stop => (
          <div key={stop} className="flex items-center gap-1.5">
            <span className={cx("h-2 w-2 shrink-0 rounded-full", stop === "start" ? "bg-ok" : "bg-danger")} aria-hidden="true" />
            <input
              id={`route-${stop}`}
              name={stop}
              className="field-input num"
              value={stop === "start" ? props.start : props.end}
              onChange={event => (stop === "start" ? props.onStart : props.onEnd)(event.currentTarget.value)}
              placeholder={stop === "start" ? "Start · lon, lat" : "Destination · lon, lat"}
              aria-label={stop === "start" ? "Route start (longitude, latitude)" : "Route destination (longitude, latitude)"}
              autoComplete="off"
            />
            <button
              id={`route-pick-${stop}`}
              type="button"
              data-picking={String(props.pickMode === stop)}
              className="btn btn-icon shrink-0 data-[picking=true]:border-accent data-[picking=true]:bg-accent data-[picking=true]:text-accent-fg"
              title={`Pick ${stop === "start" ? "start" : "destination"} on map`}
              aria-label={`Pick ${stop === "start" ? "start" : "destination"} on map`}
              onClick={() => props.onPick(props.pickMode === stop ? "" : stop)}
            >
              <Crosshair size={13} />
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button id="route-submit" type="submit" className="btn btn-primary" disabled={props.busy}>
          {props.busy ? "Routing…" : "Find route"}
        </button>
        <button id="route-swap" type="button" className="btn" onClick={props.onSwap} title="Swap start and destination">
          ⇅ Swap
        </button>
        <button id="route-slice-shortcut" type="button" className="btn" onClick={props.onSlice} title="Slice a trip pack around this route">
          Slice pack
        </button>
        {route && (
          <>
            <button
              id="route-export-gpx"
              type="button"
              data-exported-bytes={String(lastExportBytes)}
              className="btn"
              onClick={() => {
                const xml = props.onExportGPX();
                setLastExportBytes(xml.length);
              }}
            >
              Export GPX
            </button>
            <button id="route-clear" type="button" className="btn btn-ghost ml-auto" onClick={props.onClear}>
              Clear
            </button>
          </>
        )}
      </div>

      <Message id="route-status" text={props.status.text} error={props.status.error} />

      {route && (
        <div id="route-summary" className="flex flex-col gap-2 border-t border-line pt-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <p id="route-metrics" className="num m-0 text-[14.5px] font-semibold text-fg">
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
            <span className="num text-[12px] text-fg-2">~{formatDuration(route.durationSeconds)}</span>
          </div>
          <p id="route-profile-note" className="m-0 text-[11.5px] leading-snug text-fg-3">{route.profileNote}</p>
          <ElevationProfile route={route} units={units} />
          {route.coverageWarning && (
            <p id="route-coverage-warning" className="m-0 rounded-[6px] bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger">{route.coverageWarning}</p>
          )}
          {route.maneuvers && route.maneuvers.length > 0 && (
            <ol id="route-maneuvers" className="m-0 flex max-h-36 list-decimal flex-col gap-1 overflow-y-auto pl-5 text-[12px] text-fg-2">
              {route.maneuvers.map((step, index) => (
                <li key={index}>{step.instruction} <span className="num text-fg-3">{formatDistance(step.distanceKm, units)}</span></li>
              ))}
            </ol>
          )}
        </div>
      )}

      <p id="route-disclaimer" className="m-0 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
        {props.disclaimer}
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
    <div id="route-elevation" className="border-t border-line pt-2">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-fg-2">Elevation</span>
        <span id="route-elevation-stats" className="num text-[11px] text-fg-2">
          {units === "imperial"
            ? `${ft(profile.minM)}–${ft(profile.maxM)} ft · +${gainFt} ft (+${gainM} m)`
            : `${Math.round(profile.minM)}–${Math.round(profile.maxM)} m · +${gainM} m (${ft(profile.minM)}–${ft(profile.maxM)} ft)`}
        </span>
      </div>
      <svg id="route-elevation-svg" viewBox="0 0 320 60" preserveAspectRatio="none" role="img" aria-label="Route elevation profile" className="block h-13 w-full">
        <path d={profile.area} className="fill-accent/12" />
        <path d={profile.line} className="fill-none stroke-accent" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
