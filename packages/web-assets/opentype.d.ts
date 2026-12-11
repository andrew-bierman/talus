declare module "opentype.js" {
  export type PathCommand =
    | { type: "M"; x: number; y: number }
    | { type: "L"; x: number; y: number }
    | { type: "Q"; x1: number; y1: number; x: number; y: number }
    | { type: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
    | { type: "Z" };

  export interface BoundingBox {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    isEmpty(): boolean;
  }

  export interface GlyphPath {
    commands: PathCommand[];
  }

  export interface Glyph {
    advanceWidth?: number;
    path?: GlyphPath;
    getBoundingBox(): BoundingBox;
  }

  export interface GlyphSet {
    get(index: number): Glyph;
  }

  export interface Font {
    ascender: number;
    unitsPerEm: number;
    glyphs: GlyphSet;
    charToGlyphIndex(s: string): number;
  }

  export function parse(buffer: ArrayBuffer): Font;

  const opentype: {
    parse(buffer: ArrayBuffer): Font;
  };
  export default opentype;
}
