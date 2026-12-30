import type { CatalogRegion, LibraryEntry } from "@/lib/api";
import { roleLabel } from "@/lib/geo";
import type { CatalogFilter } from "./LibraryInstalledSections";

const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
const WHITESPACE_RE = /\s+/;

const entryHaystackCache = new WeakMap<LibraryEntry, string>();
const regionHaystackCache = new WeakMap<CatalogRegion, string>();

// Diacritic-insensitive lowercase normalization with a zero-NFD fast path for pure ASCII text.
export function normalizeLibrarySearch(text: string): string {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      return text.normalize("NFD").replace(COMBINING_MARKS_RE, "").toLowerCase();
    }
  }
  return text.toLowerCase();
}

function tokenizeQuery(normalizedQuery: string): string[] {
  const trimmed = normalizedQuery.trim();
  if (!trimmed) return [];
  return trimmed.split(WHITESPACE_RE);
}

function matchesAllTokens(haystack: string, tokens: readonly string[]): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (!haystack.includes(tokens[i]!)) return false;
  }
  return true;
}

function entryHaystack(entry: LibraryEntry): string {
  let cached = entryHaystackCache.get(entry);
  if (cached !== undefined) return cached;
  cached = normalizeLibrarySearch(`${entry.title} ${entry.id} ${roleLabel(entry.role, entry.format)} ${entry.license}`);
  entryHaystackCache.set(entry, cached);
  return cached;
}

function regionHaystack(region: CatalogRegion): string {
  let cached = regionHaystackCache.get(region);
  if (cached !== undefined) return cached;
  const parts: string[] = [region.name, region.subtitle, region.id];
  const datasets = region.datasets;
  if (datasets) {
    for (let i = 0; i < datasets.length; i++) {
      const ds = datasets[i]!;
      parts.push(ds.role, roleLabel(ds.role), ds.title);
    }
  }
  cached = normalizeLibrarySearch(parts.join(" "));
  regionHaystackCache.set(region, cached);
  return cached;
}

export function filterLibraryEntries(entries: LibraryEntry[], filter: CatalogFilter, normalizedQuery: string): LibraryEntry[] {
  if (filter === "available") return [];
  const tokens = tokenizeQuery(normalizedQuery);
  if (tokens.length === 0) return entries;
  return entries.filter(entry => matchesAllTokens(entryHaystack(entry), tokens));
}

export function filterCatalogRegions(
  catalog: CatalogRegion[] | null,
  filter: CatalogFilter,
  normalizedQuery: string,
): CatalogRegion[] | null {
  if (!catalog) return null;
  const tokens = tokenizeQuery(normalizedQuery);
  if (filter === "all" && tokens.length === 0) return catalog;
  return catalog.filter(region => {
    if (filter === "installed" && !region.installed) return false;
    if (filter === "available" && region.installed) return false;
    if (tokens.length === 0) return true;
    return matchesAllTokens(regionHaystack(region), tokens);
  });
}
