import { Check, MapPin, Mountain, Route as RouteIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { LngLat } from "../lib/api";
import { formatLngLat } from "../lib/geo";
import type { FeatureInspection } from "../lib/inspector";
import { Badge, CloseButton } from "./ui";

const KIND_LABEL: Record<FeatureInspection["kind"], string> = {
  land: "Public Land",
  mvum: "MVUM Route",
  contour: "3DEP Contour",
  waypoint: "Waypoint",
  poi: "Place",
};

export function FeatureInspector({ inspection, onClose, onRouteTo, onSaveWaypoint }: {
  inspection: FeatureInspection;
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

  return (
    <aside
      id="feature-card"
      data-feature-kind={inspection.kind}
      aria-label="Map feature inspector"
      className="float-panel absolute bottom-11 right-14 z-20 flex w-[min(336px,calc(100%-76px))] flex-col gap-2.5 p-3.5 text-[12px] max-sm:bottom-20 max-sm:left-3 max-sm:right-3 max-sm:w-auto"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            {inspection.agency ? (
              <span
                id="feature-agency-badge"
                data-agency-code={inspection.agency.code}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-panel-2 px-1.5 py-[1px] text-[10.5px] font-semibold text-fg"
              >
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: inspection.agency.color }} />
                {inspection.agency.code}
              </span>
            ) : (
              <Badge>{KIND_LABEL[inspection.kind]}</Badge>
            )}
            {inspection.seasonBadge && (
              <Badge id="feature-season-badge" tone={inspection.seasonBadge.seasonal ? "warn" : "ok"}>
                {inspection.seasonBadge.label}
              </Badge>
            )}
            {inspection.elevation && inspection.kind === "contour" && (
              <span id="feature-contour-badge" className="num inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-[1px] text-[10.5px] font-semibold text-accent">
                <Mountain size={11} /> {inspection.elevation.formatted}
              </span>
            )}
          </div>
          <strong id="feature-title" className="block truncate text-[14px] font-semibold leading-snug text-fg">
            {inspection.title}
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
        {inspection.rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-3">{label}</dt>
            <dd className="m-0 font-medium text-fg">{value}</dd>
          </div>
        ))}
        <div className="contents">
          <dt className="text-fg-3">Clicked</dt>
          <dd id="feature-coords" className="num m-0 text-fg-2">{formatLngLat(inspection.lngLat, 5)}</dd>
        </div>
      </dl>

      {inspection.accessNote && (
        <p id="feature-access-note" className="m-0 border-l-2 border-warn pl-2 text-[11px] leading-snug text-fg-3">
          {inspection.accessNote}
        </p>
      )}

      <div className="flex items-center gap-1.5 border-t border-line pt-2">
        <button id="feature-route-to" type="button" className="btn btn-sm flex-1" onClick={() => onRouteTo(inspection.lngLat)}>
          <RouteIcon size={12} /> Route to
        </button>
        {inspection.kind !== "waypoint" && (
          <button
            id="feature-save-waypoint"
            type="button"
            disabled={saving || saved}
            className="btn btn-sm btn-primary flex-1"
            onClick={() => void handleSave()}
          >
            {saved ? <><Check size={12} /> Saved</> : <><MapPin size={12} /> Save waypoint</>}
          </button>
        )}
      </div>
    </aside>
  );
}
