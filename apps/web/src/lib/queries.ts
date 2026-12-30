import {
  QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  api,
  APIError,
  isApplianceUnreachable,
  isJobActive,
  isJobCompleted,
  type Advisory,
  type AssistantAsk,
  type Bounds,
  type Capabilities,
  type CatalogRegion,
  type CollectionSummary,
  type Discovery,
  type EngineID,
  type EngineMode,
  type EnginesResponse,
  type JobLogs,
  type Library,
  type OperatorJob,
  type Pack,
  type Track,
  type UserDocument,
  type Waypoint,
  type WaypointCategory,
  type WaypointPatch,
} from "./api";

export const DEFAULT_JOB_POLL_MS = 900;

export const UNREACHABLE_RETRY_MS = 10_000;
const HEARTBEAT_MS = 30_000;

// Queries heal on their own once the rig is back, whether or not they hold data.
export function unreachableRetryInterval(error: unknown): number | false {
  return isApplianceUnreachable(error) ? UNREACHABLE_RETRY_MS : false;
}

// Open endpoints answer 503 while the library or state volume is unavailable.
// Operator endpoints also use it for "controls are disabled", which is final.
function temporaryRetryInterval(error: unknown): number | false {
  return error instanceof APIError && error.status === 503 ? UNREACHABLE_RETRY_MS : unreachableRetryInterval(error);
}

export function createTalusQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 15_000,
        // The browser's offline flag tracks internet access, not the rig on this
        // LAN. The default "online" mode would pause every request forever.
        networkMode: "always",
        refetchOnReconnect: true,
        refetchInterval: query => temporaryRetryInterval(query.state.error),
      },
      mutations: {
        networkMode: "always",
        retry: false,
      },
    },
  });
}

export const queryKeys = {
  capabilities: ["capabilities"] as const,
  engines: ["engines"] as const,
  library: ["library"] as const,
  packs: ["packs"] as const,
  catalog: ["catalog"] as const,
  collections: ["collections"] as const,
  discovery: ["discovery"] as const,
  waypoints: ["waypoints"] as const,
  tracks: ["tracks"] as const,
  documents: ["documents"] as const,
  advisories: ["advisories"] as const,
  operatorJobs: (token = "") => ["operatorJobs", token.trim()] as const,
  jobLogs: (jobId: string, token = "") => ["jobLogs", jobId, token.trim()] as const,
} as const;

export interface CollectionsData {
  active?: CollectionSummary;
  collections: CollectionSummary[];
}

export function hasActiveOperatorJobs(jobs: readonly OperatorJob[] | undefined | null): boolean {
  return Boolean(jobs?.some(job => isJobActive(job.status)));
}

export function operatorJobsPollInterval(
  jobs: readonly OperatorJob[] | undefined | null,
  pollMs = DEFAULT_JOB_POLL_MS,
  forcePoll = false,
): number | false {
  if (forcePoll || hasActiveOperatorJobs(jobs)) return pollMs;
  return false;
}

function upsertJobList(existing: readonly OperatorJob[] | undefined, incoming: OperatorJob): OperatorJob[] {
  if (!incoming.id) return existing ? [...existing] : [];
  const list = existing ? [...existing] : [];
  const idx = list.findIndex(item => item.id === incoming.id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...incoming };
  } else {
    list.push(incoming);
  }
  return list;
}

// Polling follows the listed jobs, so a list requested before this job existed
// must not land on top of it. Asking again drops the request still under way.
function recordJob(queryClient: QueryClient, token: string, job: OperatorJob): void {
  const queryKey = queryKeys.operatorJobs(token);
  queryClient.setQueryData<OperatorJob[]>(queryKey, prev => upsertJobList(prev, job));
  void queryClient.invalidateQueries({ queryKey });
}

export async function invalidateApplianceQueries(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.library }),
    queryClient.invalidateQueries({ queryKey: queryKeys.catalog }),
    queryClient.invalidateQueries({ queryKey: queryKeys.packs }),
    queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
    queryClient.invalidateQueries({ queryKey: queryKeys.engines }),
    queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
    queryClient.invalidateQueries({ queryKey: queryKeys.discovery }),
    queryClient.invalidateQueries({ queryKey: queryKeys.documents }),
    queryClient.invalidateQueries({ queryKey: queryKeys.advisories }),
  ]);
}

export function useLibraryQuery() {
  return useQuery<Library>({
    queryKey: queryKeys.library,
    queryFn: ({ signal }) => api.library(signal),
    // The rig cannot announce that it went away. Without this check a map left
    // open keeps showing a healthy rig until somebody uses it.
    refetchInterval: query => temporaryRetryInterval(query.state.error) || HEARTBEAT_MS,
  });
}

export function useCapabilitiesQuery() {
  return useQuery<Capabilities | null>({
    queryKey: queryKeys.capabilities,
    queryFn: ({ signal }) => api.capabilities(signal),
  });
}

export function useEnginesQuery() {
  return useQuery<EnginesResponse | null>({
    queryKey: queryKeys.engines,
    queryFn: ({ signal }) => api.engines(signal),
  });
}

export function useDiscoveryQuery() {
  return useQuery<Discovery | null>({
    queryKey: queryKeys.discovery,
    queryFn: ({ signal }) => api.discovery(signal),
  });
}

export function useCollectionsQuery() {
  return useQuery<CollectionsData | null>({
    queryKey: queryKeys.collections,
    queryFn: async ({ signal }) => {
      const res = await api.collections(signal);
      return res ? { ...res, collections: res.collections ?? [] } : null;
    },
  });
}

export function useCatalogQuery() {
  return useQuery<CatalogRegion[] | null>({
    queryKey: queryKeys.catalog,
    queryFn: async ({ signal }) => {
      const res = await api.catalog(signal);
      return res ? res.regions ?? [] : null;
    },
  });
}

export function usePacksQuery() {
  return useQuery<Pack[] | null>({
    queryKey: queryKeys.packs,
    queryFn: async ({ signal }) => {
      const res = await api.packs(signal);
      return res ? res.packs ?? [] : null;
    },
  });
}

export function useWaypointsQuery() {
  return useQuery<Waypoint[] | null>({
    queryKey: queryKeys.waypoints,
    queryFn: async ({ signal }) => {
      const res = await api.waypoints(signal);
      return res ? res.waypoints ?? [] : null;
    },
  });
}

export function useTracksQuery() {
  return useQuery<Track[] | null>({
    queryKey: queryKeys.tracks,
    queryFn: async ({ signal }) => {
      const res = await api.tracks(signal);
      return res ? res.tracks ?? [] : null;
    },
  });
}

export function useDocumentsQuery() {
  return useQuery<UserDocument[] | null>({
    queryKey: queryKeys.documents,
    queryFn: async ({ signal }) => {
      const res = await api.documents(signal);
      return res ? res.documents ?? [] : null;
    },
  });
}

export function useAdvisoriesQuery() {
  return useQuery<Advisory[] | null>({
    queryKey: queryKeys.advisories,
    queryFn: async ({ signal }) => {
      const res = await api.advisories(signal);
      return res ? res.advisories ?? [] : null;
    },
  });
}

export function useOperatorJobsQuery(
  token: string,
  options?: { pollIntervalMs?: number; forcePoll?: boolean },
) {
  const trimmed = token.trim();
  const pollMs = options?.pollIntervalMs ?? DEFAULT_JOB_POLL_MS;
  const forcePoll = Boolean(options?.forcePoll);
  return useQuery<OperatorJob[]>({
    queryKey: queryKeys.operatorJobs(trimmed),
    queryFn: ({ signal }) => api.operatorJobs(trimmed, signal),
    enabled: trimmed.length > 0,
    refetchInterval: query =>
      unreachableRetryInterval(query.state.error) || operatorJobsPollInterval(query.state.data, pollMs, forcePoll),
  });
}

export function useJobLogsQuery(jobId: string | null, token: string, enabled = true) {
  const trimmed = token.trim();
  return useQuery<JobLogs>({
    queryKey: queryKeys.jobLogs(jobId ?? "", trimmed),
    queryFn: ({ signal }) => api.jobLogs(jobId ?? "", trimmed, signal),
    enabled: Boolean(jobId && trimmed.length > 0 && enabled),
    refetchInterval: query =>
      unreachableRetryInterval(query.state.error) || (isJobActive(query.state.data?.status ?? "") ? DEFAULT_JOB_POLL_MS : false),
  });
}

// Writes to user data refresh their list on failure too: the rig may have applied
// a write whose answer was lost, and a stale list invites a second attempt. The
// failure itself is reported at once, because that refetch can hang as well.
const refreshAfterWrite = (queryClient: QueryClient, queryKey: readonly string[]) =>
  async (_data: unknown, error: unknown) => {
    const refreshed = queryClient.invalidateQueries({ queryKey });
    if (!error) await refreshed;
  };

export function useCreateWaypointMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; lat: number; lon: number; notes: string; category?: WaypointCategory | "" }) =>
      api.createWaypoint(body),
    onSettled: refreshAfterWrite(queryClient, queryKeys.waypoints),
  });
}

export function useUpdateWaypointMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: WaypointPatch;
    }) => api.updateWaypoint(id, body),
    onSettled: refreshAfterWrite(queryClient, queryKeys.waypoints),
  });
}

export function useBackupRigStateMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => api.backupRigState(token),
    onSuccess: async (_res, token) => {
      if (token.trim()) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.operatorJobs(token) });
      }
    },
  });
}

export function useVerifyEngineMutation() {
  return useMutation({
    mutationFn: ({
      engine,
      mode,
      url,
      token,
    }: {
      engine: EngineID;
      mode: EngineMode;
      url?: string;
      token: string;
    }) => api.verifyEngine(engine, { mode, ...(url !== undefined ? { url } : {}) }, token),
  });
}

export function useUpdateEngineMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      engine,
      mode,
      url,
      verifyFirst,
      token,
    }: {
      engine: EngineID;
      mode: EngineMode;
      url?: string;
      verifyFirst?: boolean;
      token: string;
    }) =>
      api.updateEngine(
        engine,
        {
          mode,
          ...(url !== undefined ? { url } : {}),
          ...(verifyFirst !== undefined ? { verifyFirst } : {}),
        },
        token,
      ),
    onSuccess: async (_res, { token }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.engines }),
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
        queryClient.invalidateQueries({ queryKey: queryKeys.library }),
        queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
        ...(token.trim() ? [queryClient.invalidateQueries({ queryKey: queryKeys.operatorJobs(token) })] : []),
      ]);
    },
  });
}

export function useRollbackEngineMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ engine, token }: { engine: EngineID; token: string }) => api.rollbackEngine(engine, token),
    onSuccess: async (_res, { token }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.engines }),
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
        queryClient.invalidateQueries({ queryKey: queryKeys.library }),
        queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
        ...(token.trim() ? [queryClient.invalidateQueries({ queryKey: queryKeys.operatorJobs(token) })] : []),
      ]);
    },
  });
}

export function useDeleteWaypointMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteWaypoint(id),
    onSettled: refreshAfterWrite(queryClient, queryKeys.waypoints),
  });
}

export function useCreateTrackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; gpx: string }) => api.createTrack(body),
    onSettled: refreshAfterWrite(queryClient, queryKeys.tracks),
  });
}

export function useDeleteTrackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteTrack(id),
    onSettled: refreshAfterWrite(queryClient, queryKeys.tracks),
  });
}

export function useCreateAdvisoryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { title: string; source: string; body: string; expiresAt: string }) => api.createAdvisory(body),
    onSuccess: created => {
      queryClient.setQueryData<Advisory[] | null>(queryKeys.advisories, prev =>
        prev ? [created, ...prev.filter(item => item.id !== created.id)] : [created],
      );
    },
    onSettled: refreshAfterWrite(queryClient, queryKeys.advisories),
  });
}

export function useDeleteAdvisoryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteAdvisory(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData<Advisory[] | null>(queryKeys.advisories, prev =>
        prev ? prev.filter(item => item.id !== id) : prev,
      );
    },
    onSettled: refreshAfterWrite(queryClient, queryKeys.advisories),
  });
}

export function useUploadDocumentMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (formData: FormData) => api.uploadDocument(formData),
    onSuccess: created => {
      queryClient.setQueryData<UserDocument[] | null>(queryKeys.documents, prev =>
        prev ? [created, ...prev.filter(item => item.id !== created.id)] : [created],
      );
    },
    onSettled: refreshAfterWrite(queryClient, queryKeys.documents),
  });
}

export function useDeleteDocumentMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteDocument(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData<UserDocument[] | null>(queryKeys.documents, prev =>
        prev ? prev.filter(item => item.id !== id) : prev,
      );
    },
    onSettled: refreshAfterWrite(queryClient, queryKeys.documents),
  });
}

export function useAskAssistantMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AssistantAsk) => api.askAssistant(body),
    // A 503 means busy or down. Recheck which without holding up the error message.
    onError: error => {
      if (error instanceof APIError && error.status === 503) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.capabilities });
      }
    },
  });
}

export function useSlicePackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; archiveId?: string; bbox?: Bounds; gpx?: string; bufferKm?: number }) =>
      api.slicePack(body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.packs }),
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
      ]);
    },
  });
}

export function useDeletePackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, token }: { id: string; token: string }) => api.deletePack(id, token),
    onSuccess: async (_res, { token }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.packs }),
        queryClient.invalidateQueries({ queryKey: queryKeys.library }),
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
        ...(token.trim() ? [queryClient.invalidateQueries({ queryKey: queryKeys.operatorJobs(token) })] : []),
      ]);
    },
  });
}

export function useDeleteLibraryArchiveMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sha256, token }: { sha256: string; token: string }) => api.deleteLibraryArchive(sha256, token),
    onSuccess: async (_res, { token }) => {
      await Promise.all([
        invalidateApplianceQueries(queryClient),
        ...(token.trim() ? [queryClient.invalidateQueries({ queryKey: queryKeys.operatorJobs(token) })] : []),
      ]);
    },
  });
}

export function useAcquireRegionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      regionId,
      token,
      options,
    }: {
      regionId: string;
      token: string;
      options?: { buildRouting?: boolean };
    }) => api.acquireRegion(regionId, token, options),
    onSuccess: async (job, { regionId, token }) => {
      const tagged = job.regionId ? job : { ...job, regionId };
      recordJob(queryClient, token, tagged);
      if (isJobCompleted(tagged.status)) {
        await invalidateApplianceQueries(queryClient);
      }
    },
  });
}

export function useAcquireCustomRegionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      token,
    }: {
      input: { id?: string; title: string; bbox: Bounds; skipAerial?: boolean; buildRouting?: boolean };
      token: string;
    }) => api.acquireCustomRegion(input, token),
    onSuccess: async (job, { input, token }) => {
      const tagged = job.regionId ? job : { ...job, regionId: input.id || "custom" };
      recordJob(queryClient, token, tagged);
      if (isJobCompleted(tagged.status)) {
        await invalidateApplianceQueries(queryClient);
      }
    },
  });
}

export function useCancelJobMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ job, token }: { job: OperatorJob; token: string }) => api.cancelJob(job.id, token),
    onSuccess: async (updated, { job, token }) => {
      const tagged = { ...job, ...updated, regionId: updated.regionId || job.regionId };
      recordJob(queryClient, token, tagged);
      await queryClient.invalidateQueries({ queryKey: queryKeys.jobLogs(job.id, token) });
    },
  });
}

export function useRetryJobMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ job, token }: { job: OperatorJob; token: string }) => api.retryJob(job.id, token),
    onSuccess: (nextJob, { job, token }) => {
      const tagged = nextJob.regionId ? nextJob : { ...nextJob, regionId: job.regionId };
      recordJob(queryClient, token, tagged);
    },
  });
}

// HEAD-probes the bundled SDF glyph stacks before any symbol layer is attached.
export async function probeGlyphs(): Promise<{ regular: string; medium: string } | null> {
  const probe = async (stack: string) => {
    try {
      const response = await fetch(`/vendor/glyphs/${encodeURIComponent(stack)}/0-255.pbf`, { method: "HEAD" });
      return response.ok && !(response.headers.get("content-type") ?? "").includes("text/html");
    } catch {
      return false;
    }
  };
  if (!(await probe("Noto Sans Regular"))) return null;
  return { regular: "Noto Sans Regular", medium: (await probe("Noto Sans Medium")) ? "Noto Sans Medium" : "Noto Sans Regular" };
}
