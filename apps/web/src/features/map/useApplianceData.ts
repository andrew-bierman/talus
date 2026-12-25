import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Health, View } from "@/components/chrome/Rail";
import type { LayerControl, ViewState } from "./engine";
import { isAdvisoryExpired, type Advisory, type Capabilities, type LibraryEntry } from "@/lib/api";
import { contains, deriveQuickRegions } from "@/lib/geo";
import {
  invalidateApplianceQueries,
  queryKeys,
  useAdvisoriesQuery,
  useCapabilitiesQuery,
  useCatalogQuery,
  useCollectionsQuery,
  useDiscoveryQuery,
  useDocumentsQuery,
  useLibraryQuery,
  usePacksQuery,
  useTracksQuery,
  useWaypointsQuery,
} from "@/lib/queries";

const OVERLAY_ROLES = new Set(["land-management", "mvum", "contours"]);
const EMPTY_ENTRIES: LibraryEntry[] = [];

export function defaultLayerControl(entry: LibraryEntry, overlay: boolean): LayerControl {
  if (overlay) return { visible: true, opacity: 1 };
  if (entry.role === "terrain") return { visible: true, opacity: 0.42 };
  if (entry.role === "imagery") return { visible: false, opacity: 0.88 };
  return { visible: true, opacity: 1 };
}

export function computeRigHealth(caps: Capabilities | null, libraryError: string): Health {
  if (libraryError || caps?.basemap.state === "unavailable") return "error";
  if (!caps) return "warn";
  const hasIssue = Object.values(caps).some(cap => cap.state === "unavailable" || cap.state === "degraded");
  return hasIssue ? "warn" : "ok";
}

const MAX_TIMER_MS = 2 ** 31 - 1;

export function nextAdvisoryExpiry(advisories: readonly Advisory[] | null, now: number): number | null {
  const upcoming = (advisories ?? []).map(advisory => Date.parse(advisory.expiresAt)).filter(expires => expires >= now);
  return upcoming.length ? Math.min(...upcoming) : null;
}

// Current time for expiry checks, advanced when the next advisory lapses so a
// display left running does not keep showing a lapsed closure as active.
export function useAdvisoryClock(advisories: readonly Advisory[] | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const expiry = nextAdvisoryExpiry(advisories, now);
    if (expiry === null) return;
    const wait = Math.max(0, expiry - Date.now() + 1);
    const timer = setTimeout(() => setNow(Date.now()), Math.min(wait, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [advisories, now]);
  return now;
}

export function useApplianceData(view: View) {
  const queryClient = useQueryClient();
  const libraryQuery = useLibraryQuery();
  const capabilitiesQuery = useCapabilitiesQuery();
  const discoveryQuery = useDiscoveryQuery();
  const collectionsQuery = useCollectionsQuery();
  const catalogQuery = useCatalogQuery();
  const packsQuery = usePacksQuery();
  const waypointsQuery = useWaypointsQuery();
  const tracksQuery = useTracksQuery();
  const documentsQuery = useDocumentsQuery();
  const advisoriesQuery = useAdvisoriesQuery();

  const libraryError = libraryQuery.error instanceof Error
    ? libraryQuery.error.message
    : libraryQuery.isError
      ? "Library unavailable"
      : "";

  useEffect(() => {
    if (view === "reference") {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.capabilities }),
        queryClient.invalidateQueries({ queryKey: queryKeys.engines }),
        queryClient.invalidateQueries({ queryKey: queryKeys.discovery }),
        queryClient.invalidateQueries({ queryKey: queryKeys.collections }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents }),
        queryClient.invalidateQueries({ queryKey: queryKeys.advisories }),
      ]);
    } else if (view === "trips") {
      // Another device on the rig's network may have saved or deleted some.
      void queryClient.invalidateQueries({ queryKey: queryKeys.waypoints });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tracks });
      void queryClient.invalidateQueries({ queryKey: queryKeys.packs });
    } else if (view === "library") {
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    }
  }, [view, queryClient]);

  // Only the library is polled. A region that arrives there, from a download
  // nobody is watching or from another device, brings a pack and a collection.
  const library = libraryQuery.data;
  const lastLibrary = useRef(library);
  useEffect(() => {
    if (lastLibrary.current && lastLibrary.current !== library) void invalidateApplianceQueries(queryClient);
    lastLibrary.current = library;
  }, [library, queryClient]);

  const invalidateAll = useCallback(() => {
    void invalidateApplianceQueries(queryClient);
  }, [queryClient]);

  return {
    library: library ?? null,
    libraryError,
    libraryUpdatedAt: libraryQuery.dataUpdatedAt,
    capabilities: capabilitiesQuery.data ?? null,
    discovery: discoveryQuery.data ?? null,
    collections: collectionsQuery.data ?? null,
    catalog: catalogQuery.data ?? null,
    packs: packsQuery.data ?? null,
    documents: documentsQuery.data ?? null,
    advisories: advisoriesQuery.data ?? null,
    waypoints: waypointsQuery.data ?? null,
    tracks: tracksQuery.data ?? null,
    invalidateAll,
  };
}

export function useClassifiedLibrary({
  entries = EMPTY_ENTRIES,
  hasLibrary,
  overrides,
  basemapID,
  packs,
  viewState,
  mapReady,
  advisories,
}: {
  entries: LibraryEntry[] | undefined;
  hasLibrary: boolean;
  overrides: Record<string, LayerControl>;
  basemapID: string | null;
  packs: ReturnType<typeof usePacksQuery>["data"] | null;
  viewState: ViewState | null;
  mapReady: boolean;
  advisories: ReturnType<typeof useAdvisoriesQuery>["data"] | null;
}) {
  const { overlays, overlaySet, rasters, dems, basemaps } = useMemo(() => {
    const demEntries = entries.filter(entry => entry.role === "elevation-dem");
    const demSet = new Set(demEntries);
    const overlayEntries = entries.filter(
      entry => !demSet.has(entry) && (entry.format === "geojson" || OVERLAY_ROLES.has(entry.role ?? "")),
    );
    const ovSet = new Set(overlayEntries);
    const mapEntries = entries.filter(entry => !demSet.has(entry) && !ovSet.has(entry));
    const vector = mapEntries.filter(entry => entry.role !== "terrain" && entry.role !== "imagery");
    return {
      overlays: overlayEntries,
      overlaySet: ovSet,
      rasters: vector.length ? mapEntries.filter(entry => entry.role === "terrain" || entry.role === "imagery") : [],
      dems: demEntries,
      basemaps: vector.length ? vector : mapEntries,
    };
  }, [entries]);

  const controls = useMemo(() => {
    const all: Record<string, LayerControl> = {};
    for (const entry of entries) {
      all[entry.id] = overrides[entry.id] ?? defaultLayerControl(entry, overlaySet.has(entry));
    }
    return all;
  }, [entries, overlaySet, overrides]);

  const basemap = useMemo(() => basemaps.find(entry => entry.id === basemapID) ?? null, [basemaps, basemapID]);
  const quickRegions = useMemo(() => deriveQuickRegions(basemaps, packs ?? null), [basemaps, packs]);

  const activeRegionID = useMemo(() => {
    const matchingRegion = basemapID ? quickRegions.find(region => region.id === basemapID) : undefined;
    if (matchingRegion && (!viewState || contains(matchingRegion.bounds, viewState.center))) {
      return matchingRegion.id;
    }
    if (viewState) {
      const hit = quickRegions.find(region => contains(region.bounds, viewState.center));
      if (hit) return hit.id;
    }
    return basemapID;
  }, [basemapID, quickRegions, viewState]);

  const activeRegion = useMemo(
    () => quickRegions.find(region => region.id === activeRegionID) ?? null,
    [quickRegions, activeRegionID],
  );

  const credit = useMemo(() => {
    if (!mapReady || !basemap) return null;
    const parts: string[] = [];
    const seen = new Set<string>();
    const addCredit = (attr: string) => {
      if (attr && !seen.has(attr)) {
        seen.add(attr);
        parts.push(attr);
      }
    };
    if (controls[basemap.id]?.visible !== false) addCredit(basemap.attribution);
    for (const raster of rasters) {
      if (controls[raster.id]?.visible) addCredit(raster.attribution);
    }
    if (!parts.length) parts.push(basemap.attribution);
    return { text: parts.join(" · "), href: basemap.source };
  }, [mapReady, basemap, rasters, controls]);

  const now = useAdvisoryClock(advisories ?? null);
  const expiredAdvisories = useMemo(
    () => (advisories ?? []).filter(advisory => isAdvisoryExpired(advisory, now)).length,
    [advisories, now],
  );

  const accessVisible = useMemo(
    () => overlays.some(entry => (entry.role === "land-management" || entry.role === "mvum") && controls[entry.id]?.visible),
    [overlays, controls],
  );

  const emptyMessage = hasLibrary && basemaps.length === 0 ? "Import a PMTiles archive to start exploring." : "";

  return {
    entries,
    basemaps,
    rasters,
    dems,
    overlays,
    controls,
    basemap,
    quickRegions,
    activeRegionID,
    activeRegion,
    credit,
    expiredAdvisories,
    accessVisible,
    emptyMessage,
  };
}
