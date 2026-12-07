import { ArrowLeftRight, Bike, Car, Crosshair, Footprints, Mountain, Route as RouteIcon, Scissors, Search, Truck, X } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type Bounds, type Capability, type Costing, type Pack, type RouteResponse, type SearchMatch } from "../lib/api";
import { elevationSparkline, formatDuration } from "../lib/geo";
import { Badge, cx, Message, Segmented } from "./ui";

export type PickMode = "" | "start" | "end" | "waypoint";

export function SearchOmnibox({ capability, packs, getViewBounds, onSelect, onRouteStop, onPin, routeOpen, onToggleRoute }: {
  capability: Capability | undefined;
  packs: Pack[] | null;
  getViewBounds(): Bounds | null;
  onSelect(match: SearchMatch): void;
  onRouteStop(stop: "start" | "end", match: SearchMatch): void;
  onPin(match: SearchMatch): void;
  routeOpen: boolean;
  onToggleRoute(): void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const [packID, setPackID] = useState("");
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

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Read the DOM value so programmatic fills (field tests, autofill) are honoured.
    const query = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    resetResults();
    if (!query) {
      setStatus({ text: "Enter a place name or category to search.", error: true });
      return;
    }
    const current = version.current;
    setStatus({ text: "Searching the local trip pack…", error: false });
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

  const placeholder = !selectedPack && capability?.available ? `Search ${capability.count ?? ""} offline places…`.replace("  ", " ") : "Search places…";
  return (
    <div className="float-panel overflow-hidden">
      <form id="search-form" role="search" onSubmit={submit} className="flex items-center gap-1 p-1.5" noValidate>
        <Search size={16} className="ml-1.5 shrink-0 text-fg-3" aria-hidden="true" />
        <input
          id="search-input"
          ref={inputRef}
          name="q"
          type="search"
          autoComplete="off"
          placeholder={placeholder}
          aria-label="Search offline places"
          className="h-8 min-w-0 flex-1 border-0 bg-transparent px-1.5 text-[13.5px] text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />
        {(results || status.text) && (
          <button id="search-clear" type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="Clear search" onClick={clear}>
            <X size={14} />
          </button>
        )}
        <button
          id="search-in-view"
          type="button"
          aria-pressed={inView}
          className={cx("btn btn-sm btn-ghost", inView && "text-accent")}
          title="Limit results to the current map view"
          onClick={() => setInView(!inView)}
        >
          <Crosshair size={14} /> <span className="sr-only">Within current view</span>
        </button>
        <span className="h-5 w-px bg-line" />
        <button
          id="route-toggle"
          type="button"
          aria-pressed={routeOpen}
          aria-label="Route planner"
          title="Route planner"
          className={cx("btn btn-sm btn-ghost", routeOpen && "bg-accent-soft text-accent")}
          onClick={onToggleRoute}
        >
          <RouteIcon size={14} />
        </button>
      </form>
      {regionalPacks.length > 0 && (
        <label className="flex items-center gap-2 border-t border-line px-3 py-1.5 text-[11.5px] text-fg-3">
          Search pack
          <select
            id="search-pack"
            value={selectedPack}
            className="min-w-0 flex-1 rounded border border-line bg-panel-solid px-1.5 py-0.5 text-fg"
            onChange={event => {
              setPackID(event.currentTarget.value);
              resetResults();
            }}
          >
            <option value="">Default trip pack</option>
            {regionalPacks.map(pack => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
          </select>
        </label>
      )}
      {(results || status.text) && (
        <div className="border-t border-line">
          <Message id="search-status" text={status.text} error={status.error} className="px-3 pt-2" />
          {results && results.length > 0 && (
            <ul id="search-results" className="m-0 max-h-[min(320px,45vh)] list-none overflow-y-auto p-1.5">
              {results.map((match, index) => (
                <li key={`${match.name}-${index}`} className="search-item group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-panel-2">
                  <button type="button" className="search-hit min-w-0 flex-1 text-left" onClick={() => onSelect(match)}>
                    <span className="block truncate text-[13px] font-semibold text-fg">{match.name}</span>
                    <span className="num block truncate text-[11px] text-fg-3">
                      {match.category || "place"} · {match.latitude.toFixed(4)}, {match.longitude.toFixed(4)}
                    </span>
                  </button>
                  <span className="flex shrink-0 gap-0.5 opacity-70 group-hover:opacity-100">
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

const COSTINGS: { value: Costing; label: string; icon: ReactNode }[] = [
  { value: "auto", label: "Auto", icon: <Car size={13} /> },
  { value: "overland_4x4", label: "4x4", icon: <Mountain size={13} /> },
  { value: "truck", label: "Truck", icon: <Truck size={13} /> },
  { value: "bicycle", label: "Bike", icon: <Bike size={13} /> },
  { value: "pedestrian", label: "Foot", icon: <Footprints size={13} /> },
];

export function RoutePanel(props: {
  costing: Costing;
  onCosting(costing: Costing): void;
  start: string;
  end: string;
  onStart(value: string): void;
  onEnd(value: string): void;
  pickMode: PickMode;
  onPick(mode: PickMode): void;
  onSubmit(start: string, end: string): void;
  onSwap(): void;
  onClear(): void;
  onSlice(): void;
  busy: boolean;
  status: { text: string; error: boolean };
  route: RouteResponse | null;
  disclaimer: string;
}) {
  const { route } = props;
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
      className="float-panel flex max-h-[calc(100vh-150px)] flex-col gap-2.5 overflow-y-auto p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">Offline route</span>
        <Segmented<Costing> id="route-costing" label="Costing profile" value={props.costing} onChange={props.onCosting} options={COSTINGS} compact />
      </div>
      {(["start", "end"] as const).map(stop => (
        <div key={stop} className="flex items-center gap-1.5">
          <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", stop === "start" ? "bg-[#1b6e44]" : "bg-[#a83820]")} aria-hidden="true" />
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
            className="btn btn-icon data-[picking=true]:border-accent data-[picking=true]:bg-accent data-[picking=true]:text-accent-fg"
            title={`Pick ${stop === "start" ? "start" : "destination"} on map`}
            aria-label={`Pick ${stop === "start" ? "start" : "destination"} on map`}
            onClick={() => props.onPick(props.pickMode === stop ? "" : stop)}
          >
            <Crosshair size={14} />
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1.5">
        <button id="route-submit" type="submit" className="btn btn-primary" disabled={props.busy}>Find route</button>
        <button id="route-swap" type="button" className="btn btn-icon" onClick={props.onSwap} title="Swap start and destination" aria-label="Swap start and destination">
          <ArrowLeftRight size={14} />
        </button>
        <button id="route-slice-shortcut" type="button" className="btn" onClick={props.onSlice} title="Slice a trip pack around this route">
          <Scissors size={13} /> Slice pack
        </button>
        {route && <button id="route-clear" type="button" className="btn btn-ghost ml-auto" onClick={props.onClear}>Clear</button>}
      </div>
      <Message id="route-status" text={props.status.text} error={props.status.error} />
      {route && (
        <div id="route-summary" className="flex flex-col gap-2 border-t border-line pt-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <p id="route-metrics" className="num m-0 text-[15px] font-semibold">
              {route.distanceKm.toFixed(1)} km <span className="text-fg-3">· {(route.distanceKm * 0.621371).toFixed(1)} mi</span>
            </p>
            <span className="num text-[12px] text-fg-2">~{formatDuration(route.durationSeconds)}</span>
          </div>
          <p id="route-profile-note" className="m-0 text-[11.5px] leading-snug text-fg-3">{route.profileNote}</p>
          <ElevationProfile route={route} />
          {route.coverageWarning && (
            <p id="route-coverage-warning" className="m-0 rounded-lg bg-danger-soft px-2.5 py-1.5 text-[11.5px] text-danger">{route.coverageWarning}</p>
          )}
          {route.maneuvers && route.maneuvers.length > 0 && (
            <ol id="route-maneuvers" className="m-0 flex max-h-40 list-decimal flex-col gap-1 overflow-y-auto pl-5 text-[12px] text-fg-2">
              {route.maneuvers.map((step, index) => (
                <li key={index}>{step.instruction} <span className="num text-fg-3">{step.distanceKm.toFixed(1)} km</span></li>
              ))}
            </ol>
          )}
        </div>
      )}
      <p id="route-disclaimer" className="m-0 text-[11px] leading-snug text-fg-3">
        <Badge tone="warn" className="mr-1 align-[1px]">MVUM</Badge>
        {props.disclaimer}
      </p>
    </form>
  );
}

function ElevationProfile({ route }: { route: RouteResponse }) {
  const profile = elevationSparkline(route.elevationProfile);
  if (!profile) return <div id="route-elevation" hidden />;
  const ft = (m: number) => Math.round(m * 3.28084).toLocaleString();
  return (
    <div id="route-elevation" className="rounded-lg border border-line bg-panel-2 px-2.5 pb-1.5 pt-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="eyebrow">Elevation</span>
        <span id="route-elevation-stats" className="num text-[11px] font-semibold text-fg-2">
          {Math.round(profile.minM)}–{Math.round(profile.maxM)} m · {ft(profile.minM)}–{ft(profile.maxM)} ft · +{Math.round(profile.gainM)} m
        </span>
      </div>
      <svg id="route-elevation-svg" viewBox="0 0 320 64" preserveAspectRatio="none" role="img" aria-label="Route elevation profile" className="block h-14 w-full">
        <path d={profile.area} className="fill-accent/20" />
        <path d={profile.line} className="fill-none stroke-accent" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
