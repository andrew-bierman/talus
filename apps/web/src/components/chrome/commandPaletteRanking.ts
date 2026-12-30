export const COMMAND_GROUPS = [
  "Views",
  "Actions",
  "Waypoints",
  "Packs",
  "Tracks",
  "Regions",
  "Advisories",
  "Manuals",
] as const;

export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export interface CommandCandidate {
  id: string;
  group: CommandGroup;
  kind: "view" | "action" | "waypoint" | "pack" | "track" | "region" | "advisory" | "manual";
  title: string;
  subtitle?: string;
  keywords?: string;
  shortcut?: string;
}

export interface CommandGroupResult<T extends CommandCandidate> {
  group: CommandGroup;
  items: T[];
}

const EMPTY_GROUP_LIMITS: Partial<Record<CommandGroup, number>> = {
  Waypoints: 3,
  Packs: 3,
  Tracks: 3,
  Regions: 3,
  Advisories: 2,
  Manuals: 2,
};

function normalizeText(value: string | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function scoreCandidate(candidate: CommandCandidate, query: string, tokens: string[]): number {
  const title = normalizeText(candidate.title);
  const subtitle = normalizeText(candidate.subtitle);
  const keywords = normalizeText(candidate.keywords);
  const group = normalizeText(candidate.group);
  const shortcut = normalizeText(candidate.shortcut);
  const shortcutTokens = shortcut.split(/[/,|]+/).map(part => part.trim()).filter(Boolean);
  const haystack = `${title} ${subtitle} ${keywords} ${group} ${shortcutTokens.join(" ")}`;
  if (!tokens.every(token => haystack.includes(token))) return -1;

  let score = 0;
  if (title === query) score += 1000;
  else if (title.startsWith(query)) score += 700;
  else if (title.includes(query)) score += 450 - Math.min(100, title.indexOf(query));
  else if (subtitle.includes(query)) score += 220;
  else if (keywords.includes(query)) score += 160;
  else if (shortcutTokens.includes(query)) score += 320;
  else score += 50;

  for (const token of tokens) {
    if (title.startsWith(token)) score += 70;
    else if (title.includes(` ${token}`)) score += 50;
    else if (title.includes(token)) score += 25;
    else if (subtitle.includes(token)) score += 14;
    else if (keywords.includes(token)) score += 8;
  }
  if (shortcutTokens.includes(query)) score += 180;
  return score;
}

// Returns matching entries grouped by category. Empty queries show the main
// views/actions plus a few examples from each saved collection; typed queries
// rank each category by title/subtitle/keyword relevance and cap noisy groups.
export function rankCommandEntries<T extends CommandCandidate>(
  entries: T[],
  rawQuery: string,
  options: { limit?: number; perGroup?: number } = {},
): T[] {
  const query = normalizeText(rawQuery);
  const limit = options.limit ?? 40;
  const perGroup = options.perGroup ?? 5;
  const buckets = new Map<CommandGroup, { item: T; score: number; order: number }[]>();
  entries.forEach((item, order) => {
    const bucket = buckets.get(item.group) ?? [];
    if (!query) {
      bucket.push({ item, score: 0, order });
    } else {
      const tokens = query.split(" ").filter(Boolean);
      const score = scoreCandidate(item, query, tokens);
      if (score >= 0) bucket.push({ item, score, order });
    }
    buckets.set(item.group, bucket);
  });

  const groups = COMMAND_GROUPS
    .map((group, groupOrder) => {
      const bucket = buckets.get(group);
      if (!bucket?.length) return null;
      if (query) {
        bucket.sort((a, b) => b.score - a.score || a.order - b.order);
      }
      const cap = query ? perGroup : (EMPTY_GROUP_LIMITS[group] ?? bucket.length);
      const items = bucket.slice(0, cap);
      return {
        group,
        items,
        bestScore: query ? items[0]!.score : 0,
        groupOrder,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  if (query) {
    groups.sort((a, b) => b.bestScore - a.bestScore || a.groupOrder - b.groupOrder);
  }

  const out: T[] = [];
  for (const group of groups) {
    for (const entry of group.items) {
      out.push(entry.item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export function groupCommandEntries<T extends CommandCandidate>(entries: T[]): CommandGroupResult<T>[] {
  const groups: CommandGroupResult<T>[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last?.group === entry.group) last.items.push(entry);
    else groups.push({ group: entry.group, items: [entry] });
  }
  return groups;
}
