import { clsx, type ClassValue } from "clsx";

// Compact Tailwind CSS v4 class-group conflict resolver keeping the single-file
// embedded ui/app.js bundle well within the 512 KiB repo-hygiene ceiling.
const SUPERSEDES: Record<string, readonly string[]> = {
  p: ["px", "py", "pt", "pr", "pb", "pl"],
  px: ["pl", "pr"],
  py: ["pt", "pb"],
  m: ["mx", "my", "mt", "mr", "mb", "ml"],
  mx: ["ml", "mr"],
  my: ["mt", "mb"],
  inset: ["ix", "iy", "top", "right", "bottom", "left"],
  ix: ["left", "right"],
  iy: ["top", "bottom"],
  gap: ["gx", "gy"],
};

const PREFIX_GROUPS: readonly [string, string][] = [
  ["inset-x-", "ix"], ["inset-y-", "iy"], ["inset-", "inset"],
  ["top-", "top"], ["right-", "right"], ["bottom-", "bottom"], ["left-", "left"],
  ["gap-x-", "gx"], ["gap-y-", "gy"], ["gap-", "gap"],
  ["px-", "px"], ["py-", "py"], ["pt-", "pt"], ["pr-", "pr"], ["pb-", "pb"], ["pl-", "pl"], ["p-", "p"],
  ["mx-", "mx"], ["my-", "my"], ["mt-", "mt"], ["mr-", "mr"], ["mb-", "mb"], ["ml-", "ml"], ["m-", "m"],
  ["min-w-", "minw"], ["max-w-", "maxw"], ["w-", "w"],
  ["min-h-", "minh"], ["max-h-", "maxh"], ["h-", "h"],
  ["bg-", "bg"], ["z-", "z"], ["items-", "items"], ["justify-", "justify"],
  ["opacity-", "opacity"], ["overflow-", "ovf"], ["ring-", "ring"],
];

function splitModifier(token: string): [string, string] {
  let depth = 0;
  let splitAt = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[") depth++;
    else if (ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) splitAt = i;
  }
  return splitAt === -1 ? ["", token] : [token.slice(0, splitAt + 1), token.slice(splitAt + 1)];
}

function classifyGroup(rawBase: string): string | null {
  const base = rawBase.startsWith("-") ? rawBase.slice(1) : rawBase;
  if (/^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|contents|hidden|sr-only|not-sr-only)$/.test(base)) return "disp";
  if (/^(?:static|fixed|absolute|relative|sticky)$/.test(base)) return "pos";
  if (/^flex-(?:row|col)(?:-reverse)?$/.test(base)) return "fdir";
  if (/^flex-(?:wrap|wrap-reverse|nowrap)$/.test(base)) return "fwrap";
  if (/^pointer-events-(?:none|auto)$/.test(base)) return "pe";
  if (/^text-(?:left|center|right|justify|start|end)$/.test(base)) return "ta";
  if (/^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/.test(base)) return "fw";
  if (/^font-(?:sans|serif|mono)$/.test(base)) return "ff";
  if (/^rounded(?:-|$)/.test(base)) return "rnd";
  if (/^shadow(?:-|$)/.test(base)) return "shd";
  if (/^border(?:-[0248])?$/.test(base)) return "bw";
  if (base.startsWith("text-")) {
    return /^text-(?:\[.*(?:px|rem|em)\]|xs|sm|base|lg|xl|\d+xl)$/.test(base) ? "fs" : "tc";
  }
  if (base.startsWith("border-")) {
    if (/^border-(?:solid|dashed|dotted|none|collapse|separate)$/.test(base)) return "bs";
    return /^border-[trblxy](?:-[0248])?$/.test(base) ? base.slice(0, 8) : "bc";
  }
  for (const [prefix, group] of PREFIX_GROUPS) {
    if (base.startsWith(prefix)) return group;
  }
  return null;
}

export function cn(...inputs: ClassValue[]): string {
  const joined = clsx(inputs);
  if (!joined) return "";
  const tokens = joined.trim().split(/\s+/);
  if (tokens.length <= 1) return tokens[0] ?? "";
  const seen = new Set<string>();
  const kept: string[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]!;
    const [mod, base] = splitModifier(token);
    const group = classifyGroup(base);
    const key = group ? `${mod}${group}` : `raw:${token}`;
    if (seen.has(key)) continue;
    kept.push(token);
    seen.add(key);
    if (group && SUPERSEDES[group]) {
      for (const sub of SUPERSEDES[group]!) seen.add(`${mod}${sub}`);
    }
  }
  kept.reverse();
  return kept.join(" ");
}
