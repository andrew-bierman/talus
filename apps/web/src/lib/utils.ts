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

const RE_DISP = /^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|contents|hidden|sr-only|not-sr-only)$/;
const RE_POS = /^(?:static|fixed|absolute|relative|sticky)$/;
const RE_FDIR = /^flex-(?:row|col)(?:-reverse)?$/;
const RE_FWRAP = /^flex-(?:wrap|wrap-reverse|nowrap)$/;
const RE_PE = /^pointer-events-(?:none|auto)$/;
const RE_TA = /^text-(?:left|center|right|justify|start|end)$/;
const RE_FW = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/;
const RE_FF = /^font-(?:sans|serif|mono)$/;
const RE_RND = /^rounded(?:-|$)/;
const RE_SHD = /^shadow(?:-|$)/;
const RE_BW = /^border(?:-[0248])?$/;
const RE_FS = /^text-(?:\[.*(?:px|rem|em)\]|xs|sm|base|lg|xl|\d+xl)$/;
const RE_BS = /^border-(?:solid|dashed|dotted|none|collapse|separate)$/;
const RE_BDIR = /^border-[trblxy](?:-[0248])?$/;
const RE_WS = /\s+/;

const GROUP_CACHE = new Map<string, string | null>();
const CN_CACHE = new Map<string, string>();
const MAX_GROUP_CACHE = 1024;
const MAX_CN_CACHE = 512;

function splitModifier(token: string): [string, string] {
  const lastColon = token.lastIndexOf(":");
  if (lastColon === -1) return ["", token];
  if (token.indexOf("[") === -1) {
    return [token.slice(0, lastColon + 1), token.slice(lastColon + 1)];
  }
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

function classifyGroupUncached(rawBase: string): string | null {
  const base = rawBase.startsWith("-") ? rawBase.slice(1) : rawBase;
  if (RE_DISP.test(base)) return "disp";
  if (RE_POS.test(base)) return "pos";
  if (RE_FDIR.test(base)) return "fdir";
  if (RE_FWRAP.test(base)) return "fwrap";
  if (RE_PE.test(base)) return "pe";
  if (RE_TA.test(base)) return "ta";
  if (RE_FW.test(base)) return "fw";
  if (RE_FF.test(base)) return "ff";
  if (RE_RND.test(base)) return "rnd";
  if (RE_SHD.test(base)) return "shd";
  if (RE_BW.test(base)) return "bw";
  if (base.startsWith("text-")) {
    return RE_FS.test(base) ? "fs" : "tc";
  }
  if (base.startsWith("border-")) {
    if (RE_BS.test(base)) return "bs";
    return RE_BDIR.test(base) ? base.slice(0, 8) : "bc";
  }
  for (const [prefix, group] of PREFIX_GROUPS) {
    if (base.startsWith(prefix)) return group;
  }
  return null;
}

function classifyGroup(rawBase: string): string | null {
  const cached = GROUP_CACHE.get(rawBase);
  if (cached !== undefined) return cached;
  const group = classifyGroupUncached(rawBase);
  if (GROUP_CACHE.size >= MAX_GROUP_CACHE) {
    GROUP_CACHE.clear();
  }
  GROUP_CACHE.set(rawBase, group);
  return group;
}

export function cn(...inputs: ClassValue[]): string {
  const joined = clsx(inputs);
  if (!joined) return "";
  const cached = CN_CACHE.get(joined);
  if (cached !== undefined) return cached;

  const trimmed = joined.trim();
  if (!trimmed) return "";
  const tokens = trimmed.split(RE_WS);
  if (tokens.length <= 1) {
    const single = tokens[0] ?? "";
    if (CN_CACHE.size >= MAX_CN_CACHE) CN_CACHE.clear();
    CN_CACHE.set(joined, single);
    return single;
  }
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
  const result = kept.join(" ");
  if (CN_CACHE.size >= MAX_CN_CACHE) CN_CACHE.clear();
  CN_CACHE.set(joined, result);
  return result;
}
