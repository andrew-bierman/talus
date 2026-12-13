import { QrCode, Wifi } from "lucide-react";
import type { Capabilities, Capability, Discovery } from "@/lib/api";
import type { QRTarget } from "./QrModal";
import { Badge, CopyChip, SectionHeader, StatusDot } from "@/components/ui/primitives";

export const ENGINE_ROWS: { key: keyof Capabilities; label: string }[] = [
  { key: "basemap", label: "Basemap" },
  { key: "terrain", label: "Terrain" },
  { key: "imagery", label: "Imagery" },
  { key: "overlays", label: "Overlays" },
  { key: "search", label: "Place Search" },
  { key: "routing", label: "Valhalla Routing" },
  { key: "martin", label: "Martin Tiles" },
  { key: "kiwix", label: "Kiwix Reference" },
  { key: "tripPack", label: "Trip Pack" },
];

function dotState(capability: Capability): "ok" | "warn" | "error" | "off" {
  if (capability.state === "ready") return "ok";
  if (capability.state === "unavailable") return "error";
  if (capability.state === "degraded") return "warn";
  return "off";
}

function stateLabel(capability: Capability): string {
  if (capability.state === "ready") return "Ready";
  if (capability.state === "unavailable") return "Offline";
  if (capability.state === "degraded") return "Degraded";
  return "Not configured";
}

function mdnsStatusDisplay(discovery: Discovery | null): { tone: "ok" | "warn" | "neutral"; label: string } {
  if (discovery?.mdnsStatus === "advertising") return { tone: "ok", label: "mDNS Active" };
  if (discovery?.mdnsStatus === "degraded") return { tone: "warn", label: "mDNS Degraded" };
  if (discovery?.loopbackOnly) return { tone: "neutral", label: "Loopback Only" };
  return { tone: "neutral", label: "mDNS Off" };
}

export function RigPairingSection({ discovery, onShowQR }: {
  discovery: Discovery | null;
  onShowQR(target: QRTarget): void;
}) {
  const hostname = discovery?.hostname || "talus.local";
  const primaryURL = discovery?.manualConnection.primaryUrl || location.origin;
  const extraLanURLs = (discovery?.lanUrls ?? []).filter(url => url !== primaryURL);
  const qrUrls = [
    { label: discovery?.hostname || "Primary", url: primaryURL },
    ...extraLanURLs.map((url, idx) => ({ label: extraLanURLs.length === 1 ? "LAN IP" : `LAN ${idx + 1}`, url })),
  ];
  const mdns = mdnsStatusDisplay(discovery);

  return (
    <div>
      <SectionHeader title="Rig Wi-Fi & Pairing" />
      <div id="discovery-card" className="inset-group flex flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-accent text-white">
              <Wifi size={16} />
            </span>
            <strong id="discovery-hostname" className="text-[15px] font-semibold tracking-[-0.015em] text-fg">
              {hostname}
            </strong>
          </div>
          <Badge tone={mdns.tone}>{mdns.label}</Badge>
        </div>
        <CopyChip text={primaryURL} label="Copy rig URL" />
        <code id="discovery-primary-url" className="sr-only">{primaryURL}</code>
        {extraLanURLs.length > 0 && (
          <ul className="m-0 list-none p-0 text-[11.5px] text-fg-3">
            {extraLanURLs.map(url => <li key={url} className="num">LAN · {url}</li>)}
          </ul>
        )}
        {discovery?.manualConnection.hotspotFallbackHint && (
          <p className="m-0 text-[12px] leading-snug text-fg-3">{discovery.manualConnection.hotspotFallbackHint}</p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            id="discovery-qr-btn"
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => onShowQR({
              title: hostname,
              subtitle: "Rig LAN & cabin Wi-Fi address",
              urls: qrUrls,
            })}
          >
            <QrCode size={13.5} /> Pair via QR
          </button>
          {discovery?.manualConnection.packManifestUrl && (
            <a id="pack-download-link" className="btn btn-sm" href={discovery.manualConnection.packManifestUrl}>Pack Manifest</a>
          )}
          <a className="btn btn-sm btn-ghost" href="/docs">OpenAPI</a>
        </div>
      </div>
    </div>
  );
}

export function EngineDiagnosticsSection({ capabilities }: { capabilities: Capabilities | null }) {
  return (
    <div>
      <SectionHeader title="Engine Diagnostics" />
      <div className="inset-group">
        <table className="w-full table-fixed border-collapse text-[13px]">
          <tbody id="capability-matrix" className="divide-y divide-line">
            {capabilities ? ENGINE_ROWS.map(({ key, label }) => {
              const capability = capabilities[key];
              return (
                <tr key={key} data-capability-cell={key} data-state={capability.state}>
                  <td className="w-[128px] py-2.5 pl-3.5 pr-1.5 font-medium text-fg sm:w-36 sm:pl-4 sm:pr-2">
                    <span className="flex items-center gap-2"><StatusDot state={dotState(capability)} /><span className="truncate">{label}</span></span>
                  </td>
                  <td className="w-[86px] px-1.5 py-2.5 text-[12px] text-fg-2 sm:w-24 sm:px-2 sm:text-[12.5px]">{stateLabel(capability)}</td>
                  <td className="break-words py-2.5 pl-1.5 pr-3.5 text-[11.5px] leading-snug text-fg-3 sm:pl-2 sm:pr-4">{capability.detail}</td>
                </tr>
              );
            }) : (
              <tr><td className="px-4 py-3 text-fg-3">Capability report unavailable.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
