import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LngLat } from "@/lib/api";
import type { Breadcrumb } from "@/lib/gpx";

export interface Status {
  text: string;
  error: boolean;
}

const NONE: Status = { text: "", error: false };
const GEO_ERRORS: Record<number, string> = {
  1: "Location permission was denied.",
  2: "The device could not determine its location.",
  3: "Finding your location timed out. Try again.",
};

const RECORDING_KEY = "talus-recording";

// Kept per tab, so two tabs recording at once cannot overwrite each other.
function restoreRecording(): Breadcrumb[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(RECORDING_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.filter(point => Number.isFinite(point?.lon) && Number.isFinite(point?.lat) && typeof point.time === "string");
  } catch {
    return [];
  }
}

function storeRecording(breadcrumbs: Breadcrumb[]) {
  try {
    if (breadcrumbs.length) sessionStorage.setItem(RECORDING_KEY, JSON.stringify(breadcrumbs));
    else sessionStorage.removeItem(RECORDING_KEY);
  } catch {
    // Blocked or full storage: the recording lasts as long as the page.
  }
}

const geolocationAvailable = () => window.isSecureContext && Boolean(navigator.geolocation);

// One-shot locate, continuous follow, and breadcrumb recording share a single
// watch so the GPS radio is released as soon as neither needs it.
export function useGeolocation(onPosition: (position: LngLat, follow: boolean) => void) {
  const [position, setPosition] = useState<LngLat | null>(null);
  const [status, setStatus] = useState<Status>(NONE);
  const [pending, setPending] = useState(false);
  const [follow, setFollow] = useState(false);
  const [recording, setRecording] = useState(false);
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>(restoreRecording);
  const locateVersion = useRef(0);
  const watchID = useRef<number | null>(null);
  const live = useRef({ follow, recording, onPosition });
  useLayoutEffect(() => {
    live.current = { follow, recording, onPosition };
  });

  const append = useCallback((sample: Breadcrumb) => {
    setBreadcrumbs(current => {
      const last = current[current.length - 1];
      if (last && Math.abs(last.lon - sample.lon) < 1e-7 && Math.abs(last.lat - sample.lat) < 1e-7) return current;
      return [...current, sample];
    });
  }, []);

  // A page that is reloaded, or dropped by a phone short on memory, is hidden first.
  useEffect(() => {
    if (!breadcrumbs.length) {
      storeRecording([]);
      return;
    }
    const store = () => storeRecording(breadcrumbs);
    window.addEventListener("pagehide", store);
    document.addEventListener("visibilitychange", store);
    return () => {
      window.removeEventListener("pagehide", store);
      document.removeEventListener("visibilitychange", store);
    };
  }, [breadcrumbs]);

  const needsWatch = follow || recording;
  useEffect(() => {
    if (!needsWatch) return;
    if (!geolocationAvailable()) return;
    watchID.current = navigator.geolocation.watchPosition(
      ({ coords, timestamp }) => {
        const next: LngLat = [coords.longitude, coords.latitude];
        setPosition(next);
        if (Number.isFinite(coords.accuracy)) setStatus({ text: `Estimated accuracy ±${Math.ceil(coords.accuracy)} m`, error: false });
        if (live.current.recording) {
          append({
            lon: coords.longitude,
            lat: coords.latitude,
            ele: coords.altitude ?? undefined,
            time: new Date(timestamp || Date.now()).toISOString(),
          });
        }
        live.current.onPosition(next, live.current.follow);
      },
      error => {
        setStatus({ text: GEO_ERRORS[error.code] ?? "Could not read the live GPS stream.", error: true });
        // Denial is final for this watch; leaving the toggles on would claim a
        // track is being recorded when no fix will ever arrive.
        if (error.code === 1) {
          setFollow(false);
          setRecording(false);
        }
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 },
    );
    return () => {
      if (watchID.current !== null) navigator.geolocation.clearWatch(watchID.current);
      watchID.current = null;
    };
  }, [needsWatch, append]);

  const locate = useCallback(() => {
    if (!geolocationAvailable()) {
      setStatus({ text: "Location requires browser support and a secure address (HTTPS or localhost).", error: true });
      return;
    }
    const version = ++locateVersion.current;
    setPending(true);
    setStatus({ text: "Finding your location…", error: false });
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (version !== locateVersion.current) return;
        const next: LngLat = [coords.longitude, coords.latitude];
        setPending(false);
        setPosition(next);
        setStatus({ text: `Estimated accuracy ±${Math.ceil(coords.accuracy)} m`, error: false });
        if (live.current.recording) append({ lon: next[0], lat: next[1], ele: coords.altitude ?? undefined, time: new Date().toISOString() });
        live.current.onPosition(next, true);
      },
      error => {
        if (version !== locateVersion.current) return;
        setPending(false);
        setStatus({ text: GEO_ERRORS[error.code] ?? "Could not find your location.", error: true });
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, [append]);

  // Cancels a pending locate and clears the shown position.
  const clear = useCallback(() => {
    locateVersion.current++;
    setPending(false);
    setFollow(false);
    setPosition(null);
    setStatus(NONE);
  }, []);

  const toggleFollow = useCallback(() => {
    if (!follow && !geolocationAvailable()) {
      setStatus({ text: "Live GPS follow requires browser geolocation on HTTPS or localhost.", error: true });
      return;
    }
    setFollow(!follow);
  }, [follow]);

  const toggleRecording = useCallback(() => {
    if (!recording && !geolocationAvailable()) {
      setStatus({ text: "Track recording requires browser geolocation on HTTPS or localhost.", error: true });
      return;
    }
    // Only a live watch vouches for the position. One found earlier may be miles back.
    if (!recording && follow && position && breadcrumbs.length === 0) {
      append({ lon: position[0], lat: position[1], time: new Date().toISOString() });
    }
    setRecording(!recording);
  }, [recording, follow, position, breadcrumbs.length, append]);

  const discardRecording = useCallback(() => {
    setRecording(false);
    setBreadcrumbs([]);
  }, []);

  return {
    position, status, pending, follow, recording, breadcrumbs,
    locate, clear, toggleFollow, toggleRecording, discardRecording, stopRecording: () => setRecording(false),
  };
}
