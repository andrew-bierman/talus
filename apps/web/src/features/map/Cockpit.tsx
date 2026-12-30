import { ArrowLeftRight, Crosshair, Download, Navigation, Route as RouteIcon, Scissors, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import { api, type Bounds, type Capability, type Costing, type LngLat, type Pack, type RouteResponse, type SearchMatch, type SearchResponse } from "@/lib/api";
import { shortRegionLabel, type QuickRegion, type Units } from "@/lib/geo";
import { keyManeuvers, RouteComparisonSection, RouteStopsList, RouteSummaryBlock, type PickMode, type RouteStopDraft } from "./RouteBuilderParts";
import { ROUTE_COSTING_OPTIONS } from "./routeCompare";
import {
  buildSearchParams,
  highlightMatchSegments,
  LIVE_SEARCH_DEBOUNCE_MS,
  nextSearchSelection,
  SearchResponseCache,
  shouldTriggerLiveSearch,
} from "./searchModel";
import { CloseButton, cx, Message, Segmented } from "@/components/ui/primitives";
import { useReturnFocus } from "@/lib/a11y";

export { type PickMode, type RouteStopDraft };

const COSTINGS = ROUTE_COSTING_OPTIONS;

const EMPTY_STATUS = { text: "", error: false };

interface KeyedSearchMatch {
  key: string;
  match: SearchMatch;
}

interface ScopedSearchState {
  pack: string;
  query: string;
  results: KeyedSearchMatch[] | null;
  credit: { text: string; href: string } | null;
  status: { text: string; error: boolean };
}

function keySearchMatches(matches: SearchMatch[]): KeyedSearchMatch[] {
  const counts = new Map<string, number>();
  return matches.map(match => {
    const base = `${match.name}|${match.category}|${match.longitude.toFixed(6)}|${match.latitude.toFixed(6)}`;
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return { key: next === 1 ? base : `${base}#${next}`, match };
  });
}

function searchPlaceholder(activePack: Pack | null, activeRegionLabel: string | null | undefined, capability: Capability | undefined): string {
  if (activePack) return `Search ${shortRegionLabel(activePack.name)}…`;
  if (activeRegionLabel) return `Search ${activeRegionLabel}…`;
  return capability?.available ? "Search offline places, trails…" : "Search places, trails, peaks…";
}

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
  onPin(match: SearchMatch): Promise<{ text: string; error: boolean }>;
  routeOpen: boolean;
  onToggleRoute(): void;
}) {
  const fallbackRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? fallbackRef;
  const version = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<SearchResponseCache | null>(null);
  const [inView, setInView] = useState(false);
  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const regionalPacks = useMemo(() => packs?.filter(pack => pack.id !== "default") ?? [], [packs]);
  const selectedPack = regionalPacks.some(pack => pack.id === packID) ? packID : "";
  const activePackObj = regionalPacks.find(pack => pack.id === selectedPack) ?? null;

  const [state, setState] = useState<ScopedSearchState>({
    pack: selectedPack,
    query: "",
    results: null,
    credit: null,
    status: EMPTY_STATUS,
  });

  useEffect(() => () => {
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    abortRef.current?.abort();
  }, []);

  const results = state.pack === selectedPack ? state.results : null;
  const matchedQuery = state.pack === selectedPack ? state.query : "";
  const credit = state.pack === selectedPack ? state.credit : null;
  const status = state.pack === selectedPack ? state.status : EMPTY_STATUS;
  const hasOutput = Boolean(results || status.text);
  const safeActiveIndex = results && activeIndex >= 0 && activeIndex < results.length ? activeIndex : -1;

  function getCache(): SearchResponseCache {
    if (!cacheRef.current) cacheRef.current = new SearchResponseCache();
    return cacheRef.current;
  }

  function cancelPending() {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }

  function resetResults(nextStatus = EMPTY_STATUS) {
    cancelPending();
    version.current++;
    setActiveIndex(-1);
    setState({ pack: selectedPack, query: "", results: null, credit: null, status: nextStatus });
  }

  function applySearchBody(targetPack: string, body: SearchResponse) {
    const nextCredit = body.attribution
      ? { text: `${body.attribution}${body.license ? ` · ${body.license}` : ""}`, href: body.source }
      : null;
    const nextStatus = body.results.length
      ? { text: `${body.count} match${body.count === 1 ? "" : "es"} for “${body.query}”`, error: false }
      : { text: `No offline matches for “${body.query}”.`, error: false };
    setActiveIndex(-1);
    setState({
      pack: targetPack,
      query: body.query,
      results: keySearchMatches(body.results),
      credit: nextCredit,
      status: nextStatus,
    });
  }

  async function executeSearch(
    rawQuery: string,
    options: { targetPack: string; useViewBounds: boolean; allowCache: boolean; keepPrevious?: boolean },
  ) {
    const query = rawQuery.trim();
    if (!query) return;
    cancelPending();
    const bounds = options.useViewBounds ? getViewBounds() : null;
    const params = buildSearchParams(query, options.targetPack, bounds);
    const cacheKey = params.toString();

    if (options.allowCache) {
      const cached = getCache().get(cacheKey);
      if (cached) {
        version.current++;
        applySearchBody(options.targetPack, cached);
        return;
      }
    }

    const current = ++version.current;
    const controller = new AbortController();
    abortRef.current = controller;
    if (!options.keepPrevious) {
      setActiveIndex(-1);
      setState({
        pack: options.targetPack,
        query,
        results: null,
        credit: null,
        status: { text: "Searching offline places…", error: false },
      });
    }

    try {
      const body = await api.search(params, controller.signal);
      if (current !== version.current) return;
      getCache().set(cacheKey, body);
      applySearchBody(options.targetPack, body);
    } catch (error) {
      if (current !== version.current) return;
      if (error instanceof Error && error.name === "AbortError") return;
      setActiveIndex(-1);
      setState({
        pack: options.targetPack,
        query,
        results: null,
        credit: null,
        status: { text: error instanceof Error ? error.message : "Place search is unavailable.", error: true },
      });
    }
  }

  function handleQueryChange(nextValue: string) {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    const trimmed = nextValue.trim();
    if (!trimmed) {
      resetResults();
      return;
    }
    if (!shouldTriggerLiveSearch(trimmed)) return;
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void executeSearch(trimmed, {
        targetPack: selectedPack,
        useViewBounds: inView,
        allowCache: true,
        keepPrevious: hasOutput,
      });
    }, LIVE_SEARCH_DEBOUNCE_MS);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    if (!query) {
      resetResults({ text: "Enter a place name, trail, or peak to search.", error: true });
      return;
    }
    // Bypass cache on explicit form submit so retrying after server recovery hits the rig.
    void executeSearch(query, {
      targetPack: selectedPack,
      useViewBounds: inView,
      allowCache: false,
    });
  }

  function handlePackChange(nextPack: string) {
    onPackIDChange(nextPack);
    const currentQuery = inputRef.current?.value.trim() ?? "";
    if (currentQuery && (hasOutput || shouldTriggerLiveSearch(currentQuery))) {
      void executeSearch(currentQuery, {
        targetPack: nextPack,
        useViewBounds: inView,
        allowCache: true,
        keepPrevious: false,
      });
    }
  }

  function handleToggleInView() {
    const nextInView = !inView;
    setInView(nextInView);
    const currentQuery = inputRef.current?.value.trim() ?? "";
    if (currentQuery && (hasOutput || shouldTriggerLiveSearch(currentQuery))) {
      void executeSearch(currentQuery, {
        targetPack: selectedPack,
        useViewBounds: nextInView,
        allowCache: true,
        keepPrevious: hasOutput,
      });
    }
  }

  function clear() {
    if (inputRef.current) inputRef.current.value = "";
    resetResults();
    // The clear button unmounts with the results it cleared.
    inputRef.current?.focus();
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" && results && results.length > 0) {
      event.preventDefault();
      setActiveIndex(prev => nextSearchSelection(prev, results.length, 1));
      return;
    }
    if (event.key === "ArrowUp" && results && results.length > 0) {
      event.preventDefault();
      setActiveIndex(prev => nextSearchSelection(prev, results.length, -1));
      return;
    }
    if (event.key === "Enter" && safeActiveIndex >= 0 && results?.[safeActiveIndex]) {
      event.preventDefault();
      onSelect(results[safeActiveIndex].match);
      return;
    }
    if (event.key === "Escape") {
      if (hasOutput || (inputRef.current?.value ?? "") !== "") {
        event.preventDefault();
        clear();
      } else {
        setFocused(false);
        inputRef.current?.blur();
      }
    }
  }

  async function pin(match: SearchMatch) {
    const current = version.current;
    const outcome = await onPin(match);
    if (current === version.current) setState(prev => ({ ...prev, status: outcome }));
  }

  const expanded = hasOutput || (focused && regionalPacks.length > 0);
  const placeholder = searchPlaceholder(activePackObj, activeRegionLabel, capability);
  const activeHitID = safeActiveIndex >= 0 ? `search-hit-${safeActiveIndex}` : undefined;

  return (
    <div
      className="flex flex-col gap-2"
      onBlur={event => {
        // Moving into the results keeps them open, so Tab can reach the index buttons.
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <form
        id="search-form"
        role="search"
        onSubmit={submit}
        noValidate
        className="glass-capsule liquid-surface flex h-10 items-center gap-1.5 pl-3.5 pr-1.5 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-accent"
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
          aria-activedescendant={activeHitID}
          onFocus={() => setFocused(true)}
          onChange={event => handleQueryChange(event.currentTarget.value)}
          onKeyDown={handleInputKeyDown}
          className="h-9 min-w-0 flex-1 border-0 bg-transparent px-1 text-[13.5px] tracking-[-0.01em] text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />

        {regionalPacks.length > 0 && (
          <select
            id="search-pack"
            aria-label="Active search pack"
            value={selectedPack}
            onChange={event => handlePackChange(event.currentTarget.value)}
            className="sr-only"
            tabIndex={-1}
          >
            <option value="">Default trip pack</option>
            {regionalPacks.map(pack => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
          </select>
        )}

        {hasOutput ? (
          <button
            id="search-clear"
            type="button"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-panel-2 text-fg-2 transition-colors hover:bg-panel-3 hover:text-fg"
            aria-label="Clear search"
            onClick={clear}
          >
            <X size={13} />
          </button>
        ) : (
          <kbd className="num hidden rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-fg-3 sm:inline-block" aria-hidden="true">/</kbd>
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
          onClick={handleToggleInView}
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

      {expanded && (
        <SearchResultsSheet
          regionalPacks={regionalPacks}
          selectedPack={selectedPack}
          onPackIDChange={handlePackChange}
          status={status}
          results={results}
          matchedQuery={matchedQuery}
          activeIndex={safeActiveIndex}
          onActiveIndexChange={setActiveIndex}
          credit={credit}
          onSelect={onSelect}
          onRouteStop={onRouteStop}
          onPin={match => void pin(match)}
        />
      )}
    </div>
  );
}

function HighlightedPlaceName({ name, query, keyPrefix }: { name: string; query: string; keyPrefix: string }) {
  const segments = highlightMatchSegments(name, query);
  let offset = 0;
  return (
    <>
      {segments.map(segment => {
        const segKey = `${keyPrefix}:${offset}`;
        offset += segment.text.length;
        return segment.matched
          ? <mark key={segKey} className="rounded-[3px] bg-accent-soft px-0.5 text-fg">{segment.text}</mark>
          : <span key={segKey}>{segment.text}</span>;
      })}
    </>
  );
}

function SearchResultsSheet({
  regionalPacks,
  selectedPack,
  onPackIDChange,
  status,
  results,
  matchedQuery,
  activeIndex,
  onActiveIndexChange,
  credit,
  onSelect,
  onRouteStop,
  onPin,
}: {
  regionalPacks: Pack[];
  selectedPack: string;
  onPackIDChange(packID: string): void;
  status: { text: string; error: boolean };
  results: KeyedSearchMatch[] | null;
  matchedQuery: string;
  activeIndex: number;
  onActiveIndexChange(index: number): void;
  credit: { text: string; href: string } | null;
  onSelect(match: SearchMatch): void;
  onRouteStop(stop: "start" | "end", match: SearchMatch): void;
  onPin(match: SearchMatch): void;
}) {
  const activeItemRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    if (activeIndex >= 0) {
      activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex]);

  return (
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
              "rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors",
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
                  "rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors",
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
          {results.map(({ key, match }, idx) => {
            const isActive = idx === activeIndex;
            return (
              <li
                key={key}
                id={`search-hit-${idx}`}
                ref={isActive ? activeItemRef : null}
                data-active={isActive ? "true" : undefined}
                onMouseEnter={() => onActiveIndexChange(idx)}
                className={cx(
                  "flex items-center gap-2 px-3.5 py-2.5 transition-colors",
                  isActive ? "bg-panel-2" : "hover:bg-panel-2/60",
                )}
              >
                <button type="button" className="search-hit min-w-0 flex-1 text-left" onClick={() => onSelect(match)}>
                  <span className="block truncate text-[13.5px] font-semibold tracking-[-0.01em] text-fg">
                    <HighlightedPlaceName name={match.name} query={matchedQuery} keyPrefix={key} />
                  </span>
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
            );
          })}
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
  );
}

export function RoutePanel({
  costing,
  onCosting,
  units,
  stops,
  onChangeStop,
  onAddStop,
  onRemoveStop,
  onMoveStop,
  pickMode,
  onPick,
  onSubmit,
  onSwap,
  onClear,
  onExportGPX,
  onSlice,
  onScrubPoint,
  busy,
  status,
  route,
  compareOpen,
  compareRoutes,
  compareBusy,
  compareStatus,
  compareOverlayCosting,
  onToggleCompare,
  onToggleCompareOverlay,
  onUseComparedRoute,
  disclaimer,
  onClose,
}: {
  costing: Costing;
  onCosting(costing: Costing): void;
  units: Units;
  stops: RouteStopDraft[];
  onChangeStop(id: string, value: string): void;
  onAddStop(): void;
  onRemoveStop(id: string): void;
  onMoveStop(id: string, direction: -1 | 1): void;
  pickMode: PickMode;
  onPick(mode: PickMode): void;
  onSubmit(stopTexts?: string[]): void;
  onSwap(): void;
  onClear(): void;
  onExportGPX(): string;
  onSlice(): void;
  onScrubPoint?(point: LngLat | null): void;
  busy: boolean;
  status: { text: string; error: boolean };
  route: RouteResponse | null;
  compareOpen: boolean;
  compareRoutes: RouteResponse[];
  compareBusy: boolean;
  compareStatus: { text: string; error: boolean };
  compareOverlayCosting: Costing | null;
  onToggleCompare(): void;
  onToggleCompareOverlay(costing: Costing): void;
  onUseComparedRoute(route: RouteResponse): void;
  disclaimer: string;
  onClose?(): void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  useReturnFocus(formRef);
  const [lastExport, setLastExport] = useState<{ route: RouteResponse | null; bytes: number }>({ route: null, bytes: 0 });
  const lastExportBytes = lastExport.route === route ? lastExport.bytes : 0;
  const keyedSteps = useMemo(() => (route?.maneuvers ? keyManeuvers(route.maneuvers) : []), [route?.maneuvers]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const texts = stops.map((stop, idx) => {
      const fieldName = idx === 0 ? "start" : idx === stops.length - 1 ? "end" : `via:${stop.id}`;
      const value = String(formData.get(fieldName) ?? stop.text);
      if (value !== stop.text) onChangeStop(stop.id, value);
      return value;
    });
    onSubmit(texts);
  }

  return (
    <form
      ref={formRef}
      id="route-form"
      className="float-panel liquid-surface flex max-h-[calc(100vh-124px)] flex-col gap-3 overflow-y-auto p-4"
      noValidate
      onSubmit={handleFormSubmit}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold tracking-[-0.015em] text-fg">Directions</span>
        {onClose && <CloseButton onClick={onClose} label="Close directions" />}
      </div>

      <Segmented<Costing>
        id="route-costing"
        label="Costing profile"
        compact
        mobileGrid
        value={costing}
        onChange={onCosting}
        options={COSTINGS}
      />

      <RouteStopsList
        stops={stops}
        pickMode={pickMode}
        onChangeStop={onChangeStop}
        onAddStop={onAddStop}
        onRemoveStop={onRemoveStop}
        onMoveStop={onMoveStop}
        onPick={onPick}
        onSwap={onSwap}
      />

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
                setLastExport({ route, bytes: xml.length });
              }}
              title="Download route as GPX 1.1"
            >
              <Download size={13} /> GPX
            </button>
            <button
              id="route-compare-toggle"
              type="button"
              aria-expanded={compareOpen}
              aria-controls="route-compare"
              className={cx("btn btn-sm", compareOpen && "btn-primary")}
              onClick={onToggleCompare}
              title="Compare routing profiles for the same stops"
            >
              <ArrowLeftRight size={13} /> {compareBusy ? "Comparing…" : "Compare"}
            </button>
            <button id="route-clear" type="button" className="btn btn-sm btn-subtle" onClick={onClear}>
              Clear
            </button>
          </>
        )}
      </div>

      <Message id="route-status" text={status.text} error={status.error} />

      {route && (
        <RouteSummaryBlock
          route={route}
          units={units}
          keyedSteps={keyedSteps}
          onScrubPoint={onScrubPoint}
        />
      )}

      {route && compareOpen && (
        <RouteComparisonSection
          routes={compareRoutes}
          activeCosting={route.costing}
          units={units}
          busy={compareBusy}
          status={compareStatus}
          overlayCosting={compareOverlayCosting}
          onToggleOverlay={onToggleCompareOverlay}
          onUse={onUseComparedRoute}
        />
      )}

      <p id="route-disclaimer" className="m-0 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
        {disclaimer}
      </p>
    </form>
  );
}
