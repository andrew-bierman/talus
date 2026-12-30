import { ArrowDown, ArrowUp, ArrowUpDown, Crosshair, Plus, X } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Costing, LngLat, RouteLeg, RouteResponse } from "@/lib/api";
import {
  elevationSparkline,
  formatDistance,
  formatDuration,
  formatElevation,
  prepareElevationProfile,
  preparePathIndex,
  sampleElevationAtKm,
  samplePathAtKm,
  type Units,
} from "@/lib/geo";
import { Badge, cx, Message } from "@/components/ui/primitives";
import {
  compareRouteEntries,
  formatClimbDelta,
  formatDistanceDelta,
  formatDurationDelta,
  ROUTE_BADGE_LABELS,
  routeClimb,
} from "./routeCompare";

export type PickMode = "" | "start" | "end" | `via:${string}` | "waypoint";

export interface RouteStopDraft {
  id: string;
  text: string;
}

export const MAX_ROUTE_STOPS = 12;

type RouteManeuver = NonNullable<RouteResponse["maneuvers"]>[number];

export function keyManeuvers(steps: RouteManeuver[]): { key: string; step: RouteManeuver }[] {
  const counts = new Map<string, number>();
  return steps.map(step => {
    const base = `${step.instruction}|${step.distanceKm}|${step.durationSeconds}`;
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return { key: next === 1 ? base : `${base}#${next}`, step };
  });
}

function keyLegs(legs: RouteLeg[]): { key: string; leg: RouteLeg; number: number }[] {
  const counts = new Map<string, number>();
  return legs.map((leg, i) => {
    const base = `${leg.from ?? ""}|${leg.to ?? ""}|${leg.distanceKm}|${leg.durationSeconds}`;
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return { key: next === 1 ? base : `${base}#${next}`, leg, number: i + 1 };
  });
}

function stopRoleMeta(position: "start" | "via" | "end", viaNumber: number, stopId: string) {
  if (position === "start") {
    return {
      inputId: "route-start",
      name: "start",
      pickId: "route-pick-start",
      pickTarget: "start" as PickMode,
      placeholder: "Start lon, lat",
      ariaLabel: "Route start (longitude, latitude)",
      pickLabel: "Pick start on map",
      dotClass: "bg-ok",
    };
  }
  if (position === "end") {
    return {
      inputId: "route-end",
      name: "end",
      pickId: "route-pick-end",
      pickTarget: "end" as PickMode,
      placeholder: "Destination lon, lat",
      ariaLabel: "Route destination (longitude, latitude)",
      pickLabel: "Pick destination on map",
      dotClass: "bg-danger",
    };
  }
  return {
    inputId: `route-stop-${viaNumber}`,
    name: `via:${stopId}`,
    pickId: `route-pick-stop-${viaNumber}`,
    pickTarget: `via:${stopId}` as PickMode,
    placeholder: `Stop ${viaNumber} lon, lat`,
    ariaLabel: `Intermediate stop ${viaNumber} (longitude, latitude)`,
    pickLabel: `Pick stop ${viaNumber} on map`,
    dotClass: "bg-accent",
  };
}

export function RouteStopsList({
  stops,
  pickMode,
  onChangeStop,
  onAddStop,
  onRemoveStop,
  onMoveStop,
  onPick,
  onSwap,
}: {
  stops: RouteStopDraft[];
  pickMode: PickMode;
  onChangeStop(id: string, value: string): void;
  onAddStop(): void;
  onRemoveStop(id: string): void;
  onMoveStop(id: string, direction: -1 | 1): void;
  onPick(mode: PickMode): void;
  onSwap(): void;
}) {
  const multi = stops.length > 2;
  let viaCounter = 0;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 rounded-[12px] bg-panel-2 p-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {stops.map((stop, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === stops.length - 1;
            const position = isFirst ? "start" : isLast ? "end" : "via";
            if (position === "via") viaCounter += 1;
            const meta = stopRoleMeta(position, viaCounter, stop.id);
            return (
              <RouteStopRow
                key={stop.id}
                stop={stop}
                meta={meta}
                showDivider={!isFirst}
                canMoveUp={multi && !isFirst}
                canMoveDown={multi && !isLast}
                canRemove={position === "via"}
                picking={pickMode === meta.pickTarget}
                onChange={next => onChangeStop(stop.id, next)}
                onPick={() => onPick(pickMode === meta.pickTarget ? "" : meta.pickTarget)}
                onMoveUp={() => onMoveStop(stop.id, -1)}
                onMoveDown={() => onMoveStop(stop.id, 1)}
                onRemove={() => onRemoveStop(stop.id)}
              />
            );
          })}
        </div>

        <button
          id="route-swap"
          type="button"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-panel-solid text-fg-2 shadow-2xs transition-colors hover:text-fg"
          onClick={onSwap}
          aria-label="Reverse route stops"
          title="Reverse route stops"
        >
          <ArrowUpDown size={14} />
        </button>
      </div>

      <div className="flex items-center justify-between px-0.5">
        <button
          id="route-add-stop"
          type="button"
          disabled={stops.length >= MAX_ROUTE_STOPS}
          onClick={onAddStop}
          className="btn btn-sm btn-ghost h-6 px-2 text-[11.5px]"
        >
          <Plus size={12.5} /> Add Stop
        </button>
        {multi && <span className="num text-[11px] text-fg-3">{stops.length} stops</span>}
      </div>
    </div>
  );
}

function RouteStopRow({
  stop,
  meta,
  showDivider,
  canMoveUp,
  canMoveDown,
  canRemove,
  picking,
  onChange,
  onPick,
  onMoveUp,
  onMoveDown,
  onRemove,
}: {
  stop: RouteStopDraft;
  meta: ReturnType<typeof stopRoleMeta>;
  showDivider: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canRemove: boolean;
  picking: boolean;
  onChange(next: string): void;
  onPick(): void;
  onMoveUp(): void;
  onMoveDown(): void;
  onRemove(): void;
}) {
  return (
    <div className="contents">
      {showDivider && <div className="ml-3.5 h-[0.5px] bg-line" />}
      <div className="flex items-center gap-1">
        <span className={cx("h-2 w-2 shrink-0 rounded-full", meta.dotClass)} aria-hidden="true" />
        <input
          id={meta.inputId}
          name={meta.name}
          value={stop.text}
          onChange={event => onChange(event.currentTarget.value)}
          placeholder={meta.placeholder}
          autoComplete="off"
          aria-label={meta.ariaLabel}
          className="num h-7 min-w-0 flex-1 border-0 rounded-md bg-transparent px-1 text-[12.5px] text-fg -outline-offset-1 placeholder:text-fg-3"
        />
        {canMoveUp && (
          <button
            type="button"
            onClick={onMoveUp}
            aria-label="Move stop up"
            title="Move stop up"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-3 hover:bg-panel-3 hover:text-fg"
          >
            <ArrowUp size={12} />
          </button>
        )}
        {canMoveDown && (
          <button
            type="button"
            onClick={onMoveDown}
            aria-label="Move stop down"
            title="Move stop down"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-3 hover:bg-panel-3 hover:text-fg"
          >
            <ArrowDown size={12} />
          </button>
        )}
        <button
          id={meta.pickId}
          type="button"
          data-picking={String(picking)}
          aria-pressed={picking}
          aria-label={meta.pickLabel}
          title={meta.pickLabel}
          onClick={onPick}
          className={cx(
            "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors",
            picking ? "bg-accent text-accent-fg" : "text-fg-3 hover:bg-panel-3 hover:text-fg",
          )}
        >
          <Crosshair size={13} />
        </button>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label="Remove intermediate stop"
            title="Remove stop"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-fg-3 hover:bg-danger-soft hover:text-danger-fg"
          >
            <X size={12.5} />
          </button>
        )}
      </div>
    </div>
  );
}

export function RouteSummaryBlock({
  route,
  units,
  keyedSteps,
  onScrubPoint,
}: {
  route: RouteResponse;
  units: Units;
  keyedSteps: { key: string; step: RouteManeuver }[];
  onScrubPoint?(point: LngLat | null): void;
}) {
  const keyedLegs = useMemo(
    () => (route.legs && route.legs.length > 1 ? keyLegs(route.legs) : []),
    [route.legs],
  );

  return (
    <div id="route-summary" className="flex flex-col gap-2 border-t border-line pt-2.5">
      <RouteMetricsHeader route={route} units={units} keyedLegs={keyedLegs} />
      {route.profileNote && <p id="route-profile-note" className="m-0 text-[11.5px] text-fg-2">{route.profileNote}</p>}
      <InteractiveElevationProfile route={route} units={units} onScrubPoint={onScrubPoint} />
      <RouteCoverageNotices route={route} />
      {keyedSteps.length > 0 && (
        <ol id="route-maneuvers" className="m-0 max-h-36 list-decimal space-y-1 overflow-y-auto pl-5 text-[12px] text-fg-2">
          {keyedSteps.map(({ key, step }) => (
            <li key={key}>
              {step.instruction}{" "}
              <span className="num text-fg-3">{formatDistance(step.distanceKm, units)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function RouteComparisonSection({
  routes,
  activeCosting,
  units,
  busy,
  status,
  overlayCosting,
  onToggleOverlay,
  onUse,
}: {
  routes: RouteResponse[];
  activeCosting: Costing;
  units: Units;
  busy: boolean;
  status: { text: string; error: boolean };
  overlayCosting: Costing | null;
  onToggleOverlay(costing: Costing): void;
  onUse(route: RouteResponse): void;
}) {
  const entries = useMemo(
    () => compareRouteEntries(routes, activeCosting),
    [routes, activeCosting],
  );

  return (
    <div id="route-compare" className="flex flex-col gap-2 rounded-[12px] bg-panel-2 p-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-fg-2">Profile comparison</span>
        <span className="num text-[10.5px] text-fg-3">
          {busy ? "Comparing…" : `${entries.length} profile${entries.length === 1 ? "" : "s"}`}
        </span>
      </div>
      <Message id="route-compare-status" text={status.text} error={status.error} />
      {entries.length > 0 && (
        <ul id="route-compare-list" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {entries.map(entry => {
            const previewing = overlayCosting === entry.costing;
            const showClimbDelta = entry.stats.climbVisible || Math.abs(entry.deltas.ascentM) >= 5;
            return (
              <li
                key={entry.costing}
                data-compare-costing={entry.costing}
                data-compare-active={String(entry.active)}
                data-compare-preview={String(previewing)}
                className={cx(
                  "route-compare-row flex flex-col gap-1 rounded-[9px] border px-2 py-1.5",
                  previewing ? "border-accent bg-accent-soft/60" : "border-line bg-panel",
                )}
              >
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[12px] font-semibold text-fg">{entry.label}</span>
                  {entry.active && <Badge tone="accent">Current</Badge>}
                  {entry.badges.map(badge => (
                    <Badge key={badge} tone={badge === "fastest" ? "ok" : badge === "shortest" ? "accent" : "warn"}>
                      {ROUTE_BADGE_LABELS[badge]}
                    </Badge>
                  ))}
                </div>
                <div className="num flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-fg-2">
                  <span className="font-medium text-fg">{formatDistance(entry.stats.distanceKm, units)}</span>
                  <span>~{formatDuration(entry.stats.durationSeconds)}</span>
                  {entry.stats.climbVisible && <span>↑ {formatElevation(entry.stats.ascentM, units)}</span>}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="num min-w-0 truncate text-[10.5px] text-fg-3">
                    {entry.active
                      ? "Shown on map"
                      : `${formatDurationDelta(entry.deltas.durationSeconds)} · ${formatDistanceDelta(entry.deltas.distanceKm, units)}${showClimbDelta ? ` · ${formatClimbDelta(entry.deltas.ascentM, units)} climb` : ""}`}
                  </span>
                  {!entry.active && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-pressed={previewing}
                        className={cx("btn btn-sm h-6 px-2 text-[10.5px]", previewing && "btn-primary")}
                        onClick={() => onToggleOverlay(entry.costing)}
                      >
                        {previewing ? "Hide" : "Preview"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm h-6 px-2 text-[10.5px]"
                        onClick={() => onUse(entry.route)}
                      >
                        Use
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function RouteMetricsHeader({
  route,
  units,
  keyedLegs,
}: {
  route: RouteResponse;
  units: Units;
  keyedLegs: { key: string; leg: RouteLeg; number: number }[];
}) {
  const miles = (route.distanceKm * 0.621371).toFixed(1);
  const km = route.distanceKm.toFixed(1);
  const climb = routeClimb(route);
  const primary = units === "imperial" ? `${miles} mi` : `${km} km`;
  const secondary = units === "imperial" ? `${km} km` : `${miles} mi`;

  return (
    <>
      <div className="flex items-baseline justify-between gap-2">
        <p id="route-metrics" className="num m-0 text-[15px] font-bold tracking-[-0.015em] text-fg">
          {primary} <span className="text-[12px] font-normal text-fg-3">· {secondary}</span>
        </p>
        <span className="num text-[12.5px] font-medium text-fg-2">~{formatDuration(route.durationSeconds)}</span>
      </div>

      {climb.visible && (
        <p id="route-ascent" className="num m-0 text-[12px] font-medium text-fg-2">
          ↑ {formatElevation(climb.ascentM, units)} · ↓ {formatElevation(climb.descentM, units)}
        </p>
      )}

      {keyedLegs.length > 1 && (
        <ul id="route-legs" className="m-0 flex list-none flex-col gap-1 rounded-[10px] bg-panel-2 px-2.5 py-1.5 text-[11.5px] text-fg-2">
          {keyedLegs.map(({ key, leg, number }) => (
            <li key={key} className="num flex items-center justify-between gap-2">
              <span className="font-medium text-fg">Leg {number}</span>
              <span>{formatDistance(leg.distanceKm, units)} · ~{formatDuration(leg.durationSeconds)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function RouteCoverageNotices({ route }: { route: RouteResponse }) {
  if (route.coverageWarning) {
    return (
      <p id="route-coverage-warning" className="m-0 rounded-[10px] bg-danger-soft px-3 py-1.5 text-[11.5px] text-danger-fg">
        {route.coverageWarning}
      </p>
    );
  }
  if (!route.withinMapBounds) {
    return (
      <p id="route-coverage" className="m-0 text-[11.5px] font-medium text-warn-fg">
        Part of this route leaves the installed basemap bounds.
      </p>
    );
  }
  return null;
}

// Position along the route (0 to 1) after a slider key, or null for other keys.
export function nextScrubRatio(key: string, ratio: number): number | null {
  const step = { ArrowRight: 0.02, ArrowUp: 0.02, ArrowLeft: -0.02, ArrowDown: -0.02, PageUp: 0.1, PageDown: -0.1 }[key];
  if (step !== undefined) return Math.max(0, Math.min(1, ratio + step));
  return key === "Home" ? 0 : key === "End" ? 1 : null;
}

function InteractiveElevationProfile({
  route,
  units,
  onScrubPoint,
}: {
  route: RouteResponse;
  units: Units;
  onScrubPoint?(point: LngLat | null): void;
}) {
  const [scrubState, setScrubState] = useState<{ forRoute: RouteResponse | null; ratio: number | null }>({
    forRoute: null,
    ratio: null,
  });
  const dragging = useRef(false);
  // The panel can close mid-scrub, or a replacement route can arrive, which
  // would strand the marker on the map.
  const releaseScrub = useEffectEvent(() => onScrubPoint?.(null));
  useEffect(() => {
    releaseScrub();
    return () => releaseScrub();
  }, [route]);

  const profile = useMemo(() => elevationSparkline(route.elevationProfile), [route.elevationProfile]);
  const preparedElevation = useMemo(() => prepareElevationProfile(route.elevationProfile), [route.elevationProfile]);
  const pathIndex = useMemo(() => preparePathIndex(route.geometry.coordinates), [route.geometry.coordinates]);
  if (!profile) return <div id="route-elevation" hidden />;

  const activeRatio = scrubState.forRoute === route ? scrubState.ratio : null;
  const totalKm = Math.max(0.001, route.distanceKm);
  const scrubKm = activeRatio !== null ? activeRatio * totalKm : null;
  const scrubSample = scrubKm !== null ? sampleElevationAtKm(preparedElevation, scrubKm) : null;
  const scrubElevM = scrubSample ? scrubSample.elevationM : null;
  const scrubGrade = scrubSample ? scrubSample.gradePct : null;

  const pad = 4;
  const rise = Math.max(10, profile.maxM - profile.minM);
  const scrubX = activeRatio !== null ? activeRatio * 320 : null;
  const scrubY = scrubElevM !== null ? 64 - pad - ((scrubElevM - profile.minM) / rise) * (64 - pad * 2) : null;

  const scrubTo = (ratio: number) => {
    setScrubState({ forRoute: route, ratio });
    onScrubPoint?.(samplePathAtKm(pathIndex, ratio * totalKm));
  };

  const handlePointer = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    scrubTo(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
  };

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    dragging.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointers and older browsers may not support capture.
    }
    handlePointer(event);
  };

  const handlePointerUp = (event: PointerEvent<SVGSVGElement>) => {
    dragging.current = false;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore when the pointer was never captured.
    }
  };

  const handleKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      clearScrub();
      return;
    }
    const ratio = nextScrubRatio(event.key, activeRatio ?? 0);
    if (ratio === null) return;
    event.preventDefault();
    scrubTo(ratio);
  };

  const clearScrub = () => {
    dragging.current = false;
    setScrubState({ forRoute: route, ratio: null });
    onScrubPoint?.(null);
  };

  const gradeText = scrubGrade !== null ? `${scrubGrade >= 0 ? "+" : ""}${scrubGrade.toFixed(1)}%` : "";
  const scrubText = scrubKm !== null && scrubElevM !== null
    ? `${formatDistance(scrubKm, units)} · ${formatElevation(scrubElevM, units)}${gradeText ? ` · ${gradeText}` : ""}`
    : "";
  const ft = (m: number) => Math.round(m * 3.28084).toLocaleString();
  const gainFt = Math.round(profile.gainM * 3.28084).toLocaleString();
  const gainM = Math.round(profile.gainM);
  const defaultStats = units === "imperial"
    ? `${ft(profile.minM)}–${ft(profile.maxM)} ft · +${gainFt} ft (+${gainM} m)`
    : `${Math.round(profile.minM)}–${Math.round(profile.maxM)} m · +${gainM} m (${ft(profile.minM)}–${ft(profile.maxM)} ft)`;

  return (
    <div id="route-elevation" className="rounded-[12px] bg-panel-2 p-2.5">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-fg-2">Elevation</span>
        <span id="route-elevation-stats" className="num text-[11px] text-fg-2">
          {scrubText || defaultStats}
        </span>
      </div>
      <div className="flex items-stretch gap-1.5">
        <div
          className="num flex w-12 shrink-0 flex-col justify-between py-0.5 text-right text-[10px] leading-none text-fg-3"
          aria-hidden="true"
        >
          <span>{units === "imperial" ? `${Math.round(profile.maxM * 3.28084).toLocaleString()} ft` : `${Math.round(profile.maxM).toLocaleString()} m`}</span>
          <span>{units === "imperial" ? `${Math.round(profile.minM * 3.28084).toLocaleString()} ft` : `${Math.round(profile.minM).toLocaleString()} m`}</span>
        </div>
        <svg
          id="route-elevation-svg"
          viewBox="0 0 320 64"
          preserveAspectRatio="none"
          role="slider"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Route elevation profile (hover, drag, or use arrow keys to scrub along route)"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((activeRatio ?? 0) * 100)}
          aria-valuetext={scrubText || defaultStats}
          onKeyDown={handleKeyDown}
          onBlur={clearScrub}
          onPointerMove={handlePointer}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={clearScrub}
          onPointerLeave={() => {
            if (!dragging.current) clearScrub();
          }}
          className="block h-16 min-w-0 flex-1 cursor-crosshair touch-none"
        >
          <line x1={0} y1={pad} x2={320} y2={pad} stroke="var(--line)" strokeWidth={0.75} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
          <line x1={0} y1={64 - pad} x2={320} y2={64 - pad} stroke="var(--line)" strokeWidth={0.75} strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
          <path d={profile.area} className="fill-accent/14" />
          <path d={profile.line} className="fill-none stroke-accent" strokeWidth={1.9} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {scrubX !== null && scrubY !== null && (
            <>
              <line x1={scrubX} y1={0} x2={scrubX} y2={64} stroke="var(--warn)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
              <circle cx={scrubX} cy={scrubY} r={3.5} fill="var(--warn)" stroke="#ffffff" strokeWidth={1.5} />
            </>
          )}
        </svg>
      </div>
      <div
        className="num mt-1 flex justify-between pl-[54px] text-[10px] leading-none text-fg-3"
        aria-hidden="true"
      >
        <span>0</span>
        <span>{formatDistance(totalKm / 2, units)}</span>
        <span>{formatDistance(totalKm, units)}</span>
      </div>
    </div>
  );
}
