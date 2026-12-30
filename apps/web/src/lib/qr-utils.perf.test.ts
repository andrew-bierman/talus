import { afterEach, describe, expect, test } from "bun:test";
import { api } from "./api";
import { encodeQR, qrSVGPath } from "./qr";
import { cn } from "./utils";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("cn class conflict resolver cache & fast paths", () => {
  test("resolves Tailwind utility conflicts, modifiers, arbitrary brackets, and caches hits", () => {
    expect(cn("")).toBe("");
    expect(cn("   ")).toBe("");
    expect(cn("flex")).toBe("flex");
    expect(cn("px-2 py-1", "p-4")).toBe("p-4");
    expect(cn("p-4", "px-2")).toBe("p-4 px-2");
    expect(cn("text-sm text-fg-2", "text-lg text-accent")).toBe("text-lg text-accent");
    expect(cn("hover:bg-panel hover:bg-accent bg-white")).toBe("hover:bg-accent bg-white");
    expect(cn("[&_svg]:w-4 [&_svg]:w-5 [&_svg]:h-4")).toBe("[&_svg]:w-5 [&_svg]:h-4");
    expect(cn("-mt-2", "mt-4")).toBe("mt-4");
    expect(cn("border border-2 border-solid border-dashed border-t-2 border-t-4")).toBe(
      "border-2 border-dashed border-t-4",
    );
    // Warm cache returns exact identical result.
    expect(cn("px-2 py-1", "p-4")).toBe("p-4");
  });
});

describe("flat Uint8Array QR encoder parity across versions", () => {
  test("encodes v1, v7 (version bits), v10 (two-group RS), v14 max payload, and UTF-8 deterministically", () => {
    const payloads = [
      "http://talus.local",
      "http://192.168.4.1:8090/trip-pack/manifest.json?region=leadville-co-2026&format=pmtiles&verify=sha256-abcdef0123456789",
      "Cañon Pass 🏔️ " + "a".repeat(200),
      "x".repeat(458),
    ];
    for (const payload of payloads) {
      const m1 = encodeQR(payload);
      const m2 = encodeQR(payload);
      expect(m1).toEqual(m2);
      expect(m1.size).toBe(17 + m1.version * 4);
      expect(m1.modules.length).toBe(m1.size);
      expect(m1.modules[0]!.length).toBe(m1.size);
      const svg = qrSVGPath(m1, 3);
      expect(svg.viewBox).toBe(`0 0 ${m1.size + 6} ${m1.size + 6}`);
      expect(svg.path.startsWith("M3,3")).toBe(true);
    }
    expect(encodeQR("x".repeat(458)).version).toBe(14);
    expect(() => encodeQR("x".repeat(459))).toThrow(/too long/);
  });
});

describe("api read endpoints forward AbortSignal", () => {
  test("aborts in-flight fetch immediately when caller signal aborts", async () => {
    let observedSignal: AbortSignal | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return new Response(JSON.stringify({ entries: [], unavailable: [], services: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const controller = new AbortController();
    await api.library(controller.signal);
    expect(observedSignal).toBeDefined();
    expect(observedSignal?.aborted).toBe(false);
    controller.abort();
    expect(observedSignal?.aborted).toBe(true);
  });
});
