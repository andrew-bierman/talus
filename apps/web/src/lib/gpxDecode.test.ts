import { describe, expect, test } from "bun:test";
import { decodeGPX } from "./gpx";

describe("decodeGPX", () => {
  const gpx = (encoding: string) => `<?xml version="1.0" encoding="${encoding}"?><gpx><wpt lat="46" lon="7"><name>Zinalé</name></wpt></gpx>`;
  const latin1 = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0));

  test("honours the declared encoding and byte order marks", () => {
    expect(decodeGPX(latin1(gpx("ISO-8859-1")))).toContain("Zinalé");
    expect(decodeGPX(latin1(gpx("windows-1252")))).toContain("Zinalé");
    expect(decodeGPX(new TextEncoder().encode(`\ufeff${gpx("UTF-8")}`))).toBe(gpx("UTF-8"));
    const utf16 = new Uint8Array(Buffer.from(`\ufeff${gpx("UTF-16")}`, "utf16le"));
    expect(decodeGPX(utf16)).toBe(gpx("UTF-16"));
    expect(decodeGPX(utf16.slice().map((_, i, all) => all[i ^ 1]!))).toBe(gpx("UTF-16"));
  });

  test("falls back to UTF-8 for a missing, unknown or impossible declaration", () => {
    const utf8 = (text: string) => decodeGPX(new TextEncoder().encode(text));
    expect(utf8("<gpx><name>Zinalé</name></gpx>")).toContain("Zinalé");
    expect(utf8(gpx("no-such-encoding"))).toContain("Zinalé");
    expect(utf8(gpx("UTF-16"))).toContain("Zinalé");
  });
});
