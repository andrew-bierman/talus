// Pure-TypeScript ISO/IEC 18004 Model 2 QR Code encoder (Byte mode, ECC Level L,
// Versions 1–14, up to 458 UTF-8 bytes) for 100% offline SVG rendering with zero
// external dependencies or network requests.

export interface QRCodeMatrix {
  version: number;
  size: number;
  mask: number;
  modules: boolean[][];
}

// ISO/IEC 18004 Table 9 — ECC Level L (format bits 01) for Versions 1..14:
// [totalCodewords, ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]
const LEVEL_L_BLOCKS: readonly [number, number, number, number, number, number][] = [
  [26, 7, 1, 19, 0, 0],     // v1:  19 data bytes -> 17 payload bytes
  [44, 10, 1, 34, 0, 0],    // v2:  34 data bytes -> 32 payload bytes
  [70, 15, 1, 55, 0, 0],    // v3:  55 data bytes -> 53 payload bytes
  [100, 20, 1, 80, 0, 0],   // v4:  80 data bytes -> 78 payload bytes
  [134, 26, 1, 108, 0, 0],  // v5: 108 data bytes -> 106 payload bytes
  [172, 18, 2, 68, 0, 0],   // v6: 136 data bytes -> 134 payload bytes
  [196, 20, 2, 78, 0, 0],   // v7: 156 data bytes -> 154 payload bytes
  [242, 24, 2, 97, 0, 0],   // v8: 194 data bytes -> 192 payload bytes
  [292, 30, 2, 116, 0, 0],  // v9: 232 data bytes -> 230 payload bytes
  [346, 18, 2, 68, 2, 69],  // v10: 274 data bytes -> 271 payload bytes
  [404, 20, 4, 81, 0, 0],   // v11: 324 data bytes -> 321 payload bytes
  [466, 24, 2, 92, 2, 93],  // v12: 370 data bytes -> 367 payload bytes
  [532, 26, 4, 107, 0, 0],  // v13: 428 data bytes -> 425 payload bytes
  [581, 30, 3, 115, 1, 116], // v14: 461 data bytes -> 458 payload bytes
];

// ISO/IEC 18004 Table E.1 — Alignment pattern center coordinates for Versions 1..14.
const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
];

// GF(256) log/exp tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
})();

const UTF8_ENCODER = new TextEncoder();
const RS_GENERATOR_CACHE = new Map<number, Uint8Array>();
// Reusable scratch arrays for zero-allocation penalty scoring (max v14 size = 73).
const PENALTY_RUN_LEN = new Uint8Array(80);
const PENALTY_RUN_DARK = new Uint8Array(80);

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  const cached = RS_GENERATOR_CACHE.get(degree);
  if (cached) return cached;
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, root);
    }
    poly = next;
  }
  RS_GENERATOR_CACHE.set(degree, poly);
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function chooseVersion(byteLength: number): number {
  for (let v = 1; v <= LEVEL_L_BLOCKS.length; v++) {
    const [, , g1, d1, g2, d2] = LEVEL_L_BLOCKS[v - 1]!;
    const dataCapacity = g1 * d1 + g2 * d2;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxBytes = Math.floor((dataCapacity * 8 - headerBits) / 8);
    if (byteLength <= maxBytes) return v;
  }
  throw new Error("Text is too long for an offline QR code (max 458 bytes).");
}

function buildCodewords(version: number, payload: Uint8Array): Uint8Array {
  const [totalCodewords, ecLen, g1, d1, g2, d2] = LEVEL_L_BLOCKS[version - 1]!;
  const totalData = g1 * d1 + g2 * d2;
  const dataBytes = new Uint8Array(totalData);
  let bitPos = 0;
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) {
      if ((value >>> i) & 1) {
        dataBytes[bitPos >>> 3]! |= 1 << (7 - (bitPos & 7));
      }
      bitPos++;
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(payload.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < payload.length; i++) pushBits(payload[i]!, 8);

  const capacityBits = totalData * 8;
  bitPos += Math.min(4, capacityBits - bitPos);
  const usedBytes = (bitPos + 7) >>> 3;
  for (let i = usedBytes, p = 0; i < totalData; i++, p ^= 1) {
    dataBytes[i] = p === 0 ? 0xec : 0x11;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < g1; i++) {
    const block = dataBytes.subarray(offset, offset + d1);
    offset += d1;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecLen));
  }
  for (let i = 0; i < g2; i++) {
    const block = dataBytes.subarray(offset, offset + d2);
    offset += d2;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecLen));
  }

  const out = new Uint8Array(totalCodewords);
  let pos = 0;
  const maxDataLen = Math.max(d1, d2);
  for (let col = 0; col < maxDataLen; col++) {
    for (const block of dataBlocks) {
      if (col < block.length) out[pos++] = block[col]!;
    }
  }
  for (let col = 0; col < ecLen; col++) {
    for (const block of ecBlocks) out[pos++] = block[col]!;
  }
  return out;
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return false;
  }
}

function formatBits(eccFormatBits: number, mask: number): number {
  const data = ((eccFormatBits & 0b11) << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function writeFormatModulesFlat(modules: Uint8Array, isFunc: Uint8Array | null, size: number, mask: number) {
  // Level L format indicator in ISO/IEC 18004 is 01.
  const bits = formatBits(0b01, mask);
  const set = (r: number, c: number, v: number) => {
    const idx = r * size + c;
    modules[idx] = v;
    if (isFunc) isFunc[idx] = 1;
  };
  for (let i = 0; i <= 5; i++) set(8, i, (bits >>> (14 - i)) & 1);
  set(8, 7, (bits >>> 8) & 1);
  set(8, 8, (bits >>> 7) & 1);
  set(7, 8, (bits >>> 6) & 1);
  for (let i = 9; i < 15; i++) set(14 - i, 8, (bits >>> (14 - i)) & 1);

  for (let i = 0; i < 8; i++) set(8, size - 1 - i, (bits >>> i) & 1);
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, (bits >>> i) & 1);
  set(size - 8, 8, 1); // Fixed dark module
}

function scoreFlatLine(grid: Uint8Array, start: number, stride: number, size: number): number {
  let score = 0;
  let runColor = grid[start]!;
  let runLen = 1;
  let runCount = 0;

  for (let i = 1, pos = start + stride; i < size; i++, pos += stride) {
    const c = grid[pos]!;
    if (c === runColor) {
      runLen++;
    } else {
      PENALTY_RUN_DARK[runCount] = runColor;
      PENALTY_RUN_LEN[runCount] = runLen;
      runCount++;
      if (runLen >= 5) score += 3 + (runLen - 5);
      runColor = c;
      runLen = 1;
    }
  }
  PENALTY_RUN_DARK[runCount] = runColor;
  PENALTY_RUN_LEN[runCount] = runLen;
  runCount++;
  if (runLen >= 5) score += 3 + (runLen - 5);

  for (let i = 0; i + 4 < runCount; i++) {
    if (!PENALTY_RUN_DARK[i]) continue;
    const a = PENALTY_RUN_LEN[i]!;
    const b = PENALTY_RUN_LEN[i + 1]!;
    const c = PENALTY_RUN_LEN[i + 2]!;
    const d = PENALTY_RUN_LEN[i + 3]!;
    const e = PENALTY_RUN_LEN[i + 4]!;
    if (a === b && b === d && d === e && c === 3 * a) {
      const before = i > 0 ? PENALTY_RUN_LEN[i - 1]! : 4 * a;
      const after = i + 5 < runCount ? PENALTY_RUN_LEN[i + 5]! : 4 * a;
      if (before >= 4 * a || after >= 4 * a) score += 40;
    }
  }
  return score;
}

function penaltyScoreFlat(grid: Uint8Array, size: number): number {
  let score = 0;
  for (let r = 0; r < size; r++) score += scoreFlatLine(grid, r * size, 1, size);
  for (let c = 0; c < size; c++) score += scoreFlatLine(grid, c, size, size);

  for (let r = 0; r < size - 1; r++) {
    const rowOff = r * size;
    const nextOff = rowOff + size;
    for (let c = 0; c < size - 1; c++) {
      const v = grid[rowOff + c]!;
      if (v === grid[rowOff + c + 1] && v === grid[nextOff + c] && v === grid[nextOff + c + 1]) {
        score += 3;
      }
    }
  }

  let dark = 0;
  const total = size * size;
  for (let i = 0; i < total; i++) dark += grid[i]!;
  const pct = (dark * 100) / total;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function encodeQR(text: string): QRCodeMatrix {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("QR payload cannot be empty.");
  const payload = UTF8_ENCODER.encode(trimmed);
  const version = chooseVersion(payload.length);
  const size = 17 + version * 4;
  const codewords = buildCodewords(version, payload);

  const totalCells = size * size;
  const baseModules = new Uint8Array(totalCells);
  const isFunc = new Uint8Array(totalCells);
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    const idx = r * size + c;
    baseModules[idx] = dark ? 1 : 0;
    isFunc[idx] = 1;
  };

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onRing = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(top + dr, left + dc, inOuter && (onRing || inCore));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  const centers = ALIGNMENT_CENTERS[version - 1]!;
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  writeFormatModulesFlat(baseModules, isFunc, size, 0);
  if (version >= 7) {
    const vBits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((vBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFunc(b, a, dark);
      setFunc(a, b, dark);
    }
  }

  // Zig-zag 2-column placement from right to left, skipping vertical timing column 6.
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      const rowOff = r * size;
      for (let dx = 0; dx <= 1; dx++) {
        const c = right - dx;
        const idx = rowOff + c;
        if (isFunc[idx]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseModules[idx] = dark;
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Infinity;
  let candidate = new Uint8Array(totalCells);
  let bestFlat = new Uint8Array(totalCells);

  for (let mask = 0; mask < 8; mask++) {
    for (let r = 0; r < size; r++) {
      const rowOff = r * size;
      for (let c = 0; c < size; c++) {
        const idx = rowOff + c;
        const val = baseModules[idx]!;
        candidate[idx] = isFunc[idx] ? val : maskBit(mask, r, c) ? val ^ 1 : val;
      }
    }
    writeFormatModulesFlat(candidate, null, size, mask);
    const score = penaltyScoreFlat(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      const swap = bestFlat;
      bestFlat = candidate;
      candidate = swap;
    }
  }

  const modules: boolean[][] = new Array(size);
  for (let r = 0; r < size; r++) {
    const row = new Array<boolean>(size);
    const rowOff = r * size;
    for (let c = 0; c < size; c++) {
      row[c] = bestFlat[rowOff + c] === 1;
    }
    modules[r] = row;
  }

  return { version, size, mask: bestMask, modules };
}

// Compiles a QR matrix into a single SVG path string with a quiet-zone margin.
export function qrSVGPath(matrix: QRCodeMatrix, margin = 3): { viewBox: string; path: string } {
  const span = matrix.size + margin * 2;
  const segments: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    const row = matrix.modules[r]!;
    let c = 0;
    while (c < matrix.size) {
      if (!row[c]) {
        c++;
        continue;
      }
      let run = 1;
      while (c + run < matrix.size && row[c + run]) run++;
      segments.push(`M${c + margin},${r + margin}h${run}v1h-${run}z`);
      c += run;
    }
  }
  return { viewBox: `0 0 ${span} ${span}`, path: segments.join("") };
}
