import { Trash } from "lucide-react";
import { useRef, useSyncExternalStore } from "react";
import type { LngLat } from "@/lib/api";
import { formatLngLat, type Units } from "@/lib/geo";
import type { ValueStore } from "@/lib/store";
import { Legend } from "./LayersPopover";
import { LiquidSurface } from "@/components/liquid";
import { CloseButton, cx, Message, Segmented } from "@/components/ui/primitives";

export interface RecorderView {
  recording: boolean;
  points: number;
  km: number;
  name: string;
  onName(name: string): void;
  onToggle(): void;
  onSave(nameOverride?: string): void;
  onDiscard(): void;
  status: { text: string; error: boolean };
}

const KEY_SWATCHES = ["#d69e2e", "#348a57", "#d93829"] as const;

// Bottom-left glass telemetry capsule above the scale bar.
export function FieldHud({
  cursorStore,
  fallbackCoords,
  zoom,
  units,
  onUnits,
  locateStatus,
  tracking,
  coverageNotice,
  recorder,
  accessVisible,
  legendOpen,
  onToggleLegend,
  hidden,
  shifted,
}: {
  cursorStore: ValueStore<LngLat | null>;
  fallbackCoords: LngLat | null;
  zoom: number | null;
  units: Units;
  onUnits(units: Units): void;
  locateStatus: { text: string; error: boolean };
  /** A live GPS watch is updating the status on every fix. */
  tracking?: boolean;
  coverageNotice: string;
  recorder: RecorderView;
  accessVisible: boolean;
  legendOpen: boolean;
  onToggleLegend(): void;
  hidden?: boolean;
  shifted?: boolean;
}) {
  const showLegendCard = accessVisible && legendOpen;
  const showRecordingBar = recorder.recording || recorder.points > 0;
  const hideNotice = !locateStatus.text && !coverageNotice;

  return (
    <div
      className={cx(
        "pointer-events-none absolute bottom-7 z-20 flex flex-col items-start gap-2 max-lg:bottom-[82px]",
        shifted ? "left-3 sm:left-4 md:left-[420px]" : "left-3 sm:left-4",
        hidden && "max-lg:hidden",
      )}
    >
      {showLegendCard && <MapKeyPopover onClose={onToggleLegend} />}

      <div className="float-panel pointer-events-auto max-w-[min(380px,calc(100vw-32px))] px-3.5 py-2" hidden={hideNotice}>
        <Message id="location-status" text={locateStatus.text} error={locateStatus.error} quiet={tracking} />
        <Message id="field-coverage" text={coverageNotice} className="text-warn-fg" />
      </div>

      {showRecordingBar && <RecordingBreadcrumbBar recorder={recorder} />}

      <TelemetryCapsule
        cursorStore={cursorStore}
        fallbackCoords={fallbackCoords}
        zoom={zoom}
        units={units}
        onUnits={onUnits}
        recording={recorder.recording}
        onToggleRecord={recorder.onToggle}
        accessVisible={accessVisible}
        legendOpen={legendOpen}
        onToggleLegend={onToggleLegend}
      />
    </div>
  );
}

function MapKeyPopover({ onClose }: { onClose(): void }) {
  return (
    <div id="access-legend-card" className="float-panel pointer-events-auto w-[min(296px,calc(100vw-32px))] p-3.5">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-fg">Map Key</span>
        <CloseButton onClick={onClose} label="Close map key" />
      </div>
      <Legend compact />
      <p className="m-0 mt-2 border-t border-line pt-2 text-[11px] leading-snug text-fg-3">
        Land status and MVUM are dated context, not legal-access guidance. Verify active travel maps and closure orders.
      </p>
    </div>
  );
}

function RecordingBreadcrumbBar({ recorder }: { recorder: RecorderView }) {
  const nameRef = useRef<HTMLInputElement>(null);
  const hasTrack = recorder.points > 0;
  return (
    <div className="float-panel pointer-events-auto flex flex-wrap items-center gap-2 px-3 py-2">
      <span className={cx("h-2.5 w-2.5 rounded-full", recorder.recording ? "animate-pulse bg-danger" : "bg-fg-3")} />
      <Message id="record-track-status" text={recorder.status.text} error={recorder.status.error} quiet={recorder.recording} className="num" />
      <input
        id="record-track-name"
        ref={nameRef}
        className="field-input h-7 min-h-0 w-40 py-0 text-[12px]"
        value={recorder.name}
        onChange={event => recorder.onName(event.currentTarget.value)}
        aria-label="Recorded track name"
      />
      <button id="record-save-btn" type="button" className="btn btn-sm btn-primary" disabled={!hasTrack} onClick={() => recorder.onSave(nameRef.current?.value)}>
        Save GPX
      </button>
      <button id="record-clear-btn" type="button" className="btn btn-sm btn-subtle btn-icon" onClick={recorder.onDiscard} aria-label="Discard recording">
        <Trash size={13} />
      </button>
    </div>
  );
}

function TelemetryCapsule({
  cursorStore,
  fallbackCoords,
  zoom,
  units,
  onUnits,
  recording,
  onToggleRecord,
  accessVisible,
  legendOpen,
  onToggleLegend,
}: {
  cursorStore: ValueStore<LngLat | null>;
  fallbackCoords: LngLat | null;
  zoom: number | null;
  units: Units;
  onUnits(units: Units): void;
  recording: boolean;
  onToggleRecord(): void;
  accessVisible: boolean;
  legendOpen: boolean;
  onToggleLegend(): void;
}) {
  return (
    <LiquidSurface variant="capsule" className="pointer-events-auto flex h-8 max-w-[calc(100vw-24px)] items-center gap-1.5 px-2.5">
      <HudCoordinates cursorStore={cursorStore} fallbackCoords={fallbackCoords} zoom={zoom} />

      <span className="h-3.5 w-[0.5px] bg-line max-sm:hidden" aria-hidden="true" />

      <Segmented<Units>
        id="units-toggle"
        label="Measurement units"
        value={units}
        onChange={onUnits}
        compact
        options={[
          { value: "imperial", label: "mi" },
          { value: "metric", label: "km" },
        ]}
      />

      <span className="h-3.5 w-[0.5px] bg-line" aria-hidden="true" />

      <button
        id="record-track-btn"
        type="button"
        data-recording={String(recording)}
        onClick={onToggleRecord}
        title={recording ? "Stop recording" : "Record GPX breadcrumb"}
        className={cx(
          "inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-[12px] font-medium transition-colors",
          recording ? "bg-danger-soft font-semibold text-danger-fg" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
        )}
      >
        <span className={cx("h-2 w-2 shrink-0 rounded-full bg-danger", recording && "animate-pulse")} aria-hidden="true" />
        <span>{recording ? "Stop" : "Rec"}</span>
      </button>

      {accessVisible && (
        <>
          <span className="h-3.5 w-[0.5px] bg-line" aria-hidden="true" />
          <button
            id="access-legend"
            type="button"
            aria-expanded={legendOpen}
            onClick={onToggleLegend}
            className={cx(
              "inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-[12px] font-medium transition-colors",
              legendOpen ? "bg-accent-soft text-accent" : "text-fg-2 hover:bg-panel-2 hover:text-fg",
            )}
          >
            <span className="flex -space-x-0.5">
              {KEY_SWATCHES.map(color => (
                <i key={color} className="h-2 w-2 rounded-full ring-1 ring-[var(--panel-solid)]" style={{ background: color }} />
              ))}
            </span>
            <span>Key</span>
          </button>
        </>
      )}
    </LiquidSurface>
  );
}

function HudCoordinates({ cursorStore, fallbackCoords, zoom }: {
  cursorStore: ValueStore<LngLat | null>;
  fallbackCoords: LngLat | null;
  zoom: number | null;
}) {
  const cursor = useSyncExternalStore(cursorStore.subscribe, cursorStore.get, cursorStore.get);
  const coords = cursor ?? fallbackCoords;
  return (
    <div id="hud-coords" className="num truncate px-1 text-[12px] font-medium text-fg-2 max-sm:hidden" aria-live="off">
      {coords ? formatLngLat(coords) : "—"}
      {zoom !== null && <span className="ml-1.5 text-fg-3">z{zoom.toFixed(1)}</span>}
    </div>
  );
}
