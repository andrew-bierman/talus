import { useEffect, useState } from "react";
import type { LngLat } from "../lib/api";
import { formatLngLat, type Units } from "../lib/geo";
import type { FeatureInspection } from "../lib/inspector";
import { CloseButton, cx } from "./ui";

const KIND_LABEL: Record<FeatureInspection["kind"], string> = {
  land: "Public land",
  mvum: "MVUM route",
  contour: "3DEP contour",
  waypoint: "Waypoint",
  poi: "Place",
};

function formatElevationUnits(elev: { meters: number; feet: number }, units: Units): string {
  const ft = `${elev.feet.toLocaleString()} ft`;
  const m = `${elev.meters.toLocaleString()} m`;
  return units === "imperial" ? `${ft} · ${m}` : `${m} · ${ft}`;
}

export function FeatureInspector({ inspection, units, onClose, onRouteTo, onSaveWaypoint }: {
  inspection: FeatureInspection;
  units: Units;
  onClose(): void;
  onRouteTo(lngLat: LngLat): void;
  onSaveWaypoint(inspection: FeatureInspection): Promise<boolean>;
}) {
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSaved(false);
    setSaving(false);
  }, [inspection]);

  async function handleSave() {
    if (saving || saved) return;
    setSaving(true);
    const ok = await onSaveWaypoint(inspection);
    setSaving(false);
    if (ok) setSaved(true);
  }

  const displayTitle = inspection.kind === "contour" && inspection.elevation
    ? formatElevationUnits(inspection.elevation, units)
    : inspection.title;

  return (
    <aside
      id="feature-card"
      data-feature-kind={inspection.kind}
      aria-label="Map feature inspector"
      className="float-panel absolute bottom-16 right-12 z-20 flex w-[min(324px,calc(100%-64px))] flex-col gap-2.5 p-3.5 text-[12px] max-sm:bottom-[88px] max-sm:left-2.5 max-sm:right-12 max-sm:w-auto"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium text-fg-2">
            {inspection.agency ? (
              <span id="feature-agency-badge" data-agency-code={inspection.agency.code} className="inline-flex items-center gap-1.5">
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: inspection.agency.color }} />
                <span>{inspection.agency.code}</span>
              </span>
            ) : (
              <span>{KIND_LABEL[inspection.kind]}</span>
            )}
            {inspection.seasonBadge && (
              <>
                <span className="text-fg-3">·</span>
                <span id="feature-season-badge" className={cx(inspection.seasonBadge.seasonal ? "text-warn" : "text-ok")}>
                  {inspection.seasonBadge.label}
                </span>
              </>
            )}
            {inspection.elevation && inspection.kind === "contour" && (
              <>
                <span className="text-fg-3">·</span>
                <span id="feature-contour-badge" className="num text-fg-3">{formatElevationUnits(inspection.elevation, units)}</span>
              </>
            )}
          </div>
          <strong id="feature-title" className="block truncate text-[13.5px] font-semibold leading-snug text-fg">
            {displayTitle}
          </strong>
          {inspection.subtitle && (
            <span id="feature-subtitle" className="block truncate text-[11px] text-fg-3">
              {inspection.subtitle}
            </span>
          )}
        </div>
        <CloseButton onClick={onClose} label="Close feature inspector" />
      </div>

      <dl id="feature-props" className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-2">
        {inspection.rows.map(([label, value]) => {
          const rendered = label === "Elevation" && inspection.elevation
            ? formatElevationUnits(inspection.elevation, units)
            : value;
          return (
            <div key={label} className="contents">
              <dt className="text-fg-3">{label}</dt>
              <dd className="m-0 text-fg-2">{rendered}</dd>
            </div>
          );
        })}
        <div className="contents">
          <dt className="text-fg-3">Location</dt>
          <dd id="feature-coords" className="num m-0 text-fg-2">{formatLngLat(inspection.lngLat, 5)}</dd>
        </div>
      </dl>

      {inspection.accessNote && (
        <p id="feature-access-note" className="m-0 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
          {inspection.accessNote}
        </p>
      )}

      <div className="flex items-center gap-1.5 border-t border-line pt-2">
        <button id="feature-route-to" type="button" className="btn btn-sm flex-1" onClick={() => onRouteTo(inspection.lngLat)}>
          Route to
        </button>
        {inspection.kind !== "waypoint" && (
          <button
            id="feature-save-waypoint"
            type="button"
            disabled={saving || saved}
            className="btn btn-sm btn-primary flex-1"
            onClick={() => void handleSave()}
          >
            {saved ? "Saved" : "Save waypoint"}
          </button>
        )}
      </div>
    </aside>
  );
}
