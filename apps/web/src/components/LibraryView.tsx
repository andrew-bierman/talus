import { ArrowLeft, DownloadCloud, HardDrive, KeyRound, MapPinned, RotateCcw, Square, Terminal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  api, APIError, isJobActive, isJobCompleted, readOperatorToken, writeOperatorToken,
  type Bounds, type CatalogRegion, type CollectionSummary, type JobLogs, type LibraryEntry, type OperatorJob,
} from "../lib/api";
import { formatBounds, formatBytes, roleLabel } from "../lib/geo";
import { Badge, CopyChip, cx, Message, SectionHeader, StatusDot } from "./ui";

const ROLE_ORDER = ["basemap", "terrain", "imagery", "contours", "land-management", "mvum", "overlay", ""];

export function LibraryView({ entries, unavailable, collections, activeCollection, catalog, onPreview, onAcquired, onClose }: {
  entries: LibraryEntry[];
  unavailable: number;
  collections: CollectionSummary[] | null;
  activeCollection: CollectionSummary | undefined;
  catalog: CatalogRegion[] | null;
  onPreview(bounds: Bounds, title: string): void;
  onAcquired(): void;
  onClose(): void;
}) {
  const [token, setToken] = useState<string>(readOperatorToken);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState<string>(token);
  const [tokenHint, setTokenHint] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [pendingRegion, setPendingRegion] = useState<string | null>(null);

  const [jobs, setJobs] = useState<Record<string, OperatorJob>>({});
  const [logsByJob, setLogsByJob] = useState<Record<string, JobLogs>>({});
  const [openLogs, setOpenLogs] = useState<Record<string, boolean>>({});
  const [busyRegion, setBusyRegion] = useState<string | null>(null);
  const [regionErrors, setRegionErrors] = useState<Record<string, string>>({});
  const activeJobIDsRef = useRef<Set<string>>(new Set());
  const tokenInputRef = useRef<HTMLInputElement>(null);

  const mergeJobs = useCallback((list: OperatorJob[]) => {
    setJobs(current => {
      const next = { ...current };
      let newlyCompleted = false;
      for (const job of list) {
        if (!job.id) continue;
        if (activeJobIDsRef.current.has(job.id) && isJobCompleted(job.status)) {
          newlyCompleted = true;
          activeJobIDsRef.current.delete(job.id);
        } else if (isJobActive(job.status)) {
          activeJobIDsRef.current.add(job.id);
        } else {
          activeJobIDsRef.current.delete(job.id);
        }
        next[job.id] = job;
      }
      if (newlyCompleted) queueMicrotask(onAcquired);
      return next;
    });
  }, [onAcquired]);

  const fetchLogs = useCallback(async (jobID: string, authToken: string) => {
    try {
      const log = await api.jobLogs(jobID, authToken);
      setLogsByJob(current => ({ ...current, [jobID]: log }));
    } catch {
      // Keep previous log lines if log endpoint is transiently unavailable.
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    api.operatorJobs(token).then(mergeJobs, () => {});
  }, [token, mergeJobs]);

  const hasActiveJobs = useMemo(() => Object.values(jobs).some(job => isJobActive(job.status)), [jobs]);
  const openLogIDs = useMemo(() => Object.entries(openLogs).filter(([, open]) => open).map(([id]) => id), [openLogs]);

  useEffect(() => {
    if (!token || (!hasActiveJobs && openLogIDs.length === 0)) return;
    const timer = setInterval(() => {
      api.operatorJobs(token).then(mergeJobs, () => {});
      for (const id of openLogIDs) void fetchLogs(id, token);
    }, 900);
    return () => clearInterval(timer);
  }, [token, hasActiveJobs, openLogIDs, mergeJobs, fetchLogs]);

  const startAcquire = useCallback(async (regionID: string, authToken = token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      setPendingRegion(regionID);
      setTokenOpen(true);
      setTokenHint({ text: "Enter TALUS_OPERATOR_TOKEN to authorize regional downloads.", error: false });
      setTimeout(() => tokenInputRef.current?.focus(), 20);
      return;
    }
    setBusyRegion(regionID);
    setRegionErrors(current => ({ ...current, [regionID]: "" }));
    try {
      const job = await api.acquireRegion(regionID, trimmed);
      const tagged = job.regionId ? job : { ...job, regionId: regionID };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      mergeJobs([tagged]);
      if (isJobCompleted(tagged.status)) onAcquired();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not start regional download.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        setPendingRegion(regionID);
        setTokenOpen(true);
        setTokenHint({ text: message, error: true });
      } else {
        setRegionErrors(current => ({ ...current, [regionID]: message }));
      }
    } finally {
      setBusyRegion(current => (current === regionID ? null : current));
    }
  }, [token, mergeJobs, onAcquired]);

  function saveToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formValue = String(new FormData(event.currentTarget).get("token") ?? tokenDraft).trim();
    setTokenDraft(formValue);
    setToken(formValue);
    writeOperatorToken(formValue);
    setTokenHint(formValue ? { text: "Saved operator token for this browser session.", error: false } : { text: "Cleared operator token.", error: false });
    setTokenOpen(false);
    if (formValue && pendingRegion) {
      const target = pendingRegion;
      setPendingRegion(null);
      void startAcquire(target, formValue);
    }
  }

  async function handleCancel(job: OperatorJob) {
    try {
      const updated = await api.cancelJob(job.id, token);
      mergeJobs([{ ...job, ...updated, regionId: updated.regionId || job.regionId }]);
      if (openLogs[job.id]) void fetchLogs(job.id, token);
    } catch (error) {
      setRegionErrors(current => ({ ...current, [job.regionId]: error instanceof Error ? error.message : "Cancel failed." }));
    }
  }

  async function handleRetry(job: OperatorJob) {
    setRegionErrors(current => ({ ...current, [job.regionId]: "" }));
    try {
      const nextJob = await api.retryJob(job.id, token);
      const tagged = nextJob.regionId ? nextJob : { ...nextJob, regionId: job.regionId };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      mergeJobs([tagged]);
      if (openLogs[job.id] && tagged.id !== job.id) {
        setOpenLogs(current => ({ ...current, [job.id]: false, [tagged.id]: true }));
        void fetchLogs(tagged.id, token);
      }
    } catch (error) {
      setRegionErrors(current => ({ ...current, [job.regionId]: error instanceof Error ? error.message : "Retry failed." }));
    }
  }

  function toggleLogs(job: OperatorJob) {
    const nextOpen = !openLogs[job.id];
    setOpenLogs(current => ({ ...current, [job.id]: nextOpen }));
    if (nextOpen && token) void fetchLogs(job.id, token);
  }

  // Pick the newest acquire job per catalog region.
  const latestJobByRegion = useMemo(() => {
    const map = new Map<string, OperatorJob>();
    const ordered = Object.values(jobs)
      .filter(job => job.regionId && (job.kind === "acquire" || !job.kind))
      .sort((a, b) => (a.startedAt || a.id).localeCompare(b.startedAt || b.id));
    for (const job of ordered) map.set(job.regionId, job);
    return map;
  }, [jobs]);

  const installedBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const byRole = new Map<string, { count: number; bytes: number }>();
  for (const entry of entries) {
    const role = entry.role || (entry.format === "geojson" ? "overlay" : "basemap");
    const bucket = byRole.get(role) ?? { count: 0, bytes: 0 };
    byRole.set(role, { count: bucket.count + 1, bytes: bucket.bytes + entry.bytes });
  }
  const sorted = [...entries].sort((a, b) => ROLE_ORDER.indexOf(a.role ?? "") - ROLE_ORDER.indexOf(b.role ?? ""));
  const installedRegions = catalog?.filter(region => region.installed).length ?? 0;

  return (
    <section id="view-library" aria-label="Library and catalog" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-8 px-5 py-6 sm:px-8 sm:py-8">
        <header className="relative flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow m-0">Library</p>
            <h1 className="m-0 mt-1 text-[22px] font-semibold tracking-tight">Installed maps &amp; regional catalog</h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              id="operator-token-toggle"
              type="button"
              aria-expanded={tokenOpen}
              aria-controls="operator-token-panel"
              onClick={() => setTokenOpen(!tokenOpen)}
              className={cx("btn", tokenOpen && "border-accent")}
            >
              <StatusDot state={token ? "ok" : "off"} />
              <KeyRound size={13} />
              {token ? "Token active" : "Operator token"}
            </button>
            <button type="button" className="btn" onClick={onClose}><ArrowLeft size={14} /> Back to map</button>
          </div>

          {tokenOpen && (
            <form
              id="operator-token-panel"
              onSubmit={saveToken}
              noValidate
              className="float-panel absolute right-0 top-full z-40 mt-2 flex w-[min(340px,100%)] flex-col gap-2 bg-panel-solid p-3.5"
            >
              <span className="text-[12.5px] font-semibold">Operator authorization</span>
              <p className="m-0 text-[11.5px] leading-snug text-fg-3">
                Matches <code className="num">TALUS_OPERATOR_TOKEN</code> on this rig. Kept in session storage only.
              </p>
              <input
                id="operator-token-input"
                ref={tokenInputRef}
                name="token"
                type="password"
                value={tokenDraft}
                onChange={event => setTokenDraft(event.currentTarget.value)}
                placeholder="Bearer token"
                autoComplete="off"
                aria-label="Operator bearer token"
                className="field-input num"
              />
              <div className="flex items-center justify-end gap-1.5">
                {token && (
                  <button
                    id="operator-token-clear"
                    type="button"
                    className="btn btn-sm btn-ghost mr-auto"
                    onClick={() => {
                      setTokenDraft("");
                      setToken("");
                      writeOperatorToken("");
                      setTokenHint({ text: "Cleared operator token.", error: false });
                    }}
                  >
                    Clear
                  </button>
                )}
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTokenOpen(false)}>Cancel</button>
                <button id="operator-token-save" type="submit" className="btn btn-sm btn-primary">Save token</button>
              </div>
              <Message id="operator-token-status" text={tokenHint.text} error={tokenHint.error} />
            </form>
          )}
        </header>

        <div id="storage-summary" className="rounded-xl border border-line bg-panel-solid p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <span className="flex items-center gap-2 text-[13px] font-semibold"><HardDrive size={15} className="text-fg-3" /> On this rig</span>
            <span className="num text-[13px] text-fg-2">
              <span id="status">{entries.length === 1 ? "1 archive" : `${entries.length} archives`}</span> · {formatBytes(installedBytes)}
              {unavailable > 0 && <span className="text-danger"> · {unavailable} unavailable</span>}
            </span>
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
            {[...byRole].map(([role, bucket], index) => (
              <span key={role} style={{ width: `${(bucket.bytes / Math.max(1, installedBytes)) * 100}%`, opacity: 1 - index * 0.11 }} className="bg-accent first:rounded-l-full last:rounded-r-full" />
            ))}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1">
            {[...byRole].map(([role, bucket]) => (
              <span key={role} className="text-[12px] text-fg-2">
                {roleLabel(role)} <span className="num text-fg-3">{formatBytes(bucket.bytes)}</span>
              </span>
            ))}
          </div>
        </div>

        <div>
          <SectionHeader title="Installed archives" count={entries.length} />
          {entries.length === 0 ? (
            <p className="m-0 text-[13px] text-fg-2">Import a PMTiles archive to start exploring.</p>
          ) : (
            <ul id="archive-grid" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3 p-0">
              {sorted.map(entry => (
                <li key={entry.id} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-solid p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-[13.5px] font-semibold leading-tight">{entry.title}</strong>
                    <Badge>{roleLabel(entry.role, entry.format)}</Badge>
                  </div>
                  <p className="num m-0 text-[11.5px] text-fg-3">{formatBytes(entry.bytes)}{entry.maxZoom ? ` · z${entry.minZoom ?? 0}–${entry.maxZoom}` : ""}{entry.vintage ? ` · ${entry.vintage}` : ""}</p>
                  <p className="num m-0 text-[11.5px] text-fg-3">{formatBounds(entry.bounds)}</p>
                  <div className="mt-auto flex items-center justify-between gap-2 pt-1">
                    <span className="truncate text-[11.5px] text-fg-3">{entry.license}</span>
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => onPreview(entry.bounds, entry.title)}>
                      <MapPinned size={12} /> Coverage
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {collections && collections.length > 0 && (
          <div>
            <SectionHeader title="Collections" count={collections.length} />
            <ul id="collection-list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3 p-0">
              {collections.map(collection => (
                <li key={collection.key} data-collection-state={collection.state} className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel-solid p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-[13.5px] font-semibold">{collection.title || collection.id} <span className="num font-normal text-fg-3">{collection.version}</span></strong>
                    <Badge tone={collection.state === "active" ? "ok" : "neutral"}>{collection.state}</Badge>
                  </div>
                  <p className="num m-0 text-[11.5px] text-fg-3">
                    {formatBytes(collection.installedBytes || collection.totalBytes)}{collection.vintage ? ` · ${collection.vintage}` : ""}
                    {collection.key === activeCollection?.key ? " · serving" : ""}
                  </p>
                  {collection.usableLayers && collection.usableLayers.length > 0 && (
                    <p className="m-0 text-[11.5px] text-fg-2">{collection.usableLayers.map(layer => roleLabel(layer)).join(" · ")}</p>
                  )}
                  {collection.missingDependencies && collection.missingDependencies.length > 0 && (
                    <p className="m-0 text-[11.5px] text-warn">{collection.missingDependencies.map(dep => `${dep.name}: ${dep.reason}`).join(" · ")}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <SectionHeader
            title="Western US backcountry catalog"
            count={catalog?.length}
            action={catalog && <span className="text-[12px] text-fg-3">{installedRegions} of {catalog.length} with full basemaps</span>}
          />
          {catalog === null ? (
            <p id="catalog-status" className="m-0 text-[13px] text-fg-2">The regional catalog is not enabled on this rig.</p>
          ) : (
            <ul id="catalog-list" className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3 p-0">
              {catalog.map(region => {
                const job = latestJobByRegion.get(region.id) ?? null;
                return (
                  <RegionCard
                    key={region.id}
                    region={region}
                    job={job}
                    logs={job ? logsByJob[job.id] ?? null : null}
                    logsOpen={Boolean(job && openLogs[job.id])}
                    busy={busyRegion === region.id}
                    error={regionErrors[region.id] ?? ""}
                    onPreview={onPreview}
                    onAcquire={() => void startAcquire(region.id)}
                    onCancel={() => job && void handleCancel(job)}
                    onRetry={() => job && void handleRetry(job)}
                    onToggleLogs={() => job && toggleLogs(job)}
                  />
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

function jobTone(status: string): "neutral" | "ok" | "warn" | "danger" | "accent" {
  if (isJobCompleted(status)) return "ok";
  if (isJobActive(status)) return "accent";
  if (status === "canceled" || status === "cancelled") return "warn";
  if (status === "failed") return "danger";
  return "neutral";
}

function RegionCard({ region, job, logs, logsOpen, busy, error, onPreview, onAcquire, onCancel, onRetry, onToggleLogs }: {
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
  const installedLayers = new Set(region.installedLayers ?? []);
  const active = Boolean(job && isJobActive(job.status));
  const canRetry = Boolean(job && (job.status === "failed" || job.status === "canceled" || job.status === "cancelled"));

  return (
    <li data-region-id={region.id} data-installed={String(region.installed)} className={cx("catalog-card flex min-w-0 flex-col gap-2.5 rounded-xl border bg-panel-solid p-4", region.installed ? "border-ok/50" : "border-line")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <strong className="block text-[14.5px] font-semibold leading-tight">{region.name}</strong>
          <p className="m-0 mt-1 text-[12px] leading-snug text-fg-3">{region.subtitle}</p>
        </div>
        {region.installed ? <Badge tone="ok">Full basemap</Badge> : installedLayers.size > 0 ? <Badge tone="warn">Partial coverage</Badge> : <Badge className="num">~{formatBytes(region.estimatedBytes)}</Badge>}
      </div>
      <p className="num m-0 text-[11.5px] text-fg-3">{formatBounds(region.bounds)}{installedLayers.size > 0 ? ` · est. ${formatBytes(region.estimatedBytes)}` : ""}</p>
      {region.datasets && region.datasets.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {region.datasets.map(dataset => {
            const ready = dataset.installed;
            const partial = !ready && installedLayers.has(dataset.role);
            return (
              <span
                key={dataset.role}
                data-ready={String(ready)}
                title={`${dataset.title} · ${formatBytes(dataset.estimatedBytes)} · ${dataset.license}${partial ? " · Partial coverage" : ""}`}
                className={cx("dataset-chip rounded-md border px-1.5 py-[1px] text-[11px]", ready ? "border-ok/40 bg-ok/10 text-fg" : "border-line text-fg-3")}
              >
                {roleLabel(dataset.role)}{partial ? " (partial)" : ""}
              </span>
            );
          })}
        </div>
      )}
      {region.recipeCommand && <CopyChip text={region.recipeCommand} className="recipe-chip" label={`Copy prep command for ${region.name}`} />}

      {job && (
        <div
          data-job-id={job.id}
          data-job-status={job.status}
          className="region-job-box flex flex-col gap-2 rounded-lg border border-line bg-panel-2 p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Badge tone={jobTone(job.status)} className="job-status-badge">{job.status}</Badge>
              <span className="job-stage min-w-0 truncate text-[11.5px] text-fg-2">{job.stage}</span>
            </div>
            <span className="job-progress-pct num shrink-0 text-[11.5px] font-semibold text-fg">{job.progress}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={`${region.name} download progress`}
            aria-valuenow={job.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            className="job-progress-bar h-1.5 overflow-hidden rounded-full bg-line"
          >
            <span
              className={cx(
                "block h-full rounded-full transition-[width] duration-300",
                job.status === "failed" ? "bg-danger" : isJobCompleted(job.status) ? "bg-ok" : "bg-accent",
              )}
              style={{ width: `${job.progress}%` }}
            />
          </div>
          {job.error && <p className="job-error m-0 text-[11px] leading-snug text-danger">{job.error}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-expanded={logsOpen}
              className="job-logs-toggle btn btn-sm btn-ghost px-2"
              onClick={onToggleLogs}
            >
              <Terminal size={12} /> {logsOpen ? "Hide logs" : "Logs"}
            </button>
            {active && job.cancelable && (
              <button type="button" className="job-cancel-btn btn btn-sm ml-auto text-danger" onClick={onCancel}>
                <Square size={11} /> Cancel
              </button>
            )}
            {canRetry && (
              <button type="button" className="job-retry-btn btn btn-sm ml-auto" onClick={onRetry}>
                <RotateCcw size={11} /> Retry
              </button>
            )}
          </div>
          {logsOpen && (
            <pre className="job-logs-tail num m-0 max-h-36 overflow-y-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-bg p-2 text-[10.5px] leading-relaxed text-fg-2">
              {logs ? (logs.lines.length ? logs.lines.join("\n") : "Waiting for output…") : "Loading job logs…"}
            </pre>
          )}
        </div>
      )}

      {error && <p className="region-acquire-error m-0 text-[11.5px] leading-snug text-danger">{error}</p>}

      <div className="mt-auto flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
        <button type="button" className="catalog-preview-btn btn btn-sm" onClick={() => onPreview(region.bounds, region.name)}>
          <MapPinned size={12} /> Preview coverage
        </button>
        <button
          type="button"
          data-acquire-region={region.id}
          disabled={busy || active}
          className={cx("catalog-acquire-btn btn btn-sm", !region.installed && "btn-primary")}
          onClick={onAcquire}
        >
          <DownloadCloud size={12} />
          {busy ? "Starting…" : active ? "Acquiring…" : region.installed ? "Re-acquire" : "Acquire"}
        </button>
      </div>
    </li>
  );
}
