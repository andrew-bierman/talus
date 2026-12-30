import { memo, useMemo } from "react";
import { elevationSparkline, formatDistance, formatDuration, formatElevation, type Units } from "@/lib/geo";
import type { GpxTelemetry } from "@/lib/gpx";

export const GpxTelemetrySummary = memo(function GpxTelemetrySummary({ telemetry, units }: { telemetry: GpxTelemetry; units: Units }) {
  const sparkline = useMemo(
    () => elevationSparkline(telemetry.elevationProfile, 320, 44),
    [telemetry.elevationProfile],
  );
  const hasElevation = telemetry.minElevationM !== null && telemetry.maxElevationM !== null;
  const metrics = useMemo(() => {
    const rows: { id: string; label: string; value: string }[] = [
      { id: "distance", label: "Distance", value: formatDistance(telemetry.distanceKm, units) },
    ];
    if (hasElevation) {
      rows.push(
        { id: "ascent", label: "Climb", value: `+${formatElevation(telemetry.ascentM, units)}` },
        { id: "descent", label: "Descent", value: `−${formatElevation(telemetry.descentM, units)}` },
      );
    }
    if (telemetry.durationSeconds !== null) {
      rows.push({ id: "duration", label: "Time", value: formatDuration(telemetry.durationSeconds) });
    }
    return rows;
  }, [hasElevation, telemetry.ascentM, telemetry.descentM, telemetry.distanceKm, telemetry.durationSeconds, units]);

  return (
    <div id="gpx-telemetry" className="rounded-[12px] bg-panel-2 p-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] font-medium text-fg-2">Track telemetry</span>
        <span id="gpx-point-count" className="num text-[11px] text-fg-3">{telemetry.points.toLocaleString()} pts</span>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1">
        {metrics.map(metric => (
          <div key={metric.id} data-gpx-metric={metric.id} className="flex items-baseline justify-between gap-2">
            <dt className="text-[11px] text-fg-3">{metric.label}</dt>
            <dd className="num m-0 text-[12px] font-medium text-fg">{metric.value}</dd>
          </div>
        ))}
      </dl>
      {sparkline && (
        <div className="mt-2">
          <div className="flex items-stretch gap-1.5">
            <div className="num flex w-12 shrink-0 flex-col justify-between py-0.5 text-right text-[10px] leading-none text-fg-3" aria-hidden="true">
              <span>{formatElevation(sparkline.maxM, units)}</span>
              <span>{formatElevation(sparkline.minM, units)}</span>
            </div>
            <svg
              id="gpx-elevation"
              viewBox="0 0 320 44"
              preserveAspectRatio="none"
              role="img"
              aria-label={`Track elevation profile, ${formatElevation(sparkline.minM, units)} to ${formatElevation(sparkline.maxM, units)}`}
              className="block h-11 min-w-0 flex-1"
            >
              <path d={sparkline.area} className="fill-accent/14" />
              <path d={sparkline.line} className="fill-none stroke-accent" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
          <div className="num mt-1 flex justify-between pl-[54px] text-[10px] leading-none text-fg-3" aria-hidden="true">
            <span>0</span>
            <span>{formatDistance(telemetry.distanceKm / 2, units)}</span>
            <span>{formatDistance(telemetry.distanceKm, units)}</span>
          </div>
        </div>
      )}
    </div>
  );
});
