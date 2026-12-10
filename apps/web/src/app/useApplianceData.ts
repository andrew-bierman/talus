import { useCallback, useEffect, useState } from "react";
import {
  api, type Advisory, type Capabilities, type CatalogRegion, type CollectionSummary, type Discovery, type Library, type Pack,
  type Track, type UserDocument, type Waypoint,
} from "../lib/api";

// A list is null when its endpoint is absent or failing, so views can say
// "not enabled on this rig" instead of rendering an empty list.
export interface ApplianceData {
  library: Library | null;
  libraryError: string;
  capabilities: Capabilities | null;
  discovery: Discovery | null;
  collections: { active?: CollectionSummary; collections: CollectionSummary[] } | null;
  catalog: CatalogRegion[] | null;
  packs: Pack[] | null;
  documents: UserDocument[] | null;
  advisories: Advisory[] | null;
  waypoints: Waypoint[] | null;
  tracks: Track[] | null;
}

const EMPTY: ApplianceData = {
  library: null, libraryError: "", capabilities: null, discovery: null, collections: null, catalog: null, packs: null,
  documents: null, advisories: null, waypoints: null, tracks: null,
};

export function useApplianceData() {
  const [data, setData] = useState<ApplianceData>(EMPTY);
  const patch = useCallback((next: Partial<ApplianceData>) => setData(current => ({ ...current, ...next })), []);

  const refreshLibrary = useCallback(async () => {
    try {
      const library = await api.library();
      patch({ library, libraryError: "" });
    } catch (error) {
      patch({ libraryError: error instanceof Error ? error.message : "Library unavailable" });
    }
  }, [patch]);
  const refreshPacks = useCallback(async () => {
    const result = await api.packs();
    patch({ packs: result ? result.packs ?? [] : null });
  }, [patch]);
  const refreshWaypoints = useCallback(async () => {
    const result = await api.waypoints();
    patch({ waypoints: result ? result.waypoints ?? [] : null });
  }, [patch]);
  const refreshTracks = useCallback(async () => {
    const result = await api.tracks();
    patch({ tracks: result ? result.tracks ?? [] : null });
  }, [patch]);
  const refreshReference = useCallback(async () => {
    const [capabilities, discovery, collections, documents, advisories] = await Promise.all([
      api.capabilities(), api.discovery(), api.collections(), api.documents(), api.advisories(),
    ]);
    patch({
      capabilities,
      discovery,
      collections: collections ? { ...collections, collections: collections.collections ?? [] } : null,
      documents: documents ? documents.documents ?? [] : null,
      advisories: advisories ? advisories.advisories ?? [] : null,
    });
  }, [patch]);
  const refreshCatalog = useCallback(async () => {
    const catalog = await api.catalog();
    patch({ catalog: catalog ? catalog.regions ?? [] : null });
  }, [patch]);

  useEffect(() => {
    void refreshLibrary();
    void refreshReference();
    void refreshCatalog();
    void refreshPacks();
    void refreshWaypoints();
    void refreshTracks();
  }, [refreshLibrary, refreshReference, refreshCatalog, refreshPacks, refreshWaypoints, refreshTracks]);

  return { data, refreshLibrary, refreshPacks, refreshWaypoints, refreshTracks, refreshReference, refreshCatalog };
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
