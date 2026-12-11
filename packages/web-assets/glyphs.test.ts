import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "bun:test";
import { buildOfflineGlyphs, FONT_STACKS, GLYPH_RANGES } from "./glyphs.ts";

const require = createRequire(import.meta.url);

interface DecodedGlyph {
  id: number;
  width: number;
  height: number;
  left: number;
  top: number;
  advance: number;
  bitmap: Uint8Array | null;
}

interface DecodedFontstack {
  name: string;
  range: string;
  glyphs: Map<number, DecodedGlyph>;
}

function readVarint(buf: Uint8Array, startPos: number): [value: number, nextPos: number] {
  let pos = startPos;
  let result = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos] ?? 0;
    pos++;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result >>> 0, pos];
    shift += 7;
  }
  throw new Error("Truncated varint in glyph PBF");
}

function zigzagDecode(n: number): number {
  return (n >>> 1) ^ -(n & 1);
}

// Mirrors MapLibre GL JS `parseGlyphPbf` wire decoding (`glyphs.proto`).
function decodeMapLibreGlyphPbf(buf: Uint8Array): DecodedFontstack {
  const [rootTag, pos0] = readVarint(buf, 0);
  assert.equal(rootTag, (1 << 3) | 2, "Expected outer fontstack message (field 1, wire 2)");
  const [fsLen, fsStart] = readVarint(buf, pos0);
  const fsEnd = fsStart + fsLen;
  assert.equal(fsEnd, buf.length, "Fontstack message should span buffer");

  let pos = fsStart;
  let name = "";
  let range = "";
  const glyphs = new Map<number, DecodedGlyph>();
  const decoder = new TextDecoder();

  while (pos < fsEnd) {
    const [tag, nextPos] = readVarint(buf, pos);
    pos = nextPos;
    const field = tag >>> 3;
    const wire = tag & 7;
    assert.equal(wire, 2, `Unexpected wire type ${wire} on fontstack field ${field}`);
    const [len, subStart] = readVarint(buf, pos);
    const sub = buf.subarray(subStart, subStart + len);
    pos = subStart + len;

    if (field === 1) name = decoder.decode(sub);
    else if (field === 2) range = decoder.decode(sub);
    else if (field === 3) {
      let gp = 0;
      const g: DecodedGlyph = {
        id: 0,
        width: 0,
        height: 0,
        left: 0,
        top: 0,
        advance: 0,
        bitmap: null,
      };
      while (gp < sub.length) {
        const [gt, gp1] = readVarint(sub, gp);
        gp = gp1;
        const gf = gt >>> 3;
        const gw = gt & 7;
        if (gw === 0) {
          const [v, gp2] = readVarint(sub, gp);
          gp = gp2;
          if (gf === 1) g.id = v;
          else if (gf === 3) g.width = v;
          else if (gf === 4) g.height = v;
          else if (gf === 5) g.left = zigzagDecode(v);
          else if (gf === 6) g.top = zigzagDecode(v);
          else if (gf === 7) g.advance = v;
        } else if (gw === 2) {
          const [bl, bp] = readVarint(sub, gp);
          g.bitmap = sub.subarray(bp, bp + bl);
          gp = bp + bl;
        } else {
          throw new Error(`Unexpected glyph wire type ${gw}`);
        }
      }
      if (g.bitmap !== null) {
        assert.equal(
          g.bitmap.length,
          (g.width + 6) * (g.height + 6),
          `Glyph ${g.id} bitmap size must equal (width+6)*(height+6)`,
        );
      }
      glyphs.set(g.id, g);
    }
  }
  return { name, range, glyphs };
}

test("buildOfflineGlyphs generates valid MapLibre SDF PBF stacks under 300 KiB", async () => {
  const scratchBase = process.env.TMPDIR || process.env.XDG_CACHE_HOME || tmpdir();
  const outDir = await mkdtemp(join(scratchBase, "talus-glyphs-test-"));
  try {
    const notoRoot = dirname(require.resolve("@fontsource/noto-sans/package.json"));
    const summary = await buildOfflineGlyphs(notoRoot, outDir);

    assert.deepEqual(summary.stacks, ["Noto Sans Regular", "Noto Sans Medium"]);
    assert.equal(summary.totalFiles, FONT_STACKS.length * GLYPH_RANGES.length);
    assert.ok(
      summary.totalBytes > 100_000 && summary.totalBytes < 300 * 1024,
      `Expected total glyph payload < 300 KiB, got ${summary.totalBytes} B`,
    );

    const stackDirs = (await readdir(outDir)).sort();
    assert.deepEqual(stackDirs, ["Noto Sans Medium", "Noto Sans Regular"]);

    const reg0 = decodeMapLibreGlyphPbf(await readFile(join(outDir, "Noto Sans Regular", "0-255.pbf")));
    const med0 = decodeMapLibreGlyphPbf(await readFile(join(outDir, "Noto Sans Medium", "0-255.pbf")));
    assert.equal(reg0.name, "Noto Sans Regular");
    assert.equal(reg0.range, "0-255");
    assert.equal(med0.name, "Noto Sans Medium");

    // Verify ASCII letters, digits, space, degree symbol, copyright, and accented Latin-1 exist
    for (const ch of [" ", "A", "g", "0", "9", "-", "°", "©", "ñ", "é"]) {
      const cp = ch.codePointAt(0);
      assert.ok(cp !== undefined);
      assert.ok(reg0.glyphs.has(cp), `Missing Regular glyph for ${ch} (${cp})`);
      assert.ok(med0.glyphs.has(cp), `Missing Medium glyph for ${ch} (${cp})`);
    }

    // Medium weight must have strictly heavier SDF ink coverage on 'A' than Regular weight
    const regABitmap = reg0.glyphs.get(65)?.bitmap;
    const medABitmap = med0.glyphs.get(65)?.bitmap;
    assert.ok(regABitmap && medABitmap, "Expected glyph bitmaps for 'A' (codepoint 65)");
    const regInk = regABitmap.reduce((acc, v) => acc + (v >= 191 ? 1 : 0), 0);
    const medInk = medABitmap.reduce((acc, v) => acc + (v >= 191 ? 1 : 0), 0);
    assert.ok(medInk > regInk, `Expected Medium 'A' ink (${medInk}) > Regular 'A' ink (${regInk})`);

    // Verify 256-511 (Latin Extended-A) and 8192-8447 (General Punctuation: en-dash –)
    const regExt = decodeMapLibreGlyphPbf(await readFile(join(outDir, "Noto Sans Regular", "256-511.pbf")));
    const cpAmacron = "Ā".codePointAt(0);
    const cpZcaron = "ž".codePointAt(0);
    assert.ok(cpAmacron !== undefined && regExt.glyphs.has(cpAmacron), "Expected Ā in 256-511.pbf");
    assert.ok(cpZcaron !== undefined && regExt.glyphs.has(cpZcaron), "Expected ž in 256-511.pbf");

    const regPunct = decodeMapLibreGlyphPbf(await readFile(join(outDir, "Noto Sans Regular", "8192-8447.pbf")));
    const cpEnDash = "–".codePointAt(0);
    const cpApostrophe = "’".codePointAt(0);
    assert.ok(cpEnDash !== undefined && regPunct.glyphs.has(cpEnDash), "Expected en-dash – in 8192-8447.pbf");
    assert.ok(cpApostrophe !== undefined && regPunct.glyphs.has(cpApostrophe), "Expected apostrophe ’ in 8192-8447.pbf");

    // Verify empty fallback block (512-767.pbf) is valid minimal protobuf
    const emptyBlockStat = await stat(join(outDir, "Noto Sans Regular", "512-767.pbf"));
    assert.ok(emptyBlockStat.size > 10 && emptyBlockStat.size < 64);
    const emptyDecoded = decodeMapLibreGlyphPbf(await readFile(join(outDir, "Noto Sans Regular", "512-767.pbf")));
    assert.equal(emptyDecoded.glyphs.size, 0);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
