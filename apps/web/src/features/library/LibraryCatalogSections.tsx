import { Download } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { isJobActive, isJobCompleted, type Bounds, type CatalogDataset, type CatalogRegion, type JobLogs, type OperatorJob } from "@/lib/api";
import { formatBounds, formatBytes, parseBounds, roleLabel } from "@/lib/geo";
import { CoverageMiniMap } from "./CoverageMiniMap";
import type { useLibraryOperator } from "./useLibraryOperator";
import { Badge, CopyChip, cx, SectionHeader } from "@/components/ui/primitives";

function jobTone(status: string): "neutral" | "ok" | "warn" | "danger" | "accent" {
  if (isJobCompleted(status)) return "ok";
  if (isJobActive(status)) return "accent";
  if (status === "canceled" || status === "cancelled") return "warn";
  if (status === "failed") return "danger";
  return "neutral";
}

function regionActionLabel(busy: boolean, active: boolean, installed: boolean): string {
  if (busy) return "Starting…";
  if (active) return "Acquiring…";
  return installed ? "Update" : "Acquire";
}

function parseBoundsOrNull(text: string): Bounds | null {
  try {
    return parseBounds(text);
  } catch {
    return null;
  }
}

const CUSTOM_SLUG_NON_ALNUM_RE = /[^a-z0-9]+/g;
const CUSTOM_SLUG_EDGE_DASH_RE = /^-+|-+$/g;
const CUSTOM_SLUG_TRAIL_DASH_RE = /-+$/;

export function resolveActiveCustomJob(
  jobs: Record<string, OperatorJob>,
  lastCustomJobID: string | null,
  catalogIDs: Set<string>,
): OperatorJob | null {
  if (lastCustomJobID && jobs[lastCustomJobID]) return jobs[lastCustomJobID]!;
  let latest: OperatorJob | null = null;
  let latestKey = "";
  for (const job of Object.values(jobs)) {
    if ((job.kind && job.kind !== "acquire") || (job.regionId && catalogIDs.has(job.regionId))) {
      continue;
    }
    const key = job.startedAt || job.id;
    if (latest === null || latestKey.localeCompare(key) <= 0) {
      latest = job;
      latestKey = key;
    }
  }
  return latest;
}

export function OfflineRegionCatalogSection({
  catalog,
  filteredCatalog,
  drawnBounds,
  op,
  onStartBBoxDraw,
  onPreview,
}: {
  catalog: CatalogRegion[] | null;
  filteredCatalog: CatalogRegion[] | null;
  drawnBounds: Bounds | null | undefined;
  op: ReturnType<typeof useLibraryOperator>;
  onStartBBoxDraw?(): void;
  onPreview(bounds: Bounds, title: string): void;
}) {
  const drawnBBoxText = useMemo(
    () => (drawnBounds ? drawnBounds.map(n => n.toFixed(4)).join(", ") : ""),
    [drawnBounds],
  );
  const [customDraft, setCustomDraft] = useState<{ forDrawn: string; open: boolean; bbox: string | null }>({
    forDrawn: drawnBBoxText,
    open: Boolean(drawnBounds),
    bbox: null,
  });
  const [customTitle, setCustomTitle] = useState("");
  const [customBuildRouting, setCustomBuildRouting] = useState(false);

  const customOpen = customDraft.forDrawn === drawnBBoxText ? customDraft.open : Boolean(drawnBounds);
  const customBBox = (customDraft.forDrawn === drawnBBoxText ? customDraft.bbox : null) ?? drawnBBoxText;

  const setCustomOpen = (nextOpen: boolean) => {
    setCustomDraft({ forDrawn: drawnBBoxText, open: nextOpen, bbox: customBBox });
  };
  const setCustomBBox = (nextBBox: string) => {
    setCustomDraft({ forDrawn: drawnBBoxText, open: true, bbox: nextBBox });
  };

  function submitCustomRegion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = customTitle.trim();
    if (!title) {
      op.setCustomError("Enter a title for the custom region.");
      return;
    }
    let bbox: Bounds;
    try {
      bbox = parseBounds(customBBox);
    } catch (error) {
      op.setCustomError(error instanceof Error ? error.message : "Enter valid WGS84 west, south, east, north bounds.");
      return;
    }
    if (bbox[2] - bbox[0] > 6 || bbox[3] - bbox[1] > 6) {
      op.setCustomError("Custom region bounds must be 6° × 6° or smaller.");
      return;
    }
    op.setCustomError("");
    const slug = title
      .toLowerCase()
      .replace(CUSTOM_SLUG_NON_ALNUM_RE, "-")
      .replace(CUSTOM_SLUG_EDGE_DASH_RE, "")
      .slice(0, 46)
      .replace(CUSTOM_SLUG_TRAIL_DASH_RE, "");
    void op.startCustomAcquire({
      ...(slug.length >= 3 ? { id: slug } : {}),
      title,
      bbox,
      ...(customBuildRouting ? { buildRouting: true } : {}),
    });
  }

  const installedRegions = useMemo(() => catalog?.filter(region => region.installed).length ?? 0, [catalog]);
  const catalogIDs = useMemo(() => new Set((catalog ?? []).map(region => region.id)), [catalog]);
  const customPreviewBounds = useMemo(() => parseBoundsOrNull(customBBox), [customBBox]);
  const activeCustomJob = useMemo(
    () => resolveActiveCustomJob(op.jobs, op.lastCustomJobID, catalogIDs),
    [op.jobs, op.lastCustomJobID, catalogIDs],
  );
  const showCustomForm = Boolean(customOpen || activeCustomJob);

  return (
    <div>
      <SectionHeader
        title="Offline Region Catalog"
        count={filteredCatalog?.length}
        action={(
          <div className="flex items-center gap-2.5">
            {catalog && (
              <span className="num text-[12px] text-fg-3 max-sm:hidden">
                {installedRegions} of {catalog.length} installed
              </span>
            )}
            <button
              id="custom-region-toggle"
              type="button"
              aria-expanded={customOpen}
              aria-controls="custom-acquire-form"
              onClick={() => {
                setCustomOpen(!customOpen);
                op.setCustomError("");
              }}
              className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
            >
              {customOpen ? "Close Custom" : "+ Custom BBox"}
            </button>
          </div>
        )}
      />

      {showCustomForm && (
        <CustomRegionForm
          customTitle={customTitle}
          onCustomTitle={setCustomTitle}
          customBBox={customBBox}
          onCustomBBox={setCustomBBox}
          customBuildRouting={customBuildRouting}
          onCustomBuildRouting={setCustomBuildRouting}
          customPreviewBounds={customPreviewBounds}
          customBusy={op.customBusy}
          customError={op.customError}
          activeCustomJob={activeCustomJob}
          customJobLogs={activeCustomJob ? op.logsByJob[activeCustomJob.id] ?? null : null}
          customJobLogsOpen={Boolean(activeCustomJob && op.openLogs[activeCustomJob.id])}
          onStartBBoxDraw={onStartBBoxDraw}
          onPreview={onPreview}
          onSubmit={submitCustomRegion}
          onCancelJob={job => void op.handleCancel(job)}
          onRetryJob={job => void op.handleRetry(job)}
          onToggleJobLogs={op.toggleLogs}
        />
      )}

      <CatalogGridBody catalog={catalog} filteredCatalog={filteredCatalog} op={op} onPreview={onPreview} />
    </div>
  );
}

function CatalogGridBody({
  catalog,
  filteredCatalog,
  op,
  onPreview,
}: {
  catalog: CatalogRegion[] | null;
  filteredCatalog: CatalogRegion[] | null;
  op: ReturnType<typeof useLibraryOperator>;
  onPreview(bounds: Bounds, title: string): void;
}) {
  if (catalog === null) {
    return <p id="catalog-status" className="m-0 px-1 text-[13.5px] text-fg-2">The regional catalog is not enabled on this rig.</p>;
  }
  if (filteredCatalog && filteredCatalog.length === 0) {
    return <p className="m-0 px-1 text-[13px] text-fg-3">No catalog regions match the current filter.</p>;
  }
  return (
    <ul id="catalog-list" className="m-0 grid list-none gap-3.5 p-0 md:grid-cols-2">
      {(filteredCatalog ?? []).map(region => {
        const job = op.latestJobByRegion.get(region.id) ?? null;
        return (
          <RegionRow
            key={region.id}
            region={region}
            job={job}
            logs={job ? op.logsByJob[job.id] ?? null : null}
            logsOpen={Boolean(job && op.openLogs[job.id])}
            busy={op.busyRegion === region.id}
            error={op.regionErrors[region.id] ?? ""}
            onPreview={onPreview}
            onAcquire={() => void op.startAcquire(region.id)}
            onCancel={() => job && void op.handleCancel(job)}
            onRetry={() => job && void op.handleRetry(job)}
            onToggleLogs={() => job && op.toggleLogs(job)}
          />
        );
      })}
    </ul>
  );
}

export function CustomRegionForm({
  customTitle,
  onCustomTitle,
  customBBox,
  onCustomBBox,
  customBuildRouting,
  onCustomBuildRouting,
  customPreviewBounds,
  customBusy,
  customError,
  activeCustomJob,
  customJobLogs,
  customJobLogsOpen,
  onStartBBoxDraw,
  onPreview,
  onSubmit,
  onCancelJob,
  onRetryJob,
  onToggleJobLogs,
}: {
  customTitle: string;
  onCustomTitle(next: string): void;
  customBBox: string;
  onCustomBBox(next: string): void;
  customBuildRouting: boolean;
  onCustomBuildRouting(next: boolean): void;
  customPreviewBounds: Bounds | null;
  customBusy: boolean;
  customError: string;
  activeCustomJob: OperatorJob | null;
  customJobLogs: JobLogs | null;
  customJobLogsOpen: boolean;
  onStartBBoxDraw?(): void;
  onPreview(bounds: Bounds, title: string): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  onCancelJob(job: OperatorJob): void;
  onRetryJob(job: OperatorJob): void;
  onToggleJobLogs(job: OperatorJob): void;
}) {
  const jobRunning = Boolean(activeCustomJob && isJobActive(activeCustomJob.status));
  const submitLabel = customBusy ? "Starting…" : jobRunning ? "Acquiring…" : "Acquire";
  const previewLabel = customTitle.trim() || "Custom region";

  return (
    <form
      id="custom-acquire-form"
      onSubmit={onSubmit}
      noValidate
      className="inset-group mb-3.5 flex flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong className="text-[14px] font-semibold tracking-[-0.012em] text-fg">Acquire Custom Region</strong>
          <p className="m-0 text-[12px] text-fg-3">Build offline vector tiles and place search for any WGS84 box up to 6° × 6°.</p>
        </div>
        <div className="flex items-center gap-1.5">
          {customPreviewBounds && (
            <button
              type="button"
              className="btn btn-sm btn-subtle"
              onClick={() => onPreview(customPreviewBounds, previewLabel)}
            >
              Show on Map
            </button>
          )}
          {onStartBBoxDraw && (
            <button id="custom-draw-bbox-btn" type="button" className="btn btn-sm" onClick={onStartBBoxDraw}>
              Draw on Map
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        {customPreviewBounds && (
          <CoverageMiniMap bounds={customPreviewBounds} installed={false} label={previewLabel} />
        )}
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]">
          <input
            id="custom-region-title"
            value={customTitle}
            onChange={event => onCustomTitle(event.currentTarget.value)}
            placeholder="Title, e.g. Chamonix or Fiordland"
            maxLength={120}
            autoComplete="off"
            aria-label="Custom region title"
            className="field-input"
          />
          <input
            id="custom-region-bbox"
            value={customBBox}
            onChange={event => onCustomBBox(event.currentTarget.value)}
            placeholder="west, south, east, north (e.g. 168.35, -45.25, 169.10, -44.80)"
            autoComplete="off"
            aria-label="Custom region WGS84 bounding box (west, south, east, north)"
            className="field-input num"
          />
          <button
            id="custom-region-submit"
            type="submit"
            disabled={customBusy || jobRunning}
            className="btn btn-sm btn-primary h-[34px]"
          >
            <Download size={13.5} />
            {submitLabel}
          </button>
        </div>
      </div>

      <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-fg-2 select-none">
        <input
          id="custom-region-routing"
          type="checkbox"
          checked={customBuildRouting}
          onChange={event => onCustomBuildRouting(event.currentTarget.checked)}
          className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
        />
        <span>Build routing graph (offline Valhalla tiles when available)</span>
      </label>

      {customError && <p id="custom-region-error" role="alert" className="m-0 text-[12px] text-danger-fg">{customError}</p>}

      {activeCustomJob && (
        <JobProgressBox
          label={customTitle.trim() || activeCustomJob.regionId || "Custom region"}
          job={activeCustomJob}
          logs={customJobLogs}
          logsOpen={customJobLogsOpen}
          onCancel={() => onCancelJob(activeCustomJob)}
          onRetry={() => onRetryJob(activeCustomJob)}
          onToggleLogs={() => onToggleJobLogs(activeCustomJob)}
        />
      )}
    </form>
  );
}

export const RegionRow = memo(function RegionRow({ region, job, logs, logsOpen, busy, error, onPreview, onAcquire, onCancel, onRetry, onToggleLogs }: {
  region: CatalogRegion;
  job: OperatorJob | null;
  logs: JobLogs | null;
  logsOpen: boolean;
  busy: boolean;
  error: string;
  onPreview(bounds: Bounds, title: string): void;
  onAcquire(): void;
  onCancel(): void;
  onRetry(): void;
  onToggleLogs(): void;
}) {
  const active = Boolean(job && isJobActive(job.status));
  const actionLabel = regionActionLabel(busy, active, region.installed);

  return (
    <li
      data-region-id={region.id}
      data-installed={String(region.installed)}
      className="catalog-card inset-group flex min-w-0 flex-col justify-between gap-3.5 p-4"
    >
      <div className="flex min-w-0 items-start gap-3.5">
        <CoverageMiniMap bounds={region.bounds} installed={region.installed} label={region.name} />
        <RegionCardBody
          region={region}
          job={job}
          logs={logs}
          logsOpen={logsOpen}
          error={error}
          onCancel={onCancel}
          onRetry={onRetry}
          onToggleLogs={onToggleLogs}
        />
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line/70 pt-2.5">
        <button type="button" className="catalog-preview-btn btn btn-sm btn-subtle" onClick={() => onPreview(region.bounds, region.name)}>
          Show on Map
        </button>
        <button
          type="button"
          data-acquire-region={region.id}
          disabled={busy || active}
          className={cx("catalog-acquire-btn btn btn-sm", !region.installed && "btn-primary")}
          onClick={onAcquire}
        >
          {!region.installed && <Download size={13.5} />}
          {actionLabel}
        </button>
      </div>
    </li>
  );
});

const RegionCardBody = memo(function RegionCardBody({
  region,
  job,
  logs,
  logsOpen,
  error,
  onCancel,
  onRetry,
  onToggleLogs,
}: {
  region: CatalogRegion;
  job: OperatorJob | null;
  logs: JobLogs | null;
  logsOpen: boolean;
  error: string;
  onCancel(): void;
  onRetry(): void;
  onToggleLogs(): void;
}) {
  const installedLayers = useMemo(() => new Set(region.installedLayers ?? []), [region.installedLayers]);
  const hasAnyInstalled = region.installed || installedLayers.size > 0;
  const boundsLine = useMemo(
    () => (hasAnyInstalled
      ? `${formatBounds(region.bounds)} · est. ${formatBytes(region.estimatedBytes)}`
      : formatBounds(region.bounds)),
    [hasAnyInstalled, region.bounds, region.estimatedBytes],
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-fg">{region.name}</strong>
        <RegionCoverageBadge installed={region.installed} partialCount={installedLayers.size} estimatedBytes={region.estimatedBytes} />
      </div>

      <p className="m-0 text-[13px] leading-snug text-fg-2">{region.subtitle}</p>
      <p className="num m-0 text-[11.5px] text-fg-3">{boundsLine}</p>

      {region.datasets && region.datasets.length > 0 && (
        <RegionDatasetsSummary datasets={region.datasets} installedLayers={installedLayers} />
      )}

      {region.recipeCommand && (
        <div className="mt-1 max-w-full">
          <CopyChip text={region.recipeCommand} className="recipe-chip" label={`Copy prep command for ${region.name}`} />
        </div>
      )}

      {job && (
        <JobProgressBox
          label={region.name}
          job={job}
          logs={logs}
          logsOpen={logsOpen}
          onCancel={onCancel}
          onRetry={onRetry}
          onToggleLogs={onToggleLogs}
        />
      )}

      {error && <p role="alert" className="region-acquire-error m-0 text-[12px] leading-snug text-danger-fg">{error}</p>}
    </div>
  );
});

function RegionCoverageBadge({ installed, partialCount, estimatedBytes }: {
  installed: boolean;
  partialCount: number;
  estimatedBytes: number;
}) {
  if (installed) return <Badge tone="ok">Installed</Badge>;
  if (partialCount > 0) return <Badge tone="warn">Partial coverage</Badge>;
  return <span className="num text-[12px] text-fg-3">~{formatBytes(estimatedBytes)}</span>;
}

const RegionDatasetsSummary = memo(function RegionDatasetsSummary({ datasets, installedLayers }: {
  datasets: CatalogDataset[];
  installedLayers: Set<string>;
}) {
  return (
    <p className="m-0 text-[12px] leading-relaxed text-fg-3">
      {datasets.map((dataset, idx) => {
        const ready = dataset.installed;
        const partial = !ready && installedLayers.has(dataset.role);
        const title = `${dataset.title} · ${formatBytes(dataset.estimatedBytes)} · ${dataset.license}${partial ? " · Partial coverage" : ""}`;
        return (
          <span
            key={dataset.role}
            data-ready={String(ready)}
            title={title}
            className={cx(ready ? "font-medium text-fg-2" : "text-fg-3")}
          >
            {idx > 0 && <span className="mx-1.5 text-fg-3/60">·</span>}
            {roleLabel(dataset.role)}{partial ? " (partial)" : ""}
          </span>
        );
      })}
    </p>
  );
});

export const JobProgressBox = memo(function JobProgressBox({ label, job, logs, logsOpen, onCancel, onRetry, onToggleLogs }: {
  label: string;
  job: OperatorJob;
  logs: JobLogs | null;
  logsOpen: boolean;
  onCancel(): void;
  onRetry(): void;
  onToggleLogs(): void;
}) {
  const active = isJobActive(job.status);
  const canRetry = job.status === "failed" || job.status === "canceled" || job.status === "cancelled";
  const barColor = job.status === "failed" ? "bg-danger" : isJobCompleted(job.status) ? "bg-ok" : "bg-accent";
  const logText = logs ? (logs.lines.length ? logs.lines.join("\n") : "Waiting for output…") : "Loading job logs…";

  return (
    <div
      data-job-id={job.id}
      data-job-status={job.status}
      className="region-job-box mt-1.5 flex flex-col gap-2 rounded-[12px] bg-panel-2 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Badge tone={jobTone(job.status)} className="job-status-badge">{job.status}</Badge>
          <span className="job-stage min-w-0 truncate text-[12px] text-fg-2">{job.stage}</span>
        </div>
        <span className="job-progress-pct num shrink-0 text-[12px] font-semibold text-fg">{job.progress}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={`${label} download progress`}
        aria-valuenow={job.progress}
        aria-valuemin={0}
        aria-valuemax={100}
        className="job-progress-bar h-1.5 overflow-hidden rounded-full bg-panel-3"
      >
        <span className={cx("block h-full rounded-full transition-[width] duration-300", barColor)} style={{ width: `${job.progress}%` }} />
      </div>
      {job.error && <p role="alert" className="job-error m-0 text-[11.5px] leading-snug text-danger-fg">{job.error}</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-expanded={logsOpen} className="job-logs-toggle btn btn-sm btn-ghost px-2.5" onClick={onToggleLogs}>
          {logsOpen ? "Hide Logs" : "Logs"}
        </button>
        {active && job.cancelable && (
          <button type="button" className="job-cancel-btn btn btn-sm ml-auto text-danger-fg" onClick={onCancel}>
            Cancel
          </button>
        )}
        {canRetry && (
          <button type="button" className="job-retry-btn btn btn-sm ml-auto" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
      {logsOpen && <JobLogsTail text={logText} />}
    </div>
  );
});

const JobLogsTail = memo(function JobLogsTail({ text }: { text: string }) {
  const ref = useRef<HTMLPreElement>(null);
  const followTail = useRef(true);
  useEffect(() => {
    const element = ref.current;
    if (element && followTail.current) element.scrollTop = element.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={ref}
      onScroll={event => {
        const element = event.currentTarget;
        followTail.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
      className="job-logs-tail num m-0 max-h-36 overflow-y-auto whitespace-pre-wrap break-all rounded-[10px] bg-panel-solid p-2.5 text-[11px] leading-relaxed text-fg-2"
    >
      {text}
    </pre>
  );
});
