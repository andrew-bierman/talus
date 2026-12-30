import { memo, useState } from "react";
import type { LngLat } from "@/lib/api";
import { formatLngLat, type Units } from "@/lib/geo";
import type { FeatureInspection } from "@/lib/inspector";
import { LiquidSheet } from "@/components/liquid";
import { CloseButton, CopyChip, cx } from "@/components/ui/primitives";

const KIND_LABEL: Record<FeatureInspection["kind"], string> = {
  land: "Public Land",
  mvum: "MVUM Route",
  contour: "3DEP Contour",
  waypoint: "Waypoint",
  poi: "Place",
};

const ELEVATION_INT_FORMAT = new Intl.NumberFormat();

function formatElevationUnits(elev: { meters: number; feet: number }, units: Units): string {
  const ft = `${ELEVATION_INT_FORMAT.format(elev.feet)} ft`;
  const m = `${ELEVATION_INT_FORMAT.format(elev.meters)} m`;
  return units === "imperial" ? `${ft} · ${m}` : `${m} · ${ft}`;
}

interface FeatureInspectorProps {
  inspection: FeatureInspection;
  units: Units;
  onClose(): void;
  onRouteTo(lngLat: LngLat): void;
  onSaveWaypoint(inspection: FeatureInspection): Promise<boolean>;
}

// Frosted-glass Place / Parcel / Trail Inspector sheet.
export const FeatureInspector = memo(function FeatureInspector(props: FeatureInspectorProps) {
  const { inspection } = props;
  const inspectionKey = `${inspection.kind}:${inspection.title}:${inspection.lngLat[0]}:${inspection.lngLat[1]}`;
  return <FeatureInspectorBody key={inspectionKey} {...props} />;
});

function FeatureInspectorBody({ inspection, units, onClose, onRouteTo, onSaveWaypoint }: FeatureInspectorProps) {
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (saving || saved) return;
    setSaving(true);
    try {
      const ok = await onSaveWaypoint(inspection);
      if (ok) setSaved(true);
    } finally {
      setSaving(false);
    }
  }

  const displayTitle = inspection.kind === "contour" && inspection.elevation
    ? formatElevationUnits(inspection.elevation, units)
    : inspection.title;
  const coordsText = formatLngLat(inspection.lngLat, 5);

  return (
    <LiquidSheet
      id="feature-card"
      open={true}
      onOpenChange={next => {
        if (!next) onClose();
      }}
      title="Map feature inspector"
      description={displayTitle}
      dataAttributes={{ "data-feature-kind": inspection.kind }}
      desktopClassName="absolute bottom-9 right-[68px] z-20 flex w-[min(340px,calc(100%-88px))] flex-col gap-3 p-4 text-[12.5px]"
      mobileClassName="gap-3 px-4 pb-6 pt-1 text-[13px]"
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold text-fg-2">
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
                <span id="feature-season-badge" className={cx(inspection.seasonBadge.seasonal ? "text-warn-fg" : "text-ok-fg")}>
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
          <strong id="feature-title" className="block truncate text-[16px] font-bold leading-snug tracking-[-0.018em] text-fg">
            {displayTitle}
          </strong>
          {inspection.subtitle && (
            <span id="feature-subtitle" className="block truncate text-[12px] text-fg-3">
              {inspection.subtitle}
            </span>
          )}
        </div>
        <CloseButton onClick={onClose} label="Close feature inspector" />
      </div>

      <dl id="feature-props" className="m-0 flex flex-col divide-y divide-line rounded-[12px] bg-panel-2 px-3 py-1">
        {inspection.rows.map(([label, value]) => {
          const rendered = label === "Elevation" && inspection.elevation
            ? formatElevationUnits(inspection.elevation, units)
            : value;
          return (
            <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="shrink-0 text-[12px] text-fg-3">{label}</dt>
              <dd className="m-0 min-w-0 text-right text-[12px] font-medium text-fg">{rendered}</dd>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-3 py-1.5">
          <dt className="shrink-0 text-[12px] text-fg-3">Coordinates</dt>
          <dd className="m-0 flex min-w-0 items-center justify-end gap-1.5">
            <span id="feature-coords" className="num min-w-0 truncate text-right text-[11.5px] text-fg-2">{coordsText}</span>
            <CopyChip text={coordsText} label="Copy coordinates" shortLabel="Copy" className="shrink-0" />
          </dd>
        </div>
      </dl>

      {inspection.accessNote && (
        <p id="feature-access-note" className="m-0 text-[11px] leading-snug text-fg-3">
          {inspection.accessNote}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button id="feature-route-to" type="button" className="btn btn-sm flex-1" onClick={() => onRouteTo(inspection.lngLat)}>
          Directions
        </button>
        {inspection.kind !== "waypoint" && (
          <button
            id="feature-save-waypoint"
            type="button"
            disabled={saving || saved}
            className="btn btn-sm btn-primary flex-1"
            onClick={() => void handleSave()}
          >
            {saved ? "Saved" : "Save Pin"}
          </button>
        )}
      </div>
    </LiquidSheet>
  );
}
