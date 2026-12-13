import { useAtom } from "jotai";
import { ChevronRight, Download, Search, Trash, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  api, APIError, isJobActive, isJobCompleted, readOperatorToken,
  type Bounds, type CatalogRegion, type CollectionSummary, type JobLogs, type LibraryEntry, type OperatorJob,
} from "@/lib/api";
import { operatorTokenAtom } from "@/lib/atoms";
import { canonicalRole, conciseLayerTitle, formatBounds, formatBytes, parseBounds, roleLabel } from "@/lib/geo";
import {
  useAcquireCustomRegionMutation,
  useAcquireRegionMutation,
  useCancelJobMutation,
  useDeleteLibraryArchiveMutation,
  useOperatorJobsQuery,
  useRetryJobMutation,
} from "@/lib/queries";
import { CoverageMiniMap, groupArchivesByRegion } from "./CoverageMiniMap";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Badge, CopyChip, cx, Message, SectionHeader, Segmented, StatusDot } from "@/components/ui/primitives";

type CatalogFilter = "all" | "installed" | "available";

const STORAGE_ROLE_COLORS: Record<string, string> = {
  basemap: "#007aff",
  "land-management": "#34c759",
  terrain: "#ff9500",
  "elevation-dem": "#d97706",
  imagery: "#32ade6",
  contours: "#5856d6",
  mvum: "#ff3b30",
  overlay: "#af52de",
};

// macOS Sonoma / iPadOS 18 Inset Grouped Library & Offline Region Catalog.
export function LibraryView({
  entries,
  unavailable,
  collections,
  activeCollection,
  catalog,
  drawnBounds,
  onStartBBoxDraw,
  onPreview,
  onAcquired,
  onClose,
}: {
  entries: LibraryEntry[];
  unavailable: number;
  collections: CollectionSummary[] | null;
  activeCollection: CollectionSummary | undefined;
  catalog: CatalogRegion[] | null;
  drawnBounds?: Bounds | null;
  onStartBBoxDraw?(): void;
  onPreview(bounds: Bounds, title: string): void;
  onAcquired(): void;
  onClose(): void;
}) {
  const [token, setToken] = useAtom(operatorTokenAtom);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState<string>(() => readOperatorToken() || token);
  const [tokenHint, setTokenHint] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [pendingRegion, setPendingRegion] = useState<string | null>(null);
  const [pendingCustom, setPendingCustom] = useState<{ id?: string; title: string; bbox: Bounds; buildRouting?: boolean } | null>(null);
  const [pendingDeleteSHA, setPendingDeleteSHA] = useState<string | null>(null);

  const [customOpen, setCustomOpen] = useState<boolean>(Boolean(drawnBounds));
  const [customTitle, setCustomTitle] = useState("");
  const [customBBox, setCustomBBox] = useState<string>(() => (drawnBounds ? drawnBounds.map(n => n.toFixed(4)).join(", ") : ""));
  const [customBuildRouting, setCustomBuildRouting] = useState(false);
  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState("");
  const [lastCustomJobID, setLastCustomJobID] = useState<string | null>(null);

  const [confirmArchiveSHA, setConfirmArchiveSHA] = useState<string | null>(null);
  const [deletingArchiveSHA, setDeletingArchiveSHA] = useState<string | null>(null);
  const [storageStatus, setStorageStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });

  useEffect(() => {
    const stored = readOperatorToken();
    if (stored !== token) {
      setToken(stored);
      setTokenDraft(stored);
    }
  }, []);

  useEffect(() => {
    if (drawnBounds) {
      setCustomBBox(drawnBounds.map(n => n.toFixed(4)).join(", "));
      setCustomOpen(true);
    }
  }, [drawnBounds]);

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const [jobs, setJobs] = useState<Record<string, OperatorJob>>({});
  const [logsByJob, setLogsByJob] = useState<Record<string, JobLogs>>({});
  const [openLogs, setOpenLogs] = useState<Record<string, boolean>>({});
  const [busyRegion, setBusyRegion] = useState<string | null>(null);
  const [regionErrors, setRegionErrors] = useState<Record<string, string>>({});
  const activeJobIDsRef = useRef<Set<string>>(new Set());
  const tokenInputRef = useRef<HTMLInputElement>(null);

  const openLogIDs = useMemo(() => Object.entries(openLogs).filter(([, open]) => open).map(([id]) => id), [openLogs]);
  const hasLocalActiveJobs = useMemo(() => Object.values(jobs).some(job => isJobActive(job.status)), [jobs]);

  const jobsQuery = useOperatorJobsQuery(token, {
    forcePoll: hasLocalActiveJobs || openLogIDs.length > 0,
  });
  const acquireRegionMutation = useAcquireRegionMutation();
  const acquireCustomMutation = useAcquireCustomRegionMutation();
  const deleteArchiveMutation = useDeleteLibraryArchiveMutation();
  const cancelJobMutation = useCancelJobMutation();
  const retryJobMutation = useRetryJobMutation();

  const mergeJobs = useCallback((list: OperatorJob[]) => {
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
    }
    setJobs(current => {
      const next = { ...current };
      for (const job of list) {
        if (job.id) next[job.id] = job;
      }
      return next;
    });
    if (newlyCompleted) onAcquired();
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
    if (jobsQuery.data) mergeJobs(jobsQuery.data);
  }, [jobsQuery.data, mergeJobs]);

  useEffect(() => {
    if (!token || openLogIDs.length === 0) return;
    const timer = setInterval(() => {
      for (const id of openLogIDs) void fetchLogs(id, token);
    }, 900);
    return () => clearInterval(timer);
  }, [token, openLogIDs, fetchLogs]);

  const startAcquire = useCallback(async (regionID: string, authToken = readOperatorToken() || token) => {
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
      const job = await acquireRegionMutation.mutateAsync({ regionId: regionID, token: trimmed });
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
  }, [token, acquireRegionMutation, mergeJobs, onAcquired]);

  const startCustomAcquire = useCallback(async (payload: { id?: string; title: string; bbox: Bounds; buildRouting?: boolean }, authToken = readOperatorToken() || token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      setPendingCustom(payload);
      setTokenOpen(true);
      setTokenHint({ text: "Enter TALUS_OPERATOR_TOKEN to authorize custom region builds.", error: false });
      setTimeout(() => tokenInputRef.current?.focus(), 20);
      return;
    }
    setCustomBusy(true);
    setCustomError("");
    try {
      const job = await acquireCustomMutation.mutateAsync({ input: payload, token: trimmed });
      const tagged = job.regionId ? job : { ...job, regionId: payload.id || "custom" };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      setLastCustomJobID(tagged.id);
      mergeJobs([tagged]);
      if (isJobCompleted(tagged.status)) onAcquired();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not start custom region build.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        setPendingCustom(payload);
        setTokenOpen(true);
        setTokenHint({ text: message, error: true });
      } else {
        setCustomError(message);
      }
    } finally {
      setCustomBusy(false);
    }
  }, [token, acquireCustomMutation, mergeJobs, onAcquired]);

  function submitCustomRegion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = customTitle.trim();
    if (!title) {
      setCustomError("Enter a title for the custom region.");
      return;
    }
    let bbox: Bounds;
    try {
      bbox = parseBounds(customBBox);
    } catch (error) {
      setCustomError(error instanceof Error ? error.message : "Enter valid WGS84 west, south, east, north bounds.");
      return;
    }
    if (bbox[2] - bbox[0] > 6 || bbox[3] - bbox[1] > 6) {
      setCustomError("Custom region bounds must be 6° × 6° or smaller.");
      return;
    }
    setCustomError("");
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 46).replace(/-+$/, "");
    void startCustomAcquire({
      ...(slug.length >= 3 ? { id: slug } : {}),
      title,
      bbox,
      ...(customBuildRouting ? { buildRouting: true } : {}),
    });
  }

  const executeDeleteArchive = useCallback(async (sha256: string, authToken = readOperatorToken() || token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      setPendingDeleteSHA(sha256);
      setTokenOpen(true);
      setTokenHint({ text: "Enter TALUS_OPERATOR_TOKEN to delete archives from rig storage.", error: false });
      setTimeout(() => tokenInputRef.current?.focus(), 20);
      return;
    }
    setDeletingArchiveSHA(sha256);
    setStorageStatus({ text: "", error: false });
    try {
      const res = await deleteArchiveMutation.mutateAsync({ sha256, token: trimmed });
      setConfirmArchiveSHA(null);
      setStorageStatus({ text: `Deleted archive · freed ${formatBytes(res.freedBytes)}`, error: false });
      onAcquired();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not delete archive.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        setPendingDeleteSHA(sha256);
        setTokenOpen(true);
        setTokenHint({ text: message, error: true });
      } else {
        setConfirmArchiveSHA(null);
        setStorageStatus({ text: message, error: true });
      }
    } finally {
      setDeletingArchiveSHA(current => (current === sha256 ? null : current));
    }
  }, [token, deleteArchiveMutation, onAcquired]);

  function saveToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formValue = String(new FormData(event.currentTarget).get("token") ?? tokenDraft).trim();
    setTokenDraft(formValue);
    setToken(formValue);
    setTokenHint(formValue ? { text: "Saved operator token for this browser session.", error: false } : { text: "Cleared operator token.", error: false });
    setTokenOpen(false);
    if (formValue && pendingRegion) {
      const target = pendingRegion;
      setPendingRegion(null);
      void startAcquire(target, formValue);
    } else if (formValue && pendingCustom) {
      const custom = pendingCustom;
      setPendingCustom(null);
      void startCustomAcquire(custom, formValue);
    } else if (formValue && pendingDeleteSHA) {
      const targetSHA = pendingDeleteSHA;
      setPendingDeleteSHA(null);
      void executeDeleteArchive(targetSHA, formValue);
    }
  }

  async function handleCancel(job: OperatorJob) {
    try {
      const updated = await cancelJobMutation.mutateAsync({ job, token });
      mergeJobs([{ ...job, ...updated, regionId: updated.regionId || job.regionId }]);
      if (openLogs[job.id]) void fetchLogs(job.id, token);
    } catch (error) {
      setRegionErrors(current => ({ ...current, [job.regionId]: error instanceof Error ? error.message : "Cancel failed." }));
    }
  }

  async function handleRetry(job: OperatorJob) {
    setRegionErrors(current => ({ ...current, [job.regionId]: "" }));
    try {
      const nextJob = await retryJobMutation.mutateAsync({ job, token });
      const tagged = nextJob.regionId ? nextJob : { ...nextJob, regionId: job.regionId };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      mergeJobs([tagged]);
      if (openLogs[job.id] && tagged.id !== job.id) {
        setOpenLogs(current => ({ ...current, [job.id]: false, [tagged.id]: true }));
        void fetchLogs(tagged.id, token);
      }
      if (lastCustomJobID === job.id) setLastCustomJobID(tagged.id);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Retry failed.";
      if (lastCustomJobID === job.id) setCustomError(msg);
      else setRegionErrors(current => ({ ...current, [job.regionId]: msg }));
    }
  }

  function toggleLogs(job: OperatorJob) {
    const nextOpen = !openLogs[job.id];
    setOpenLogs(current => ({ ...current, [job.id]: nextOpen }));
    if (nextOpen && token) void fetchLogs(job.id, token);
  }

  const latestJobByRegion = useMemo(() => {
    const map = new Map<string, OperatorJob>();
    const ordered = Object.values(jobs)
      .filter(job => job.regionId && (job.kind === "acquire" || !job.kind))
      .sort((a, b) => (a.startedAt || a.id).localeCompare(b.startedAt || b.id));
    for (const job of ordered) map.set(job.regionId, job);
    return map;
  }, [jobs]);

  const installedBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const byRole = useMemo(() => {
    const map = new Map<string, { count: number; bytes: number }>();
    for (const entry of entries) {
      const role = canonicalRole(entry.role, entry.format, entry.title);
      const bucket = map.get(role) ?? { count: 0, bytes: 0 };
      map.set(role, { count: bucket.count + 1, bytes: bucket.bytes + entry.bytes });
    }
    return map;
  }, [entries]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredEntries = useMemo(() => {
    if (filter === "available") return [];
    if (!normalizedQuery) return entries;
    return entries.filter(entry =>
      `${entry.title} ${entry.id} ${roleLabel(entry.role, entry.format)} ${entry.license}`.toLowerCase().includes(normalizedQuery),
    );
  }, [entries, filter, normalizedQuery]);

  const archiveGroups = useMemo(
    () => groupArchivesByRegion(filteredEntries, catalog),
    [filteredEntries, catalog],
  );

  const filteredCatalog = useMemo(() => {
    if (!catalog) return null;
    return catalog.filter(region => {
      if (filter === "installed" && !region.installed) return false;
      if (filter === "available" && region.installed) return false;
      if (!normalizedQuery) return true;
      const dsText = (region.datasets ?? []).map(ds => `${ds.role} ${roleLabel(ds.role)} ${ds.title}`).join(" ");
      return `${region.name} ${region.subtitle} ${region.id} ${dsText}`.toLowerCase().includes(normalizedQuery);
    });
  }, [catalog, filter, normalizedQuery]);

  const installedRegions = catalog?.filter(region => region.installed).length ?? 0;
  const catalogIDs = useMemo(() => new Set((catalog ?? []).map(region => region.id)), [catalog]);
  const customPreviewBounds = useMemo<Bounds | null>(() => {
    try {
      return parseBounds(customBBox);
    } catch {
      return null;
    }
  }, [customBBox]);
  const activeCustomJob = useMemo<OperatorJob | null>(() => {
    if (lastCustomJobID && jobs[lastCustomJobID]) return jobs[lastCustomJobID]!;
    const nonCatalog = Object.values(jobs)
      .filter(job => (job.kind === "acquire" || !job.kind) && (!job.regionId || !catalogIDs.has(job.regionId)))
      .sort((a, b) => (a.startedAt || a.id).localeCompare(b.startedAt || b.id));
    return nonCatalog[nonCatalog.length - 1] ?? null;
  }, [jobs, lastCustomJobID, catalogIDs]);

  return (
    <section id="view-library" aria-label="Library and catalog" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1040px] flex-col gap-6 px-4 pb-24 pt-6 sm:px-8 lg:gap-7 lg:pb-14 lg:pt-[76px]">
        <header className="relative flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="display-title">Library</h1>
            <p className="m-0 mt-1 text-[13.5px] text-fg-3">Offline topographic regions, terrain rasters, and public-land archives on this rig.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            <Popover open={tokenOpen} onOpenChange={setTokenOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="operator-token-toggle"
                  variant="secondary"
                  size="sm"
                  className={cx(tokenOpen && "bg-accent-soft text-accent")}
                >
                  <StatusDot state={token ? "ok" : "off"} />
                  {token ? "Token Active" : "Operator Token"}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                sideOffset={10}
                className="w-[min(344px,calc(100vw-32px))] p-4"
                onOpenAutoFocus={event => {
                  event.preventDefault();
                  tokenInputRef.current?.focus();
                }}
              >
                <form
                  id="operator-token-panel"
                  onSubmit={saveToken}
                  noValidate
                  className="flex flex-col gap-2.5"
                >
                  <span className="text-[14px] font-semibold tracking-[-0.012em] text-fg">Operator Authorization</span>
                  <p className="m-0 text-[12px] leading-snug text-fg-3">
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
                      <Button
                        id="operator-token-clear"
                        variant="subtle"
                        size="sm"
                        className="mr-auto text-danger"
                        onClick={() => {
                          setTokenDraft("");
                          setToken("");
                          setTokenHint({ text: "Cleared operator token.", error: false });
                        }}
                      >
                        Clear
                      </Button>
                    )}
                    <Button variant="subtle" size="sm" onClick={() => setTokenOpen(false)}>Cancel</Button>
                    <Button id="operator-token-save" type="submit" variant="primary" size="sm">Save</Button>
                  </div>
                  <Message id="operator-token-status" text={tokenHint.text} error={tokenHint.error} />
                </form>
              </PopoverContent>
            </Popover>
            <Button variant="secondary" size="sm" onClick={onClose} aria-label="Back to Map">
              <ChevronRight size={14} className="rotate-180" />
              <span>Map</span>
            </Button>
          </div>
        </header>

        {/* iOS / macOS Settings-style Rig Storage & Filter Bar */}
        <div className="flex flex-col gap-3.5">
          <div id="storage-summary" className="inset-group px-4 py-3.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex flex-wrap items-baseline gap-x-2 text-[13.5px]">
                <span className="font-semibold tracking-[-0.01em] text-fg">Rig Storage</span>
                <span className="num text-[12.5px] text-fg-3">
                  <span id="status">{entries.length === 1 ? "1 archive" : `${entries.length} archives`}</span> · {formatBytes(installedBytes)}
                  {unavailable > 0 && <span className="text-danger"> · {unavailable} unavailable</span>}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-fg-2">
                {[...byRole].map(([role, bucket]) => (
                  <span key={role} className="inline-flex items-center gap-1.5">
                    <i className="h-2 w-2 rounded-full" style={{ background: STORAGE_ROLE_COLORS[role] || "#007aff" }} />
                    <span>{roleLabel(role)}</span>
                    <span className="num text-fg-3">{formatBytes(bucket.bytes)}</span>
                  </span>
                ))}
              </div>
            </div>
            {entries.length > 0 && (
              <div className="mt-2.5 flex h-2 gap-[1.5px] overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
                {[...byRole].map(([role, bucket]) => (
                  <span
                    key={role}
                    style={{
                      width: `${Math.max(1.5, (bucket.bytes / Math.max(1, installedBytes)) * 100)}%`,
                      background: STORAGE_ROLE_COLORS[role] || "#007aff",
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          <Message id="storage-delete-status" text={storageStatus.text} error={storageStatus.error} className="px-1" />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-[230px] flex-1 sm:max-w-[340px]">
              <Search size={14.5} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-fg-3" />
              <input
                id="library-search"
                type="search"
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
                placeholder="Search regions or layers…"
                aria-label="Filter regions or layers"
                className="h-9 w-full rounded-full bg-panel-solid pl-9 pr-8 text-[13px] text-fg shadow-[var(--grouped-shadow)] outline-none placeholder:text-fg-3 focus:ring-2 focus:ring-accent [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear library filter"
                  onClick={() => setQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-fg-3 hover:text-fg"
                >
                  <X size={13.5} />
                </button>
              )}
            </div>
            <Segmented<CatalogFilter>
              id="library-filter"
              label="Filter by availability"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "installed", label: "Installed" },
                { value: "available", label: "Available" },
              ]}
            />
          </div>
        </div>

        {/* Inset Grouped Installed Regions */}
        {filter !== "available" && (
          <div>
            <SectionHeader
              title="Installed on Rig"
              count={filteredEntries.length}
              action={archiveGroups.length > 1 ? (
                <span className="num text-[12px] text-fg-3">{archiveGroups.length} regions</span>
              ) : undefined}
            />
            {entries.length === 0 ? (
              <p className="m-0 px-1 text-[13.5px] text-fg-2">Import a PMTiles archive or acquire a catalog region below to start exploring.</p>
            ) : archiveGroups.length === 0 ? (
              <p className="m-0 px-1 text-[13px] text-fg-3">No installed archives match “{query}”.</p>
            ) : (
              <div id="archive-grid" className="flex flex-col gap-3">
                {archiveGroups.map((group, groupIndex) => {
                  const defaultOpen = groupIndex === 0 || Boolean(normalizedQuery);
                  const isOpen = collapsedGroups[group.id] !== undefined ? !collapsedGroups[group.id] : defaultOpen;
                  return (
                    <div key={group.id} data-region-group={group.id} className="inset-group">
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setCollapsedGroups(cur => ({ ...cur, [group.id]: isOpen }))}
                          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <ChevronRight
                            size={15}
                            className={cx("shrink-0 text-fg-3 transition-transform duration-150 ease-out group-hover:text-fg", isOpen && "rotate-90")}
                          />
                          <CoverageMiniMap bounds={group.bounds} installed compact label={group.title} className="hidden sm:block" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-baseline gap-x-2">
                              <strong className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-fg">{group.title}</strong>
                              <span className="num text-[12px] text-fg-3">
                                {group.entries.length === 1 ? "1 layer" : `${group.entries.length} layers`} · {formatBytes(group.totalBytes)}
                              </span>
                            </div>
                            <p className="num m-0 mt-0.5 truncate text-[11.5px] text-fg-3">{formatBounds(group.bounds)}</p>
                          </div>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm shrink-0 text-accent"
                          onClick={() => onPreview(group.bounds, group.title)}
                        >
                          Show on Map
                        </button>
                      </div>

                      {isOpen && (
                        <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                          {group.entries.map(entry => {
                            const layerTitle = conciseLayerTitle(entry, group.title);
                            const rLabel = roleLabel(entry.role, entry.format, entry.title);
                            const showRole = !layerTitle.toLowerCase().includes(rLabel.toLowerCase());
                            const sha = entry.sha256 || entry.id;
                            const confirming = confirmArchiveSHA === sha;
                            const deleting = deletingArchiveSHA === sha;
                            return (
                              <li key={entry.id} data-archive-sha={sha} className="flex flex-wrap items-center justify-between gap-3 py-2.5 pl-11 pr-4 max-sm:pl-4">
                                <div className="min-w-0 flex-1" title={entry.title}>
                                  <div className="flex flex-wrap items-baseline gap-x-2">
                                    <strong className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{layerTitle}</strong>
                                    {showRole && <span className="text-[12px] text-fg-2">{rLabel}</span>}
                                  </div>
                                  <p className="num m-0 mt-0.5 truncate text-[11.5px] text-fg-3">
                                    {formatBytes(entry.bytes)}
                                    {entry.maxZoom ? ` · z${entry.minZoom ?? 0}–${entry.maxZoom}` : ""}
                                    {entry.vintage ? ` · ${entry.vintage}` : ""}
                                    {` · ${formatBounds(entry.bounds)}`}
                                    {entry.license ? ` · ${entry.license}` : ""}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-ghost shrink-0"
                                    onClick={() => onPreview(entry.bounds, entry.title)}
                                  >
                                    Show Bounds
                                  </button>
                                  {confirming ? (
                                    <>
                                      <button
                                        type="button"
                                        data-confirm-delete-archive={sha}
                                        disabled={deleting}
                                        onClick={() => void executeDeleteArchive(sha)}
                                        className="archive-delete-confirm btn btn-sm bg-danger-badge px-2.5 text-[11.5px] font-semibold text-white hover:brightness-105"
                                      >
                                        {deleting ? "Deleting…" : "Confirm"}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={deleting}
                                        onClick={() => setConfirmArchiveSHA(null)}
                                        className="btn btn-sm btn-subtle px-2 text-[11.5px]"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      data-delete-archive={sha}
                                      aria-label={`Delete ${entry.title}`}
                                      title="Delete archive from rig storage"
                                      onClick={() => {
                                        setConfirmArchiveSHA(sha);
                                        setStorageStatus({ text: "", error: false });
                                      }}
                                      className="archive-delete-btn btn btn-sm btn-subtle btn-icon h-7 w-7 text-fg-3 hover:text-danger-fg"
                                    >
                                      <Trash size={13} />
                                    </button>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Staged Collections */}
        {collections && collections.length > 0 && filter !== "available" && (
          <div>
            <SectionHeader title="Collections" count={collections.length} />
            <ul id="collection-list" className="inset-group m-0 list-none divide-y divide-line p-0">
              {collections.map(collection => (
                <li key={collection.key} data-collection-state={collection.state} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <strong className="truncate text-[14px] font-semibold tracking-[-0.012em] text-fg">
                        {collection.title || collection.id}{" "}
                        <span className="num font-normal text-fg-3">{collection.version}</span>
                      </strong>
                      <Badge tone={collection.state === "active" ? "ok" : "neutral"}>{collection.state}</Badge>
                    </div>
                    <p className="num m-0 mt-0.5 text-[11.5px] text-fg-3">
                      {formatBytes(collection.installedBytes || collection.totalBytes)}
                      {collection.vintage ? ` · ${collection.vintage}` : ""}
                      {collection.key === activeCollection?.key ? " · serving" : ""}
                      {collection.usableLayers && collection.usableLayers.length > 0
                        ? ` · ${collection.usableLayers.map(layer => roleLabel(layer)).join(" · ")}`
                        : ""}
                    </p>
                    {collection.missingDependencies && collection.missingDependencies.length > 0 && (
                      <p className="m-0 mt-0.5 text-[11.5px] text-warn">
                        {collection.missingDependencies.map(dep => `${dep.name}: ${dep.reason}`).join(" · ")}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Offline Region Catalog & Custom WGS84 BBox Acquisition */}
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
                    setCustomOpen(v => !v);
                    setCustomError("");
                  }}
                  className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
                >
                  {customOpen ? "Close Custom" : "+ Custom BBox"}
                </button>
              </div>
            )}
          />

          {(customOpen || activeCustomJob) && (
            <form
              id="custom-acquire-form"
              onSubmit={submitCustomRegion}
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
                      onClick={() => onPreview(customPreviewBounds, customTitle.trim() || "Custom region")}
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
                  <CoverageMiniMap
                    bounds={customPreviewBounds}
                    installed={false}
                    label={customTitle.trim() || "Custom region"}
                  />
                )}
                <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]">
                  <input
                    id="custom-region-title"
                    value={customTitle}
                    onChange={event => setCustomTitle(event.currentTarget.value)}
                    placeholder="Title, e.g. Chamonix or Fiordland"
                    maxLength={120}
                    autoComplete="off"
                    aria-label="Custom region title"
                    className="field-input"
                  />
                  <input
                    id="custom-region-bbox"
                    value={customBBox}
                    onChange={event => setCustomBBox(event.currentTarget.value)}
                    placeholder="west, south, east, north (e.g. 168.35, -45.25, 169.10, -44.80)"
                    autoComplete="off"
                    aria-label="Custom region WGS84 bounding box (west, south, east, north)"
                    className="field-input num"
                  />
                  <button
                    id="custom-region-submit"
                    type="submit"
                    disabled={customBusy || Boolean(activeCustomJob && isJobActive(activeCustomJob.status))}
                    className="btn btn-sm btn-primary h-[34px]"
                  >
                    <Download size={13.5} />
                    {customBusy ? "Starting…" : activeCustomJob && isJobActive(activeCustomJob.status) ? "Acquiring…" : "Acquire"}
                  </button>
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-fg-2 select-none">
                <input
                  id="custom-region-routing"
                  type="checkbox"
                  checked={customBuildRouting}
                  onChange={event => setCustomBuildRouting(event.currentTarget.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                />
                <span>Build routing graph (offline Valhalla tiles when available)</span>
              </label>

              {customError && <p id="custom-region-error" role="status" className="m-0 text-[12px] text-danger-fg">{customError}</p>}

              {activeCustomJob && (
                <JobProgressBox
                  label={customTitle.trim() || activeCustomJob.regionId || "Custom region"}
                  job={activeCustomJob}
                  logs={logsByJob[activeCustomJob.id] ?? null}
                  logsOpen={Boolean(openLogs[activeCustomJob.id])}
                  onCancel={() => void handleCancel(activeCustomJob)}
                  onRetry={() => void handleRetry(activeCustomJob)}
                  onToggleLogs={() => toggleLogs(activeCustomJob)}
                />
              )}
            </form>
          )}
          {catalog === null ? (
            <p id="catalog-status" className="m-0 px-1 text-[13.5px] text-fg-2">The regional catalog is not enabled on this rig.</p>
          ) : filteredCatalog && filteredCatalog.length === 0 ? (
            <p className="m-0 px-1 text-[13px] text-fg-3">No catalog regions match the current filter.</p>
          ) : (
            <ul id="catalog-list" className="inset-group m-0 list-none divide-y divide-line p-0">
              {(filteredCatalog ?? []).map(region => {
                const job = latestJobByRegion.get(region.id) ?? null;
                return (
                  <RegionRow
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

function RegionRow({ region, job, logs, logsOpen, busy, error, onPreview, onAcquire, onCancel, onRetry, onToggleLogs }: {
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

  return (
    <li
      data-region-id={region.id}
      data-installed={String(region.installed)}
      className="catalog-card flex min-w-0 flex-col gap-3.5 px-4 py-4 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 items-start gap-4">
        <CoverageMiniMap bounds={region.bounds} installed={region.installed} label={region.name} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-[15px] font-semibold leading-snug tracking-[-0.015em] text-fg">{region.name}</strong>
            {region.installed ? (
              <Badge tone="ok">Installed</Badge>
            ) : installedLayers.size > 0 ? (
              <Badge tone="warn">Partial coverage</Badge>
            ) : (
              <span className="num text-[12px] text-fg-3">~{formatBytes(region.estimatedBytes)}</span>
            )}
          </div>

          <p className="m-0 text-[13px] leading-snug text-fg-2">{region.subtitle}</p>

          <p className="num m-0 text-[11.5px] text-fg-3">
            {formatBounds(region.bounds)}
            {(region.installed || installedLayers.size > 0) ? ` · est. ${formatBytes(region.estimatedBytes)}` : ""}
          </p>

          {region.datasets && region.datasets.length > 0 && (
            <p className="m-0 text-[12px] leading-relaxed text-fg-3">
              {region.datasets.map((dataset, idx) => {
                const ready = dataset.installed;
                const partial = !ready && installedLayers.has(dataset.role);
                return (
                  <span
                    key={dataset.role}
                    data-ready={String(ready)}
                    title={`${dataset.title} · ${formatBytes(dataset.estimatedBytes)} · ${dataset.license}${partial ? " · Partial coverage" : ""}`}
                    className={cx(ready ? "font-medium text-fg-2" : "text-fg-3")}
                  >
                    {idx > 0 && <span className="mx-1.5 text-fg-3/60">·</span>}
                    {roleLabel(dataset.role)}{partial ? " (partial)" : ""}
                  </span>
                );
              })}
            </p>
          )}

          {region.recipeCommand && (
            <div className="mt-1 max-w-full sm:max-w-[540px]">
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

          {error && <p className="region-acquire-error m-0 text-[12px] leading-snug text-danger">{error}</p>}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 sm:pt-0.5">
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
          {busy ? "Starting…" : active ? "Acquiring…" : region.installed ? "Update" : "Acquire"}
        </button>
      </div>
    </li>
  );
}

function JobProgressBox({ label, job, logs, logsOpen, onCancel, onRetry, onToggleLogs }: {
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
        <span
          className={cx(
            "block h-full rounded-full transition-[width] duration-300",
            job.status === "failed" ? "bg-danger" : isJobCompleted(job.status) ? "bg-ok" : "bg-accent",
          )}
          style={{ width: `${job.progress}%` }}
        />
      </div>
      {job.error && <p className="job-error m-0 text-[11.5px] leading-snug text-danger-fg">{job.error}</p>}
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
      {logsOpen && (
        <pre className="job-logs-tail num m-0 max-h-36 overflow-y-auto whitespace-pre-wrap break-all rounded-[10px] bg-panel-solid p-2.5 text-[11px] leading-relaxed text-fg-2">
          {logs ? (logs.lines.length ? logs.lines.join("\n") : "Waiting for output…") : "Loading job logs…"}
        </pre>
      )}
    </div>
  );
}
