import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Advisory, Capabilities, Discovery, UserDocument } from "@/lib/api";
import { createTalusQueryClient } from "@/lib/queries";
import { FieldAdvisoriesSection } from "./FieldAdvisoriesSection";
import { OfflineManualsSection } from "./OfflineManualsSection";
import { QrModal } from "./QrModal";
import {
  ENGINE_ROWS,
  EngineDiagnosticsSection,
  RigBackupSection,
  RigPairingSection,
} from "./RigDiagnosticsSection";

function renderWithProviders(node: ReactNode): string {
  const queryClient = createTalusQueryClient();
  const store = createStore();
  return renderToStaticMarkup(
    <JotaiProvider store={store}>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </JotaiProvider>,
  );
}

const SAMPLE_ADVISORIES: Advisory[] = [
  {
    id: "adv-active",
    title: "Mosquito Pass snowline",
    source: "Leadville Ranger District",
    body: "Drift blocking upper switchbacks above 12,400 ft.",
    issuedAt: "2026-06-01T00:00:00Z",
    expiresAt: "2099-07-01T23:59:59Z",
    expired: false,
  },
  {
    id: "adv-expired",
    title: "Spring mud gate closure",
    source: "BLM Royal Gorge",
    body: "Seasonal gate reopened after roadbed dried.",
    issuedAt: "2020-04-01T00:00:00Z",
    expiresAt: "2020-05-15T23:59:59Z",
    expired: true,
  },
];

const SAMPLE_DOCUMENTS: UserDocument[] = [
  {
    id: "doc-1",
    title: "Winch Recovery Field Guide",
    filename: "winch-recovery.pdf",
    contentType: "application/pdf",
    bytes: 2_097_152,
    createdAt: "2026-06-01T00:00:00Z",
  },
  {
    id: "doc-2",
    title: "",
    filename: "tire-plug-notes.md",
    contentType: "text/markdown",
    bytes: 4096,
    createdAt: "2026-06-02T00:00:00Z",
  },
];

const SAMPLE_DISCOVERY: Discovery = {
  hostname: "talus-rig.local",
  mdnsEnabled: true,
  mdnsStatus: "advertising",
  listenAddress: "0.0.0.0:8080",
  loopbackOnly: false,
  lanUrls: ["http://talus-rig.local:8080", "http://192.168.4.1:8080"],
  manualConnection: {
    primaryUrl: "http://talus-rig.local:8080",
    packManifestUrl: "http://talus-rig.local:8080/api/packs/latest/manifest",
    openApiUrl: "http://talus-rig.local:8080/docs",
    hotspotFallbackHint: "If your hotspot blocks .local names, use the LAN IP directly.",
  },
};

const SAMPLE_CAPABILITIES: Capabilities = {
  basemap: { state: "ready", configured: true, available: true, detail: "Colorado PMTiles loaded" },
  terrain: { state: "ready", configured: true, available: true, detail: "USGS 3DEP DEM ready" },
  imagery: { state: "degraded", configured: true, available: true, detail: "Partial NAIP coverage" },
  overlays: { state: "ready", configured: true, available: true, detail: "BLM + USFS MVUM" },
  search: { state: "ready", configured: true, available: true, detail: "FTS5 place index" },
  routing: { state: "unavailable", configured: true, available: false, detail: "Valhalla container offline" },
  martin: { state: "unconfigured", configured: false, available: false, detail: "Disabled in config" },
  kiwix: { state: "unconfigured", configured: false, available: false, detail: "No ZIM archives" },
  tripPack: { state: "ready", configured: true, available: true, detail: "Pack builder online" },
  assistant: { state: "degraded", configured: true, available: false, detail: "No local model loaded" },
};

describe("Rig feature sections: advisories, manuals, pairing, backup, and engine diagnostics", () => {
  test("renders FieldAdvisoriesSection across disabled, empty, and active/expired sorted states", () => {
    const disabledHtml = renderWithProviders(<FieldAdvisoriesSection advisories={null} />);
    expect(disabledHtml).toContain("The advisory store is not enabled on this rig.");
    expect(disabledHtml).not.toContain('id="advisory-new-toggle"');

    const emptyHtml = renderWithProviders(<FieldAdvisoriesSection advisories={[]} />);
    expect(emptyHtml).toContain("No advisories recorded on this rig.");
    expect(emptyHtml).toContain('id="advisory-new-toggle"');
    expect(emptyHtml).toContain('aria-expanded="false"');
    expect(emptyHtml).toContain('aria-controls="advisory-form"');

    const listHtml = renderWithProviders(<FieldAdvisoriesSection advisories={SAMPLE_ADVISORIES} />);
    expect(listHtml).toContain('id="advisory-list"');
    expect(listHtml).toContain("EXPIRED");
    expect(listHtml).toContain("ACTIVE");
    expect(listHtml).toContain('data-expired="true"');
    expect(listHtml).toContain('data-expired="false"');
    expect(listHtml).toContain("expired 2020-05-15");
    expect(listHtml).toContain("expires 2099-07-01");
    expect(listHtml).toContain('aria-label="Delete Mosquito Pass snowline"');
    // Expired advisories sort ahead of active ones so stale notices stand out for cleanup.
    expect(listHtml.indexOf("Spring mud gate closure")).toBeLessThan(listHtml.indexOf("Mosquito Pass snowline"));
  });

  test("renders OfflineManualsSection across disabled, empty, and populated document states", () => {
    const disabledHtml = renderWithProviders(<OfflineManualsSection documents={null} />);
    expect(disabledHtml).toContain("The document library is not enabled on this rig.");
    expect(disabledHtml).not.toContain('id="document-new-toggle"');

    const emptyHtml = renderWithProviders(<OfflineManualsSection documents={[]} />);
    expect(emptyHtml).toContain("No manuals or PDFs uploaded yet.");
    expect(emptyHtml).toContain('id="document-new-toggle"');
    expect(emptyHtml).toContain('aria-expanded="false"');
    expect(emptyHtml).toContain('aria-controls="document-upload-form"');

    const listHtml = renderWithProviders(<OfflineManualsSection documents={SAMPLE_DOCUMENTS} />);
    expect(listHtml).toContain('id="document-list"');
    expect(listHtml).toContain("Winch Recovery Field Guide");
    expect(listHtml).toContain("winch-recovery.pdf");
    expect(listHtml).toContain('href="/api/user/documents/doc-1/download"');
    expect(listHtml).toContain('href="/api/user/documents/doc-2/download"');
    // Blank title falls back to filename both in display and delete ARIA label.
    expect(listHtml).toContain("tire-plug-notes.md");
    expect(listHtml).toContain('aria-label="Delete tire-plug-notes.md"');
  });

  test("renders RigPairingSection mDNS states, deduplicated LAN URLs, and fallback links", () => {
    const activeHtml = renderWithProviders(<RigPairingSection discovery={SAMPLE_DISCOVERY} onShowQR={() => {}} />);
    expect(activeHtml).toContain('id="discovery-card"');
    expect(activeHtml).toContain("talus-rig.local");
    expect(activeHtml).toContain("mDNS Active");
    expect(activeHtml).toContain("LAN · http://192.168.4.1:8080");
    // Primary URL should not be repeated in the extra LAN list.
    expect(activeHtml).not.toContain("LAN · http://talus-rig.local:8080");
    expect(activeHtml).toContain("If your hotspot blocks .local names, use the LAN IP directly.");
    expect(activeHtml).toContain('id="pack-download-link"');
    expect(activeHtml).toContain('id="discovery-qr-btn"');
    expect(activeHtml).toContain('href="/docs"');

    const degradedHtml = renderWithProviders(
      <RigPairingSection
        discovery={{ ...SAMPLE_DISCOVERY, mdnsStatus: "degraded", lanUrls: [] }}
        onShowQR={() => {}}
      />,
    );
    expect(degradedHtml).toContain("mDNS Degraded");

    const loopbackHtml = renderWithProviders(
      <RigPairingSection
        discovery={{ ...SAMPLE_DISCOVERY, mdnsStatus: "disabled", loopbackOnly: true, lanUrls: [] }}
        onShowQR={() => {}}
      />,
    );
    expect(loopbackHtml).toContain("Loopback Only");

    const offHtml = renderWithProviders(
      <RigPairingSection
        discovery={{ ...SAMPLE_DISCOVERY, mdnsStatus: "disabled", loopbackOnly: false, lanUrls: [] }}
        onShowQR={() => {}}
      />,
    );
    expect(offHtml).toContain("mDNS Off");
  });

  test("renders RigBackupSection and EngineDiagnosticsSection capability matrix", () => {
    const backupHtml = renderWithProviders(<RigBackupSection />);
    expect(backupHtml).toContain('id="rig-backup-card"');
    expect(backupHtml).toContain('id="rig-backup-btn"');
    expect(backupHtml).toContain("Backup Rig State");
    expect(backupHtml).toContain('id="rig-backup-status"');

    const matrixHtml = renderWithProviders(<EngineDiagnosticsSection capabilities={SAMPLE_CAPABILITIES} />);
    expect(matrixHtml).toContain('id="capability-matrix"');
    for (const row of ENGINE_ROWS) {
      expect(matrixHtml).toContain(`data-capability-cell="${row.key}"`);
      expect(matrixHtml).toContain(row.label);
    }
    expect(matrixHtml).toContain(">Ready<");
    expect(matrixHtml).toContain(">Degraded<");
    expect(matrixHtml).toContain(">Offline<");
    expect(matrixHtml).toContain(">Not configured<");
    expect(matrixHtml).toContain("Valhalla container offline");

    const unavailableHtml = renderWithProviders(<EngineDiagnosticsSection capabilities={null} />);
    expect(unavailableHtml).toContain("Capability report unavailable.");
  });

  test("returns empty markup from QrModal when no URLs are provided", () => {
    const html = renderToStaticMarkup(
      <QrModal target={{ title: "Empty", subtitle: "None", urls: [] }} onClose={() => {}} />,
    );
    expect(html).toBe("");
  });
});
