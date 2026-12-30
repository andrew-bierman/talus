// Typed client for the Talus Huma API. Shapes mirror the Go response structs.
export type Bounds = [number, number, number, number];
export type LngLat = [number, number];

export type LayerRole = "basemap" | "terrain" | "elevation-dem" | "imagery" | "contours" | "land-management" | "mvum" | "overlay" | "";

export interface LibraryEntry {
  id: string;
  format?: "geojson";
  tileType?: string;
  role?: LayerRole;
  vintage?: string;
  accessNote?: string;
  minZoom?: number;
  maxZoom?: number;
  title: string;
  source: string;
  attribution: string;
  license: string;
  bytes: number;
  sha256: string;
  bounds: Bounds;
}

export interface Library {
  entries: LibraryEntry[];
  unavailable: string[];
  services: Record<string, string> | null;
}

export type CapabilityState = "ready" | "degraded" | "unavailable" | "unconfigured";

export interface Capability {
  state: CapabilityState;
  configured: boolean;
  available: boolean;
  count?: number;
  detail?: string;
  url?: string;
  disclaimer?: string;
  attribution?: string;
  license?: string;
  profiles?: string[] | null;
}

export interface Capabilities {
  basemap: Capability;
  terrain: Capability;
  imagery: Capability;
  overlays: Capability;
  search: Capability;
  routing: Capability;
  martin: Capability;
  kiwix: Capability;
  tripPack: Capability;
  // Omitted by rigs that predate the local assistant.
  assistant?: Capability;
}

export type AssistantTopic = "places" | "gpx" | "notes";

export interface AssistantAsk {
  question: string;
  topic: AssistantTopic;
  packId?: string;
  trackId?: string;
}

export interface AssistantSource {
  kind: "place" | "track" | "waypoint" | "advisory";
  id?: string;
  title: string;
  latitude?: number;
  longitude?: number;
}

export interface AssistantAnswer {
  answer: string;
  topic: AssistantTopic;
  model: string;
  // False when nothing saved on the rig matched, so the model was not asked.
  grounded: boolean;
  sources: AssistantSource[] | null;
  // True when some matching data was left out or the answer hit its length limit.
  truncated: boolean;
  disclaimer: string;
}

export interface SearchMatch {
  name: string;
  category: string;
  longitude: number;
  latitude: number;
  inBounds: boolean;
}

export interface SearchResponse {
  query: string;
  results: SearchMatch[];
  count: number;
  attribution: string;
  license: string;
  source: string;
}

export type Costing = "auto" | "overland_4x4" | "truck" | "bicycle" | "pedestrian";

export interface ElevationPoint {
  distanceKm: number;
  elevationM: number;
}

export interface RouteLeg {
  index?: number;
  from?: string;
  to?: string;
  distanceKm: number;
  distanceMeters?: number;
  durationSeconds: number;
  ascentMeters?: number;
  descentMeters?: number;
}

export interface RouteResponse {
  costing: Costing;
  profileNote: string;
  geometry: { type: "LineString"; coordinates: LngLat[] };
  bounds: Bounds;
  distanceKm: number;
  durationSeconds: number;
  legs?: RouteLeg[];
  ascentMeters?: number;
  descentMeters?: number;
  maneuvers: { instruction: string; distanceKm: number; durationSeconds: number }[] | null;
  elevationProfile?: ElevationPoint[];
  withinMapBounds: boolean;
  coverageWarning?: string;
  disclaimer: string;
}

export type WaypointCategory = "camp" | "trailhead" | "water" | "hazard" | "fuel" | "pass";

/** Send only what changed: the rig keeps the other fields, and another device may have edited them. */
export interface WaypointPatch {
  name?: string;
  notes?: string;
  category?: WaypointCategory | "";
}

export interface Waypoint {
  id: string;
  name: string;
  lat: number;
  lon: number;
  notes: string;
  category?: WaypointCategory | "";
  createdAt: string;
}

export interface RigBackupResult {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export type EngineID = "martin" | "kiwix" | "valhalla";
export type EngineMode = "disabled" | "managed" | "external";
export type EngineCapability = "tiles" | "reference" | "routing";

export interface EngineOperatorBoundary {
  zeroHostContainerSocket: boolean;
  tokenGatedMutations: boolean;
  allowedEngines: EngineID[];
  composeFile: string;
  summary: string;
}

export interface EngineStatus {
  id: EngineID;
  name: string;
  capability: EngineCapability;
  description: string;
  mode: EngineMode;
  url?: string;
  managedDefaultUrl: string;
  composeProfile: string;
  source: "env" | "operator" | "default";
  status: "healthy" | "unhealthy" | "unconfigured";
  probeUrl?: string;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
  storageBytes: number;
  storageNote: string;
  canRollback: boolean;
  previousMode?: EngineMode;
  previousUrl?: string;
  updatedAt?: string;
}

export interface EnginesResponse {
  engines: EngineStatus[];
  operatorBoundary: EngineOperatorBoundary;
}

export interface EngineVerifyResult {
  engine: EngineID;
  mode: EngineMode;
  url?: string;
  reachable: boolean;
  status: "healthy" | "unhealthy" | "unconfigured";
  probeUrl?: string;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
}

export interface Track {
  id: string;
  name: string;
  gpx: string;
  bounds: Bounds;
  points: number;
  createdAt: string;
}

export interface UserDocument {
  id: string;
  title: string;
  filename: string;
  contentType: string;
  bytes: number;
  createdAt: string;
}

export interface Advisory {
  id: string;
  title: string;
  source: string;
  body: string;
  issuedAt: string;
  expiresAt: string;
  expired: boolean;
}

export interface Pack {
  id: string;
  name: string;
  bounds: Bounds;
  bytes: number;
  placeCount: number;
  manifestUrl: string;
  createdAt: string;
  signed: boolean;
}

export interface CatalogDataset {
  role: string;
  title: string;
  estimatedBytes: number;
  source: string;
  license: string;
  installed: boolean;
}

export interface CatalogRegion {
  id: string;
  name: string;
  subtitle: string;
  bounds: Bounds;
  estimatedBytes: number;
  installed: boolean;
  installedLayers: string[] | null;
  datasets: CatalogDataset[] | null;
  recipeCommand: string;
}

export interface CollectionSummary {
  key: string;
  id: string;
  version: string;
  title: string;
  state: string;
  vintage: string;
  bounds: Bounds;
  totalBytes: number;
  installedBytes: number;
  usableLayers: string[] | null;
  missingDependencies: { name: string; reason: string }[] | null;
}

export interface Discovery {
  hostname: string;
  mdnsEnabled: boolean;
  mdnsStatus: "disabled" | "advertising" | "degraded";
  mdnsNote?: string;
  listenAddress: string;
  loopbackOnly: boolean;
  lanUrls: string[] | null;
  manualConnection: {
    primaryUrl: string;
    packManifestUrl?: string;
    openApiUrl: string;
    hotspotFallbackHint: string;
  };
}

export type OperatorJobStatus = "queued" | "running" | "completed" | "succeeded" | "failed" | "canceled" | "cancelled";

export interface OperatorJob {
  id: string;
  kind: string;
  regionId: string;
  status: OperatorJobStatus | string;
  stage: string;
  progress: number;
  cancelable: boolean;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  importedArchives?: string[] | number;
  packId?: string;
}

export interface JobLogs {
  id: string;
  status: string;
  stage?: string;
  progress?: number;
  lines: string[];
  truncated: boolean;
}

let operatorTokenMemory = "";

export function readOperatorToken(): string {
  return operatorTokenMemory;
}

export function writeOperatorToken(token: string): void {
  operatorTokenMemory = token.trim();
}

export function isJobActive(status: string): boolean {
  return status === "queued" || status === "running";
}

export function isJobCompleted(status: string): boolean {
  return status === "completed" || status === "succeeded";
}

export function normalizeOperatorJob(input: unknown): OperatorJob {
  const envelope = (input ?? {}) as Record<string, unknown>;
  const raw = (envelope.job && typeof envelope.job === "object" ? envelope.job : envelope) as Record<string, unknown>;
  const status = String(raw.status ?? "queued");
  const done = isJobCompleted(status);
  const active = isJobActive(status);
  const progressRaw = typeof raw.progress === "number" ? raw.progress : done ? 100 : 0;
  return {
    id: String(raw.id ?? ""),
    kind: String(raw.kind ?? raw.action ?? "acquire"),
    regionId: String(raw.regionId ?? raw.target ?? ""),
    status,
    stage: String(raw.stage ?? raw.detail ?? status),
    progress: Math.max(0, Math.min(100, Math.round(progressRaw))),
    cancelable: typeof raw.cancelable === "boolean" ? raw.cancelable : active,
    startedAt: String(raw.startedAt ?? ""),
    ...(raw.finishedAt ? { finishedAt: String(raw.finishedAt) } : {}),
    ...(raw.error ? { error: String(raw.error) } : {}),
    ...(raw.importedArchives !== undefined ? { importedArchives: raw.importedArchives as string[] | number } : {}),
    ...(raw.packId ? { packId: String(raw.packId) } : {}),
  };
}

export class APIError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// The appliance did not answer at all, as opposed to answering with a failure.
export class ApplianceUnreachableError extends Error {
  constructor(options?: ErrorOptions) {
    super("Can’t reach the Talus appliance. Check that this device is on the rig’s network.", options);
  }
}

// A proxy in front of a sleeping rig answers 502/504 on its behalf.
export function isApplianceUnreachable(error: unknown): boolean {
  return error instanceof ApplianceUnreachableError || (error instanceof APIError && (error.status === 502 || error.status === 504));
}

export const READ_TIMEOUT_MS = 30_000;
// The server gives Valhalla at most 12 s for a route plus its elevation.
export const ROUTE_TIMEOUT_MS = 20_000;
const SAVE_TIMEOUT_MS = 30_000;
const TRACK_TIMEOUT_MS = 120_000; // Up to 8 MiB of GPX over a weak link.

// Huma reports failures as RFC 9457 problem details.
async function problem(response: Response, fallback: string): Promise<APIError> {
  try {
    const body = (await response.json()) as { detail?: string; title?: string };
    return new APIError(body.detail || body.title || fallback, response.status);
  } catch {
    return new APIError(fallback, response.status);
  }
}

async function request<T>(path: string, init: RequestInit = {}, fallback = "Request failed"): Promise<T> {
  // Leaving Wi-Fi range drops packets silently, so a read would otherwise hang
  // for the TCP timeout. Writes (pack slicing, uploads) may run far longer.
  const signal = init.signal ?? (init.method ? undefined : AbortSignal.timeout(READ_TIMEOUT_MS));
  try {
    const response = await fetch(path, {
      ...init,
      ...(signal ? { signal } : {}),
      headers: init.body && !(init.body instanceof FormData)
        ? { "Content-Type": "application/json", ...init.headers }
        : init.headers,
    });
    if (!response.ok) throw await problem(response, fallback);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
      throw new ApplianceUnreachableError({ cause: error });
    }
    throw error;
  }
}

// Endpoints this rig does not provide degrade to null so absent engines never
// break the explorer. Every other failure must throw: a null here would replace
// waypoints and packs already on screen with "not enabled on this rig". That
// includes 503, which the rig sends while its storage is unavailable.
const ABSENT_STATUSES: ReadonlySet<number> = new Set([404, 501]);

function combineReadSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
  if (!signal) return timeout;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : signal;
}

async function optional<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  try {
    return await request<T>(path, signal ? { signal: combineReadSignal(signal) } : {});
  } catch (error) {
    if (error instanceof APIError && ABSENT_STATUSES.has(error.status)) return null;
    throw error;
  }
}

const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const within = (ms: number, init: RequestInit): RequestInit => ({ ...init, signal: AbortSignal.timeout(ms) });
const bearer = (token: string): HeadersInit => (token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {});

export const api = {
  library: (signal?: AbortSignal) =>
    request<Library>("/api/library", signal ? { signal: combineReadSignal(signal) } : {}, "Library unavailable"),
  capabilities: (signal?: AbortSignal) => optional<Capabilities>("/api/capabilities", signal),
  engines: (signal?: AbortSignal) => optional<EnginesResponse>("/api/engines", signal),
  discovery: (signal?: AbortSignal) => optional<Discovery>("/api/discovery", signal),
  collections: (signal?: AbortSignal) =>
    optional<{ active?: CollectionSummary; collections: CollectionSummary[] | null }>("/api/collections", signal),
  catalog: (signal?: AbortSignal) => optional<{ regions: CatalogRegion[] | null }>("/api/catalog", signal),
  packs: (signal?: AbortSignal) => optional<{ packs: Pack[] | null }>("/api/packs", signal),
  documents: (signal?: AbortSignal) => optional<{ documents: UserDocument[] | null }>("/api/user/documents", signal),
  advisories: (signal?: AbortSignal) => optional<{ advisories: Advisory[] | null }>("/api/user/advisories", signal),
  waypoints: (signal?: AbortSignal) => optional<{ waypoints: Waypoint[] | null }>("/api/user/waypoints", signal),
  tracks: (signal?: AbortSignal) => optional<{ tracks: Track[] | null }>("/api/user/tracks", signal),
  search: (params: URLSearchParams, signal?: AbortSignal) => {
    const combined = signal ? combineReadSignal(signal) : undefined;
    return request<SearchResponse>(`/api/search?${params}`, combined ? { signal: combined } : {}, "Place search is unavailable.");
  },
  route: (body: { costing: Costing; waypoints: { longitude: number; latitude: number; name: string }[] }) =>
    request<RouteResponse>("/api/route", within(ROUTE_TIMEOUT_MS, json(body)), "Local routing is unavailable."),
  askAssistant: (body: AssistantAsk) =>
    request<AssistantAnswer>("/api/assistant/ask", json(body), "The local assistant is unavailable."),
  slicePack: (body: { name: string; archiveId?: string; bbox?: Bounds; gpx?: string; bufferKm?: number }) =>
    request<Pack>("/api/packs/slice", json(body), "Pack slicer is unavailable on this rig."),
  createWaypoint: (body: { name: string; lat: number; lon: number; notes: string; category?: WaypointCategory | "" }) =>
    request<Waypoint>("/api/user/waypoints", within(SAVE_TIMEOUT_MS, json(body)), "Could not save waypoint."),
  updateWaypoint: (id: string, body: WaypointPatch) =>
    request<Waypoint>(
      `/api/user/waypoints/${encodeURIComponent(id)}`,
      within(SAVE_TIMEOUT_MS, { method: "PATCH", body: JSON.stringify(body) }),
      "Could not update waypoint.",
    ),
  deleteWaypoint: (id: string) =>
    request<void>(`/api/user/waypoints/${encodeURIComponent(id)}`, within(SAVE_TIMEOUT_MS, { method: "DELETE" }), "Could not delete waypoint."),
  exportUserGpxURL: "/api/user/export.gpx",
  backupRigState: (token: string) =>
    request<RigBackupResult>(
      "/api/operator/backup",
      { method: "POST", headers: bearer(token) },
      "Could not back up rig state.",
    ),
  verifyEngine: (engine: EngineID, body: { mode: EngineMode; url?: string }, token: string) =>
    request<EngineVerifyResult>(
      `/api/operator/engines/${encodeURIComponent(engine)}/verify`,
      { method: "POST", headers: bearer(token), body: JSON.stringify(body) },
      "Could not verify engine endpoint.",
    ),
  updateEngine: (engine: EngineID, body: { mode: EngineMode; url?: string; verifyFirst?: boolean }, token: string) =>
    request<EngineStatus>(
      `/api/operator/engines/${encodeURIComponent(engine)}`,
      { method: "PUT", headers: bearer(token), body: JSON.stringify(body) },
      "Could not update engine configuration.",
    ),
  rollbackEngine: (engine: EngineID, token: string) =>
    request<EngineStatus>(
      `/api/operator/engines/${encodeURIComponent(engine)}/rollback`,
      { method: "POST", headers: bearer(token) },
      "Could not rollback engine configuration.",
    ),
  createTrack: (body: { name: string; gpx: string }) =>
    request<Track>("/api/user/tracks", within(TRACK_TIMEOUT_MS, json(body)), "Rig track store is unavailable."),
  deleteTrack: (id: string) =>
    request<void>(`/api/user/tracks/${encodeURIComponent(id)}`, within(SAVE_TIMEOUT_MS, { method: "DELETE" }), "Could not delete track."),
  createAdvisory: (body: { title: string; source: string; body: string; expiresAt: string }) =>
    request<Advisory>("/api/user/advisories", within(SAVE_TIMEOUT_MS, json(body)), "Could not save field advisory."),
  deleteAdvisory: (id: string) =>
    request<void>(`/api/user/advisories/${encodeURIComponent(id)}`, within(SAVE_TIMEOUT_MS, { method: "DELETE" }), "Could not delete advisory."),
  uploadDocument: (body: FormData) =>
    request<UserDocument>("/api/user/documents", { method: "POST", body }, "Could not upload offline manual."),
  deleteDocument: (id: string) =>
    request<void>(`/api/user/documents/${encodeURIComponent(id)}`, within(SAVE_TIMEOUT_MS, { method: "DELETE" }), "Could not delete manual."),
  operatorJobs: async (token: string, signal?: AbortSignal): Promise<OperatorJob[]> => {
    const body = await request<{ jobs?: unknown[] | null }>(
      "/api/operator/jobs",
      { headers: bearer(token), ...(signal ? { signal: combineReadSignal(signal) } : {}) },
      "Operator jobs unavailable.",
    );
    return (body.jobs ?? []).map(normalizeOperatorJob);
  },
  acquireRegion: async (regionId: string, token: string, options?: { buildRouting?: boolean }): Promise<OperatorJob> => {
    const body = await request<unknown>(
      `/api/operator/catalog/${encodeURIComponent(regionId)}/acquire`,
      {
        method: "POST",
        headers: bearer(token),
        ...(options?.buildRouting ? { body: JSON.stringify({ buildRouting: true }) } : {}),
      },
      "Region acquisition is unavailable on this rig.",
    );
    return normalizeOperatorJob(body);
  },
  acquireCustomRegion: async (
    input: { id?: string; title: string; bbox: Bounds; skipAerial?: boolean; buildRouting?: boolean },
    token: string,
  ): Promise<OperatorJob> => {
    const body = await request<unknown>(
      "/api/operator/regions/acquire",
      { method: "POST", headers: bearer(token), body: JSON.stringify(input) },
      "Custom region acquisition is unavailable on this rig.",
    );
    return normalizeOperatorJob(body);
  },
  deleteLibraryArchive: (sha256: string, token: string) =>
    request<{ deleted: string | boolean; freedBytes: number }>(
      `/api/operator/library/${encodeURIComponent(sha256)}`,
      { method: "DELETE", headers: bearer(token) },
      "Could not delete library archive.",
    ),
  deletePack: (id: string, token: string) =>
    request<{ deleted: string | boolean; freedBytes: number }>(
      `/api/operator/packs/${encodeURIComponent(id)}`,
      { method: "DELETE", headers: bearer(token) },
      "Could not delete trip pack.",
    ),
  jobLogs: async (jobId: string, token: string, signal?: AbortSignal): Promise<JobLogs> => {
    const body = await request<Partial<JobLogs>>(
      `/api/operator/jobs/${encodeURIComponent(jobId)}/logs`,
      { headers: bearer(token), ...(signal ? { signal: combineReadSignal(signal) } : {}) },
      "Job logs are unavailable.",
    );
    return {
      id: body.id ?? jobId,
      status: body.status ?? "",
      ...(body.stage !== undefined ? { stage: body.stage } : {}),
      ...(body.progress !== undefined ? { progress: body.progress } : {}),
      lines: Array.isArray(body.lines) ? body.lines.map(String) : [],
      truncated: Boolean(body.truncated),
    };
  },
  cancelJob: async (jobId: string, token: string): Promise<OperatorJob> => {
    const body = await request<unknown>(
      `/api/operator/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: "POST", headers: bearer(token) },
      "Could not cancel acquisition job.",
    );
    return normalizeOperatorJob(body);
  },
  retryJob: async (jobId: string, token: string): Promise<OperatorJob> => {
    const body = await request<unknown>(
      `/api/operator/jobs/${encodeURIComponent(jobId)}/retry`,
      { method: "POST", headers: bearer(token) },
      "Could not retry acquisition job.",
    );
    return normalizeOperatorJob(body);
  },
};

export function documentURL(doc: UserDocument): string {
  return `/api/user/documents/${encodeURIComponent(doc.id)}/download`;
}

export function isAdvisoryExpired(advisory: Pick<Advisory, "expired" | "expiresAt">, now = Date.now()): boolean {
  if (advisory.expired) return true;
  const expires = Date.parse(advisory.expiresAt);
  return Number.isFinite(expires) && expires < now;
}
