import type { Pack } from "@/lib/api";

export type PackSort = "recent" | "name" | "size" | "places";

export const PACK_SORT_OPTIONS: readonly { value: PackSort; label: string }[] = [
  { value: "recent", label: "Recent" },
  { value: "name", label: "Name" },
  { value: "size", label: "Largest" },
  { value: "places", label: "Most places" },
];

export interface PackTotals {
  packs: number;
  bytes: number;
  places: number;
}

export function packDisplayName(pack: Pack): string {
  return pack.name || pack.id;
}

export function filterPacks(packs: readonly Pack[], query: string): Pack[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...packs];
  return packs.filter(pack => packDisplayName(pack).toLocaleLowerCase().includes(needle) || pack.id.toLocaleLowerCase().includes(needle));
}

export function sortPacks(packs: readonly Pack[], sort: PackSort): Pack[] {
  const copy = [...packs];
  if (sort === "name") {
    return copy.sort((a, b) =>
      packDisplayName(a).localeCompare(packDisplayName(b), undefined, { numeric: true, sensitivity: "base" }) ||
      a.id.localeCompare(b.id));
  }
  if (sort === "size") {
    return copy.sort((a, b) => b.bytes - a.bytes || b.placeCount - a.placeCount || a.id.localeCompare(b.id));
  }
  if (sort === "places") {
    return copy.sort((a, b) => b.placeCount - a.placeCount || b.bytes - a.bytes || a.id.localeCompare(b.id));
  }
  const createdAt = (pack: Pack) => {
    const time = Date.parse(pack.createdAt);
    return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
  };
  return copy.sort((a, b) => {
    const left = createdAt(a);
    const right = createdAt(b);
    if (left === right) return 0;
    return right > left ? 1 : -1;
  });
}

export function filterAndSortPacks(packs: readonly Pack[], query: string, sort: PackSort): Pack[] {
  return sortPacks(filterPacks(packs, query), sort);
}

export function packTotals(packs: readonly Pack[]): PackTotals {
  return packs.reduce<PackTotals>(
    (totals, pack) => ({
      packs: totals.packs + 1,
      bytes: totals.bytes + (Number.isFinite(pack.bytes) ? pack.bytes : 0),
      places: totals.places + (Number.isFinite(pack.placeCount) ? pack.placeCount : 0),
    }),
    { packs: 0, bytes: 0, places: 0 },
  );
}

export function packCountLabel(count: number): string {
  return `${count} ${count === 1 ? "pack" : "packs"}`;
}

export function packPlacesLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "place" : "places"}`;
}
