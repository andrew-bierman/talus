import { Circle, Disc, LocateFixed, Moon, Navigation, Save, Sun, Trash, X } from "lucide-react";
import { useRef } from "react";
import type { LngLat } from "../lib/api";
import type { Theme } from "../lib/cartography";
import { formatLngLat } from "../lib/geo";
import { cx, Message, Segmented } from "./ui";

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

export function FieldHud({ coords, zoom, theme, onTheme, locate, follow, recorder, hidden, shifted }: {
  coords: LngLat | null;
  zoom: number | null;
  theme: Theme;
  onTheme(theme: Theme): void;
  locate: { pending: boolean; active: boolean; onLocate(): void; onClear(): void; status: { text: string; error: boolean }; coverage: string };
  follow: { active: boolean; onToggle(): void };
  recorder: RecorderView;
  hidden?: boolean;
  shifted?: boolean;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const hasTrack = recorder.points > 0;
  return (
    <div className={cx(
      "pointer-events-none absolute right-2 bottom-9 z-20 flex flex-col items-center gap-2 sm:bottom-3.5",
      shifted ? "left-2 sm:left-[408px] sm:right-14" : "left-2",
      hidden && "max-sm:hidden",
    )}>
      <div className="flex max-w-full flex-col items-center gap-1.5">
        <div className="float-panel pointer-events-auto max-w-[min(420px,100%)] px-3 py-1.5" hidden={!locate.status.text && !locate.coverage}>
          <Message id="location-status" text={locate.status.text} error={locate.status.error} />
          <Message id="field-coverage" text={locate.coverage} className="text-warn" />
        </div>
        {(recorder.recording || hasTrack) && (
          <div className="float-panel pointer-events-auto flex items-center gap-2 px-2.5 py-1.5">
            <span className={cx("h-2 w-2 rounded-full", recorder.recording ? "animate-pulse bg-danger" : "bg-fg-3")} />
            <Message id="record-track-status" text={recorder.status.text} error={recorder.status.error} className="num" />
            <input
              id="record-track-name"
              ref={nameRef}
              className="field-input h-7 min-h-0 w-44 py-0 text-[12px]"
              value={recorder.name}
              onChange={event => recorder.onName(event.currentTarget.value)}
              aria-label="Recorded track name"
            />
            <button id="record-save-btn" type="button" className="btn btn-sm btn-primary" disabled={!hasTrack} onClick={() => recorder.onSave(nameRef.current?.value)}>
              <Save size={13} /> Save GPX
            </button>
            <button id="record-clear-btn" type="button" className="btn btn-sm btn-ghost" onClick={recorder.onDiscard} aria-label="Discard recording">
              <Trash size={13} />
            </button>
          </div>
        )}
      </div>
      <div className="float-panel pointer-events-auto flex max-w-full items-center gap-1 px-1.5 py-1">
        <div id="hud-coords" className="num hidden min-w-[13.5rem] px-2 text-[11.5px] text-fg-2 md:block" aria-live="off">
          {coords ? formatLngLat(coords) : "—"}
          {zoom !== null && <span className="ml-2 text-fg-3">z{zoom.toFixed(1)}</span>}
        </div>
        <span className="mx-0.5 hidden h-5 w-px bg-line md:block" />
        <button id="locate" type="button" className="btn btn-sm btn-ghost" disabled={locate.pending} onClick={locate.onLocate} title="Find my location">
          <LocateFixed size={14} /> <span className="max-sm:sr-only">Locate</span>
        </button>
        {(locate.active || locate.pending) && (
          <button id="location-clear" type="button" className="btn btn-sm btn-ghost" onClick={locate.onClear} title={locate.active ? "Clear location" : "Cancel"}>
            <X size={13} /> <span className="sr-only">{locate.active ? "Clear location" : "Cancel"}</span>
          </button>
        )}
        <button
          id="gps-follow"
          type="button"
          aria-pressed={follow.active}
          data-active={String(follow.active)}
          className="btn btn-sm btn-ghost data-[active=true]:bg-accent-soft data-[active=true]:text-accent"
          onClick={follow.onToggle}
          title="Follow live GPS position"
        >
          <Navigation size={13} /> <span className="max-sm:sr-only">Follow</span>
        </button>
        <button
          id="record-track-btn"
          type="button"
          data-recording={String(recorder.recording)}
          className={cx("btn btn-sm btn-ghost", recorder.recording && "text-danger")}
          onClick={recorder.onToggle}
          title={recorder.recording ? "Stop recording" : "Record GPX track"}
        >
          {recorder.recording ? <Disc size={13} /> : <Circle size={13} />}
          <span className="max-sm:sr-only">{recorder.recording ? "Stop" : "Record"}</span>
        </button>
        <span className="mx-0.5 h-5 w-px bg-line" />
        <Segmented<Theme>
          id="theme-toggle"
          label="Display theme"
          value={theme}
          onChange={onTheme}
          compact
          options={[
            { value: "day", label: "Daylight", icon: <Sun size={13} /> },
            { value: "night", label: "Night cabin", icon: <Moon size={13} /> },
          ]}
        />
      </div>
    </div>
  );
}
