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

function createPersistedStringAtom<T extends string>(
  keys: readonly [primary: string, alias: string],
  normalize: (raw: string | null) => T,
): WritableAtom<T, [SetStateAction<T>], void> {
  const read = (): T => normalize(readLocalStorageKeys(keys));
  const baseAtom = atom<T>(read());
  baseAtom.onMount = setAtom => {
    setAtom(read());
  };
  return atom(
    get => get(baseAtom),
    (get, set, update: SetStateAction<T>) => {
      const prev = get(baseAtom);
      const rawNext = typeof update === "function" ? (update as (current: T) => T)(prev) : update;
      const next = normalize(rawNext);
      set(baseAtom, next);
      writeLocalStorageKeys(keys, next);
    },
  );
}

export const themeAtom = createPersistedStringAtom<Theme>(
  THEME_STORAGE_KEYS,
  raw => (raw === "night" ? "night" : "day"),
);

export const unitsAtom = createPersistedStringAtom<Units>(
  UNITS_STORAGE_KEYS,
  raw => (raw === "metric" ? "metric" : "imperial"),
);

const baseOperatorTokenAtom = atom<string>(readOperatorToken());
baseOperatorTokenAtom.onMount = setAtom => {
  setAtom(readOperatorToken());
};

export const operatorTokenAtom: WritableAtom<string, [SetStateAction<string>], void> = atom(
  get => get(baseOperatorTokenAtom),
  (get, set, update: SetStateAction<string>) => {
    const prev = get(baseOperatorTokenAtom);
    const rawNext = typeof update === "function" ? update(prev) : update;
    const trimmed = rawNext.trim();
    set(baseOperatorTokenAtom, trimmed);
    writeOperatorToken(trimmed);
  },
);

const readStoredTerrain3d = (): boolean => readLocalStorageKeys(TERRAIN_3D_STORAGE_KEYS) === "true";
const baseTerrain3dAtom = atom<boolean>(readStoredTerrain3d());
baseTerrain3dAtom.onMount = setAtom => {
  setAtom(readStoredTerrain3d());
};

export const terrain3dAtom: WritableAtom<boolean, [SetStateAction<boolean>], void> = atom(
  get => get(baseTerrain3dAtom),
  (get, set, update: SetStateAction<boolean>) => {
    const prev = get(baseTerrain3dAtom);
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
