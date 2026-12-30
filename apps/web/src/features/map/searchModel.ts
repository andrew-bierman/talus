import type { Bounds, SearchResponse } from "@/lib/api";

export const MAX_SEARCH_CACHE_ENTRIES = 48;
export const LIVE_SEARCH_DEBOUNCE_MS = 140;
export const LIVE_SEARCH_MIN_CHARS = 2;

export interface HighlightSegment {
  text: string;
  matched: boolean;
}

/**
 * Bounded LRU cache for successful offline place search responses so
 * backspacing, switching scopes back, or repeating recent queries resolves in
 * 0 ms without a round trip.
 */
export class SearchResponseCache {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, SearchResponse>();

  constructor(maxEntries = MAX_SEARCH_CACHE_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  get(key: string): SearchResponse | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    // Refresh recency order for LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  set(key: string, value: SearchResponse): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export function shouldTriggerLiveSearch(query: string): boolean {
  return query.trim().length >= LIVE_SEARCH_MIN_CHARS;
}

export function buildSearchParams(query: string, packID: string, bounds: Bounds | null): URLSearchParams {
  const params = new URLSearchParams({ q: query.trim(), limit: "12" });
  if (packID) params.set("pack", packID);
  if (bounds) {
    // Round to 4 decimals (~11 m) so micro-pan jitter still hits the cache.
    params.set("bbox", bounds.map(v => Number(v.toFixed(4))).join(","));
  }
  return params;
}

export function nextSearchSelection(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) {
    return direction === 1 ? 0 : count - 1;
  }
  return (current + direction + count) % count;
}

const WORD_TOKEN_RE = /[\p{L}\p{N}\p{M}]+/gu;

function normalizeFold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/**
 * Splits a place name into matched/unmatched segments for FTS5-style word-prefix
 * query terms so users can visually scan results at a glance.
 */
export function highlightMatchSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const rawTerms = query.match(WORD_TOKEN_RE) ?? [];
  const terms = Array.from(new Set(rawTerms.map(normalizeFold).filter(Boolean)));
  if (terms.length === 0) return [{ text, matched: false }];

  // Walk each word token in the target text and highlight the longest matching
  // query prefix at the start of that word (matching SQLite FTS5 prefix semantics).
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(WORD_TOKEN_RE)) {
    const start = match.index;
    const word = match[0];
    if (start === undefined) continue;

    const foldedWord = normalizeFold(word);
    let bestPrefixLen = 0;
    for (const term of terms) {
      if (foldedWord.startsWith(term)) {
        bestPrefixLen = Math.max(bestPrefixLen, term.length);
      }
    }

    if (bestPrefixLen > 0) {
      if (start > cursor) {
        segments.push({ text: text.slice(cursor, start), matched: false });
      }
      // Map folded prefix length back onto original code points safely.
      let rawEnd = start;
      let foldedSeen = 0;
      for (const ch of word) {
        const foldedCharLen = normalizeFold(ch).length;
        if (foldedSeen >= bestPrefixLen && foldedCharLen > 0) break;
        rawEnd += ch.length;
        foldedSeen += foldedCharLen;
      }
      segments.push({ text: text.slice(start, rawEnd), matched: true });
      cursor = rawEnd;
    }
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }
  return segments.length > 0 ? segments : [{ text, matched: false }];
}
