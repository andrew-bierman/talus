import { atom, type SetStateAction, type WritableAtom } from "jotai";
import type { QRTarget } from "@/features/rig/QrModal";
import type { View } from "@/components/chrome/Rail";
import { readOperatorToken, writeOperatorToken } from "./api";
import type { Theme } from "./cartography";
import type { Units } from "./geo";

export const THEME_STORAGE_KEYS = ["talus-theme", "talus.theme"] as const;
export const UNITS_STORAGE_KEYS = ["talus-units", "talus.units"] as const;
export const TERRAIN_3D_STORAGE_KEYS = ["talus-terrain-3d", "talus.terrain3d"] as const;

function readLocalStorageKeys(keys: readonly string[]): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null) return value;
    }
  } catch {
    // Private browsing or non-DOM test environment.
  }
  return null;
}

function writeLocalStorageKeys(keys: readonly string[], value: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    for (const key of keys) {
      localStorage.setItem(key, value);
    }
  } catch {
    // Private browsing; in-memory atom state still updates for this session.
  }
}

const UNSET = Symbol("unset");

function createPersistedStringAtom<T extends string>(
  keys: readonly [primary: string, alias: string],
  normalize: (raw: string | null) => T,
): WritableAtom<T, [SetStateAction<T>], void> {
  const read = (): T => normalize(readLocalStorageKeys(keys));
  const baseAtom = atom<T | typeof UNSET>(UNSET);
  return atom(
    get => {
      const current = get(baseAtom);
      return current === UNSET ? read() : current;
    },
    (get, set, update: SetStateAction<T>) => {
      const current = get(baseAtom);
      const prev = current === UNSET ? read() : current;
      const rawNext = typeof update === "function" ? (update as (current: T) => T)(prev) : update;
      const next = normalize(rawNext);
      set(baseAtom, next);
      writeLocalStorageKeys(keys, next);
    },
  );
}

export function resolveThemePreference(raw: string | null): Theme {
  if (raw === "day" || raw === "night") return raw;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "night";
    } catch {
      // Non-DOM or stubbed matchMedia environment.
    }
  }
  return "day";
}

export const themeAtom = createPersistedStringAtom<Theme>(
  THEME_STORAGE_KEYS,
  resolveThemePreference,
);

export const unitsAtom = createPersistedStringAtom<Units>(
  UNITS_STORAGE_KEYS,
  raw => (raw === "metric" ? "metric" : "imperial"),
);

const baseOperatorTokenAtom = atom<string | typeof UNSET>(UNSET);

export const operatorTokenAtom: WritableAtom<string, [SetStateAction<string>], void> = atom(
  get => {
    const current = get(baseOperatorTokenAtom);
    return current === UNSET ? readOperatorToken() : current;
  },
  (get, set, update: SetStateAction<string>) => {
    const current = get(baseOperatorTokenAtom);
    const prev = current === UNSET ? readOperatorToken() : current;
    const rawNext = typeof update === "function" ? update(prev) : update;
    const trimmed = rawNext.trim();
    set(baseOperatorTokenAtom, trimmed);
    writeOperatorToken(trimmed);
  },
);

const readStoredTerrain3d = (): boolean => readLocalStorageKeys(TERRAIN_3D_STORAGE_KEYS) === "true";
const baseTerrain3dAtom = atom<boolean | typeof UNSET>(UNSET);

export const terrain3dAtom: WritableAtom<boolean, [SetStateAction<boolean>], void> = atom(
  get => {
    const current = get(baseTerrain3dAtom);
    return current === UNSET ? readStoredTerrain3d() : current;
  },
  (get, set, update: SetStateAction<boolean>) => {
    const current = get(baseTerrain3dAtom);
    const prev = current === UNSET ? readStoredTerrain3d() : current;
    const next = Boolean(typeof update === "function" ? update(prev) : update);
    set(baseTerrain3dAtom, next);
    writeLocalStorageKeys(TERRAIN_3D_STORAGE_KEYS, String(next));
  },
);

export const activeViewAtom = atom<View>("map");
export const searchPackIdAtom = atom<string>("");
export const layersOpenAtom = atom<boolean>(false);
export const legendOpenAtom = atom<boolean>(false);
export const qrTargetAtom = atom<QRTarget | null>(null);
