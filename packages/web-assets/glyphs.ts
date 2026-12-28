import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import opentype, { type Font, type Glyph, type PathCommand } from "opentype.js";

const FONT_SIZE = 24;
const BUFFER = 3;
const SUPERSAMPLE = 4;
const RADIUS = 8;
const CUTOFF = 0.25;
const INF = 1e20;

export interface GlyphRangeSpec {
  readonly start: number;
  readonly end: number;
  readonly include: (cp: number) => boolean;
}

export interface FontStackSpec {
  readonly name: string;
  readonly files: readonly string[];
}

export interface SdfGlyphMetrics {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly advance: number;
  readonly bitmap: Uint8Array | null;
}

export interface BuildOfflineGlyphsSummary {
  readonly stacks: string[];
  readonly totalFiles: number;
  readonly totalBytes: number;
}

type LineSegment = readonly [x0: number, y0: number, x1: number, y1: number];

interface ScanCrossing {
  readonly x: number;
  readonly dir: 1 | -1;
}

// Ranges written for every fontstack. Ranges with `include` filter to map-relevant
// Latin/punctuation codepoints so both weights stay comfortably under 300 KiB total;
// adjacent blocks receive valid empty fontstack PBFs (~32 B) to avoid 404s on rare chars.
export const GLYPH_RANGES: readonly GlyphRangeSpec[] = [
  {
    start: 0,
    end: 255,
    include: (cp: number) =>
      (cp >= 0x20 && cp <= 0x7e) ||
      cp === 0xa0 ||
      cp === 0xa9 ||
      cp === 0xae ||
      cp === 0xb0 ||
      cp === 0xb1 ||
      cp === 0xb2 ||
      cp === 0xb3 ||
      cp === 0xb7 ||
      (cp >= 0xc0 && cp <= 0xff),
  },
  {
    start: 256,
    end: 511,
    // Complete Latin Extended-A block (U+0100..U+017F: Ā–ž)
    include: (cp: number) => cp >= 0x0100 && cp <= 0x017f,
  },
  { start: 512, end: 767, include: () => false },
  { start: 768, end: 1023, include: () => false },
  { start: 7680, end: 7935, include: () => false },
  {
    start: 8192,
    end: 8447,
    // General Punctuation (–, —, ‘, ’, “, ”, •, …, ′, ″, ‹, ›)
    include: (cp: number) => cp >= 0x2010 && cp <= 0x203a,
  },
  { start: 8448, end: 8703, include: () => false },
];

export const FONT_STACKS: readonly FontStackSpec[] = [
  {
    name: "Noto Sans Regular",
    files: ["noto-sans-latin-400-normal.woff", "noto-sans-latin-ext-400-normal.woff"],
  },
  {
    name: "Noto Sans Medium",
    files: ["noto-sans-latin-500-normal.woff", "noto-sans-latin-ext-500-normal.woff"],
  },
];

function edt1d(
  grid: Float64Array,
  offset: number,
  stride: number,
  length: number,
  f: Float64Array,
  z: Float64Array,
  v: Int32Array,
): void {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 0; q < length; q++) {
    f[q] = grid[offset + q * stride] ?? 0;
  }
  let k = 0;
  for (let q = 1; q < length; q++) {
    let s: number;
    do {
      const r = v[k] ?? 0;
      const fq = f[q] ?? 0;
      const fr = f[r] ?? 0;
      s = (fq - fr + q * q - r * r) / (2 * q - 2 * r);
    } while (s <= (z[k] ?? -INF) && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < length; q++) {
    while ((z[k + 1] ?? INF) < q) k++;
    const r = v[k] ?? 0;
    const dx = q - r;
    grid[offset + q * stride] = (f[r] ?? 0) + dx * dx;
  }
}

function edt2d(data: Float64Array, width: number, height: number): void {
  const maxDim = Math.max(width, height);
  const f = new Float64Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  const v = new Int32Array(maxDim);
  for (let x = 0; x < width; x++) edt1d(data, x, width, height, f, z, v);
  for (let y = 0; y < height; y++) edt1d(data, y * width, 1, width, f, z, v);
}

function flattenGlyphSegments(
  commands: readonly PathCommand[],
  scale: number,
  originX: number,
  originY: number,
  ss: number,
): LineSegment[] {
  const segments: LineSegment[] = [];
  let startX = 0;
  let startY = 0;
  let curX = 0;
  let curY = 0;

  const toGridX = (x: number): number => (x * scale - originX) * ss;
  const toGridY = (y: number): number => (originY - y * scale) * ss;
  const addLine = (x0: number, y0: number, x1: number, y1: number): void => {
    if (y0 !== y1) segments.push([x0, y0, x1, y1]);
  };

  for (const cmd of commands) {
    if (cmd.type === "M") {
      curX = startX = toGridX(cmd.x);
      curY = startY = toGridY(cmd.y);
    } else if (cmd.type === "L") {
      const nx = toGridX(cmd.x);
      const ny = toGridY(cmd.y);
      addLine(curX, curY, nx, ny);
      curX = nx;
      curY = ny;
    } else if (cmd.type === "Q") {
      const cx = toGridX(cmd.x1);
      const cy = toGridY(cmd.y1);
      const nx = toGridX(cmd.x);
      const ny = toGridY(cmd.y);
      const steps = 8;
      let px = curX;
      let py = curY;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const qx = mt * mt * curX + 2 * mt * t * cx + t * t * nx;
        const qy = mt * mt * curY + 2 * mt * t * cy + t * t * ny;
        addLine(px, py, qx, qy);
        px = qx;
        py = qy;
      }
      curX = nx;
      curY = ny;
    } else if (cmd.type === "C") {
      const c1x = toGridX(cmd.x1);
      const c1y = toGridY(cmd.y1);
      const c2x = toGridX(cmd.x2);
      const c2y = toGridY(cmd.y2);
      const nx = toGridX(cmd.x);
      const ny = toGridY(cmd.y);
      const steps = 10;
      let px = curX;
      let py = curY;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const bx = mt * mt * mt * curX + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * nx;
        const by = mt * mt * mt * curY + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * ny;
        addLine(px, py, bx, by);
        px = bx;
        py = by;
      }
      curX = nx;
      curY = ny;
    } else if (cmd.type === "Z") {
      addLine(curX, curY, startX, startY);
      curX = startX;
      curY = startY;
    }
  }
  return segments;
}

function rasterizeSdfGlyph(glyph: Glyph, unitsPerEm: number, ascenderPx: number): SdfGlyphMetrics {
  const scale = FONT_SIZE / unitsPerEm;
  const advance = Math.max(0, Math.round((glyph.advanceWidth || 0) * scale));
  const bbox = glyph.getBoundingBox();

  if (bbox.isEmpty() || !glyph.path?.commands?.length) {
    return {
      width: 0,
      height: 0,
      left: 0,
      top: -ascenderPx,
      advance,
      bitmap: null,
    };
  }

  const xMin = Math.floor(bbox.x1 * scale);
  const xMax = Math.ceil(bbox.x2 * scale);
  const yMin = Math.floor(bbox.y1 * scale);
  const yMax = Math.ceil(bbox.y2 * scale);

  const width = Math.max(1, xMax - xMin);
  const height = Math.max(1, yMax - yMin);
  const bmpW = width + BUFFER * 2;
  const bmpH = height + BUFFER * 2;

  const ssW = bmpW * SUPERSAMPLE;
  const ssH = bmpH * SUPERSAMPLE;
  const subMask = new Uint8Array(ssW * ssH);
  const segments = flattenGlyphSegments(
    glyph.path.commands,
    scale,
    xMin - BUFFER,
    yMax + BUFFER,
    SUPERSAMPLE,
  );

  const crossings: ScanCrossing[] = [];
  for (let sy = 0; sy < ssH; sy++) {
    const scanY = sy + 0.5;
    crossings.length = 0;
    for (const [x0, y0, x1, y1] of segments) {
      if ((y0 <= scanY && y1 > scanY) || (y1 <= scanY && y0 > scanY)) {
        const dir: 1 | -1 = y1 > y0 ? 1 : -1;
        const ix = x0 + ((scanY - y0) / (y1 - y0)) * (x1 - x0);
        crossings.push({ x: ix, dir });
      }
    }
    if (crossings.length < 2) continue;
    crossings.sort((a, b) => a.x - b.x);
    let winding = 0;
    let spanStart = 0;
    const rowOffset = sy * ssW;
    for (const crossing of crossings) {
      const prev = winding;
      winding += crossing.dir;
      if (prev === 0 && winding !== 0) {
        spanStart = crossing.x;
      } else if (prev !== 0 && winding === 0) {
        const xStart = Math.max(0, Math.floor(spanStart + 0.5));
        const xEnd = Math.min(ssW, Math.floor(crossing.x + 0.5));
        for (let sx = xStart; sx < xEnd; sx++) {
          subMask[rowOffset + sx] = 1;
        }
      }
    }
  }

  const len = bmpW * bmpH;
  const outer = new Float64Array(len);
  const inner = new Float64Array(len);
  const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);

  for (let py = 0; py < bmpH; py++) {
    for (let px = 0; px < bmpW; px++) {
      let sum = 0;
      const baseY = py * SUPERSAMPLE;
      const baseX = px * SUPERSAMPLE;
      for (let dy = 0; dy < SUPERSAMPLE; dy++) {
        const rOff = (baseY + dy) * ssW + baseX;
        for (let dx = 0; dx < SUPERSAMPLE; dx++) {
          sum += subMask[rOff + dx] ?? 0;
        }
      }
      const a = sum * invSamples;
      const idx = py * bmpW + px;
      if (a >= 1) {
        outer[idx] = 0;
        inner[idx] = INF;
      } else if (a <= 0) {
        outer[idx] = INF;
        inner[idx] = 0;
      } else {
        const doOut = Math.max(0, 0.5 - a);
        const doIn = Math.max(0, a - 0.5);
        outer[idx] = doOut * doOut;
        inner[idx] = doIn * doIn;
      }
    }
  }

  edt2d(outer, bmpW, bmpH);
  edt2d(inner, bmpW, bmpH);

  const bitmap = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    const d = Math.sqrt(outer[i] ?? 0) - Math.sqrt(inner[i] ?? 0);
    const val = Math.round(255 - 255 * (d / RADIUS + CUTOFF));
    bitmap[i] = val < 0 ? 0 : val > 255 ? 255 : val;
  }

  return {
    width,
    height,
    left: xMin,
    top: yMax - ascenderPx,
    advance,
    bitmap,
  };
}

function writeVarint(out: number[], value: number): void {
  let v = value >>> 0;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
}

function writeSVarint(out: number[], value: number): void {
  const zigzag = ((value << 1) ^ (value >> 31)) >>> 0;
  writeVarint(out, zigzag);
}

function writeBytesField(out: number[], fieldNumber: number, bytes: Uint8Array): void {
  writeVarint(out, (fieldNumber << 3) | 2);
  writeVarint(out, bytes.length);
  for (const byte of bytes) out.push(byte);
}

function encodeGlyphMessage(id: number, metrics: SdfGlyphMetrics): Uint8Array {
  const out: number[] = [];
  writeVarint(out, (1 << 3) | 0);
  writeVarint(out, id);
  if (metrics.bitmap) {
    writeBytesField(out, 2, metrics.bitmap);
  }
  writeVarint(out, (3 << 3) | 0);
  writeVarint(out, metrics.width);
  writeVarint(out, (4 << 3) | 0);
  writeVarint(out, metrics.height);
  writeVarint(out, (5 << 3) | 0);
  writeSVarint(out, metrics.left);
  writeVarint(out, (6 << 3) | 0);
  writeSVarint(out, metrics.top);
  writeVarint(out, (7 << 3) | 0);
  writeVarint(out, metrics.advance);
  return Uint8Array.from(out);
}

export function encodeFontstackPbf(
  stackName: string,
  startCode: number,
  endCode: number,
  encodedGlyphs: readonly Uint8Array[],
): Uint8Array {
  const encoder = new TextEncoder();
  const fsBytes: number[] = [];
  writeBytesField(fsBytes, 1, encoder.encode(stackName));
  writeBytesField(fsBytes, 2, encoder.encode(`${startCode}-${endCode}`));
  for (const glyphBytes of encodedGlyphs) {
    writeBytesField(fsBytes, 3, glyphBytes);
  }
  const root: number[] = [];
  writeBytesField(root, 1, Uint8Array.from(fsBytes));
  return Uint8Array.from(root);
}

export async function buildOfflineGlyphs(
  notoPackageRoot: string,
  glyphsOutputRoot: string,
): Promise<BuildOfflineGlyphsSummary> {
  const filesDir = join(notoPackageRoot, "files");
  let totalBytes = 0;
  let totalFiles = 0;

  for (const stack of FONT_STACKS) {
    const fonts: Font[] = [];
    for (const filename of stack.files) {
      const buf = await readFile(join(filesDir, filename));
      fonts.push(opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    }
    const primary = fonts[0];
    if (!primary) {
      throw new Error(`Font stack ${stack.name} contains no font files`);
    }
    const ascenderPx = Math.round((primary.ascender * FONT_SIZE) / primary.unitsPerEm);
    const stackDir = join(glyphsOutputRoot, stack.name);
    await mkdir(stackDir, { recursive: true });

    for (const rangeSpec of GLYPH_RANGES) {
      const { start: startCode, end: endCode, include } = rangeSpec;
      const encodedGlyphs: Uint8Array[] = [];
      for (let cp = startCode; cp <= endCode; cp++) {
        if (!include(cp)) continue;
        const ch = String.fromCodePoint(cp);
        let chosenFont: Font | null = null;
        let glyph: Glyph | null = null;
        for (const f of fonts) {
          const idx = f.charToGlyphIndex(ch);
          if (idx > 0) {
            chosenFont = f;
            glyph = f.glyphs.get(idx);
            break;
          }
        }
        if (!glyph || !chosenFont) continue;
        const metrics = rasterizeSdfGlyph(glyph, chosenFont.unitsPerEm, ascenderPx);
        encodedGlyphs.push(encodeGlyphMessage(cp, metrics));
      }
      const pbf = encodeFontstackPbf(stack.name, startCode, endCode, encodedGlyphs);
      const outPath = join(stackDir, `${startCode}-${endCode}.pbf`);
      await writeFile(outPath, pbf);
      totalBytes += pbf.byteLength;
      totalFiles++;
    }
  }

  return { stacks: FONT_STACKS.map(s => s.name), totalFiles, totalBytes };
}
