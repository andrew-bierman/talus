import { useAtom } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  api,
  APIError,
  isJobActive,
  isJobCompleted,
  readOperatorToken,
  type Bounds,
  type JobLogs,
  type OperatorJob,
} from "@/lib/api";
import { operatorTokenAtom } from "@/lib/atoms";
import { formatBytes } from "@/lib/geo";
import {
  useAcquireCustomRegionMutation,
  useAcquireRegionMutation,
  useCancelJobMutation,
  useDeleteLibraryArchiveMutation,
  useOperatorJobsQuery,
  useRetryJobMutation,
} from "@/lib/queries";

export interface CustomAcquirePayload {
  id?: string;
  title: string;
  bbox: Bounds;
  buildRouting?: boolean;
}

// The one operation waiting for the operator to enter a token.
export type PendingOperation =
  | { kind: "region"; regionID: string }
  | { kind: "custom"; payload: CustomAcquirePayload }
  | { kind: "delete"; sha256: string };

export function useLibraryOperator(onAcquired: () => void) {
  const [token, setToken] = useAtom(operatorTokenAtom);
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState<string>(() => readOperatorToken() || token);
  const [tokenHint, setTokenHint] = useState<{ text: string; error: boolean }>({ text: "", error: false });

  const pendingRef = useRef<PendingOperation | null>(null);
  const activeJobIDsRef = useRef<Set<string>>(new Set());
  const tokenInputRef = useRef<HTMLInputElement>(null);

  const [customBusy, setCustomBusy] = useState(false);
  const [customError, setCustomError] = useState("");
  const [lastCustomJobID, setLastCustomJobID] = useState<string | null>(null);

  const [confirmArchiveSHA, setConfirmArchiveSHA] = useState<string | null>(null);
  const [deletingArchiveSHA, setDeletingArchiveSHA] = useState<string | null>(null);
  const [storageStatus, setStorageStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });

  const [logsByJob, setLogsByJob] = useState<Record<string, JobLogs>>({});
  const [openLogs, setOpenLogs] = useState<Record<string, boolean>>({});
  const [busyRegion, setBusyRegion] = useState<string | null>(null);
  const [regionErrors, setRegionErrors] = useState<Record<string, string>>({});

  const openLogIDs = useMemo(
    () => Object.entries(openLogs).filter(([, isOpen]) => isOpen).map(([id]) => id),
    [openLogs],
  );

  const jobsQuery = useOperatorJobsQuery(token, {
    forcePoll: openLogIDs.length > 0,
  });
  const acquireRegionMutation = useAcquireRegionMutation();
  const acquireCustomMutation = useAcquireCustomRegionMutation();
  const deleteArchiveMutation = useDeleteLibraryArchiveMutation();
  const cancelJobMutation = useCancelJobMutation();
  const retryJobMutation = useRetryJobMutation();

  const jobs = useMemo(() => {
    const map: Record<string, OperatorJob> = {};
    for (const job of jobsQuery.data ?? []) {
      if (job.id) map[job.id] = job;
    }
    return map;
  }, [jobsQuery.data]);

  const fetchLogs = useCallback(async (jobID: string, authToken: string) => {
    try {
      const log = await api.jobLogs(jobID, authToken);
      setLogsByJob(current => ({ ...current, [jobID]: log }));
    } catch (error) {
      // Keep lines already shown through a transient failure.
      const line = error instanceof Error ? error.message : "Job logs are unavailable.";
      setLogsByJob(current =>
        current[jobID] ? current : { ...current, [jobID]: { id: jobID, status: "", lines: [line], truncated: false } },
      );
    }
  }, []);

  useEffect(() => {
    const list = jobsQuery.data;
    if (!list) return;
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
    if (newlyCompleted) onAcquired();
  }, [jobsQuery.data, onAcquired]);

  useEffect(() => {
    if (!token || openLogIDs.length === 0) return;
    const timer = setInterval(() => {
      for (const id of openLogIDs) void fetchLogs(id, token);
    }, 900);
    return () => clearInterval(timer);
  }, [token, openLogIDs, fetchLogs]);

  const promptForToken = useCallback((pending: PendingOperation, hintText: string, error = false) => {
    pendingRef.current = pending;
    setTokenOpen(true);
    setTokenHint({ text: hintText, error });
    setTimeout(() => tokenInputRef.current?.focus(), 20);
  }, []);

  // Dismissing the prompt abandons the operation: a token saved later for some
  // other reason must not run a download or delete the operator backed out of.
  const changeTokenOpen = useCallback((open: boolean) => {
    if (!open) pendingRef.current = null;
    setTokenOpen(open);
  }, []);

  const startAcquire = useCallback(async (regionID: string, authToken = readOperatorToken() || token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      promptForToken({ kind: "region", regionID }, "Enter TALUS_OPERATOR_TOKEN to authorize regional downloads.");
      return;
    }
    setBusyRegion(regionID);
    setRegionErrors(current => ({ ...current, [regionID]: "" }));
    try {
      const job = await acquireRegionMutation.mutateAsync({ regionId: regionID, token: trimmed });
      const tagged = job.regionId ? job : { ...job, regionId: regionID };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      if (isJobCompleted(tagged.status)) onAcquired();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not start regional download.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        promptForToken({ kind: "region", regionID }, message, true);
      } else {
        setRegionErrors(current => ({ ...current, [regionID]: message }));
      }
    } finally {
      setBusyRegion(current => (current === regionID ? null : current));
    }
  }, [token, acquireRegionMutation, onAcquired, promptForToken]);

  const startCustomAcquire = useCallback(async (payload: CustomAcquirePayload, authToken = readOperatorToken() || token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      promptForToken({ kind: "custom", payload }, "Enter TALUS_OPERATOR_TOKEN to authorize custom region builds.");
      return;
    }
    setCustomBusy(true);
    setCustomError("");
    try {
      const job = await acquireCustomMutation.mutateAsync({ input: payload, token: trimmed });
      const tagged = job.regionId ? job : { ...job, regionId: payload.id || "custom" };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
      setLastCustomJobID(tagged.id);
      if (isJobCompleted(tagged.status)) onAcquired();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not start custom region build.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        promptForToken({ kind: "custom", payload }, message, true);
      } else {
        setCustomError(message);
      }
    } finally {
      setCustomBusy(false);
    }
  }, [token, acquireCustomMutation, onAcquired, promptForToken]);

  const executeDeleteArchive = useCallback(async (sha256: string, authToken = readOperatorToken() || token) => {
    const trimmed = authToken.trim();
    if (!trimmed) {
      promptForToken({ kind: "delete", sha256 }, "Enter TALUS_OPERATOR_TOKEN to delete archives from rig storage.");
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
        promptForToken({ kind: "delete", sha256 }, message, true);
      } else {
        setConfirmArchiveSHA(null);
        setStorageStatus({ text: message, error: true });
      }
    } finally {
      setDeletingArchiveSHA(current => (current === sha256 ? null : current));
    }
  }, [token, deleteArchiveMutation, onAcquired, promptForToken]);

  const saveToken = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formValue = String(new FormData(event.currentTarget).get("token") ?? tokenDraft).trim();
    setTokenDraft(formValue);
    setToken(formValue);
    setTokenHint(
      formValue
        ? { text: "Saved operator token in memory for this tab.", error: false }
        : { text: "Cleared operator token.", error: false },
    );
    setTokenOpen(false);
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!formValue || !pending) return;
    if (pending.kind === "region") void startAcquire(pending.regionID, formValue);
    else if (pending.kind === "custom") void startCustomAcquire(pending.payload, formValue);
    else void executeDeleteArchive(pending.sha256, formValue);
  }, [tokenDraft, setToken, startAcquire, startCustomAcquire, executeDeleteArchive]);

  const clearToken = useCallback(() => {
    setTokenDraft("");
    setToken("");
    setTokenHint({ text: "Cleared operator token.", error: false });
  }, [setToken]);

  const handleCancel = useCallback(async (job: OperatorJob) => {
    try {
      await cancelJobMutation.mutateAsync({ job, token });
      if (openLogs[job.id]) void fetchLogs(job.id, token);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Cancel failed.";
      if (lastCustomJobID === job.id) setCustomError(msg);
      else setRegionErrors(current => ({ ...current, [job.regionId]: msg }));
    }
  }, [cancelJobMutation, token, openLogs, fetchLogs, lastCustomJobID]);

  const handleRetry = useCallback(async (job: OperatorJob) => {
    setRegionErrors(current => ({ ...current, [job.regionId]: "" }));
    try {
      const nextJob = await retryJobMutation.mutateAsync({ job, token });
      const tagged = nextJob.regionId ? nextJob : { ...nextJob, regionId: job.regionId };
      if (isJobActive(tagged.status)) activeJobIDsRef.current.add(tagged.id);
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
  }, [retryJobMutation, token, openLogs, fetchLogs, lastCustomJobID]);

  const toggleLogs = useCallback((job: OperatorJob) => {
    const nextOpen = !openLogs[job.id];
    setOpenLogs(current => ({ ...current, [job.id]: nextOpen }));
    if (nextOpen) void fetchLogs(job.id, token);
  }, [openLogs, token, fetchLogs]);

  const latestJobByRegion = useMemo(() => {
    const map = new Map<string, OperatorJob>();
    const ordered = Object.values(jobs)
      .filter(job => job.regionId && (job.kind === "acquire" || !job.kind))
      .sort((a, b) => (a.startedAt || a.id).localeCompare(b.startedAt || b.id));
    for (const job of ordered) map.set(job.regionId, job);
    return map;
  }, [jobs]);

  return {
    token,
    tokenOpen,
    changeTokenOpen,
    jobsError: jobsQuery.error?.message ?? "",
    tokenDraft,
    setTokenDraft,
    tokenHint,
    tokenInputRef,
    saveToken,
    clearToken,
    jobs,
    latestJobByRegion,
    logsByJob,
    openLogs,
    busyRegion,
    regionErrors,
    customBusy,
    customError,
    setCustomError,
    lastCustomJobID,
    confirmArchiveSHA,
    setConfirmArchiveSHA,
    deletingArchiveSHA,
    storageStatus,
    setStorageStatus,
    startAcquire,
    startCustomAcquire,
    executeDeleteArchive,
    handleCancel,
    handleRetry,
    toggleLogs,
  };
}
