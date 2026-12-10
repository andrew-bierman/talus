import { ArrowLeft, Download, ExternalLink, FileText, QrCode, Radio } from "lucide-react";
import { documentURL, isAdvisoryExpired, type Advisory, type Capabilities, type Capability, type Discovery, type UserDocument } from "../lib/api";
import { formatBytes } from "../lib/geo";
import type { QRTarget } from "./QrModal";
import { Badge, CopyChip, cx, SectionHeader, StatusDot } from "./ui";

export const ENGINE_ROWS: { key: keyof Capabilities; label: string }[] = [
  { key: "basemap", label: "Basemap" },
  { key: "terrain", label: "Terrain" },
  { key: "imagery", label: "Imagery" },
  { key: "overlays", label: "Overlays" },
  { key: "search", label: "Place search" },
  { key: "routing", label: "Valhalla routing" },
  { key: "martin", label: "Martin tiles" },
  { key: "kiwix", label: "Kiwix references" },
  { key: "tripPack", label: "Trip pack" },
];

const dotState = (capability: Capability) =>
  capability.state === "ready" ? "ok" : capability.state === "unavailable" ? "error" : capability.state === "degraded" ? "warn" : "off";
const stateLabel = (capability: Capability) =>
  capability.state === "ready" ? "Ready" : capability.state === "unavailable" ? "Offline" : capability.state === "degraded" ? "Degraded" : "Not configured";

export function ReferenceView({ advisories, documents, discovery, capabilities, onShowQR, onClose }: {
  advisories: Advisory[] | null;
  documents: UserDocument[] | null;
  discovery: Discovery | null;
  capabilities: Capabilities | null;
  onShowQR(target: QRTarget): void;
  onClose(): void;
}) {
  const sorted = [...(advisories ?? [])].sort((a, b) => Number(isAdvisoryExpired(b)) - Number(isAdvisoryExpired(a)));
  const primaryURL = discovery?.manualConnection.primaryUrl || location.origin;
  const extraLanURLs = (discovery?.lanUrls ?? []).filter(url => url !== primaryURL);
  const qrUrls = [
    { label: discovery?.hostname || "Primary", url: primaryURL },
    ...extraLanURLs.map((url, idx) => ({ label: extraLanURLs.length === 1 ? "LAN IP" : `LAN ${idx + 1}`, url })),
  ];
  return (
    <section id="view-reference" aria-label="Field reference and rig" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1240px] flex-col gap-6 px-5 py-6 sm:px-8 sm:py-8">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow m-0">Field reference</p>
            <h1 className="m-0 mt-1 text-[22px] font-semibold tracking-tight">Advisories, manuals &amp; rig status</h1>
          </div>
          <button type="button" className="btn" onClick={onClose}><ArrowLeft size={14} /> Back to map</button>
        </header>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="flex flex-col gap-6">
            <div>
              <SectionHeader title="Field advisories" count={advisories?.length} />
              {advisories === null ? (
                <p className="m-0 text-[13px] text-fg-2">The advisory store is not enabled on this rig.</p>
              ) : sorted.length === 0 ? (
                <p className="m-0 text-[13px] text-fg-2">No advisories recorded on this rig.</p>
              ) : (
                <ul id="advisory-list" className="m-0 flex list-none flex-col gap-2 p-0">
                  {sorted.map(advisory => {
                    const expired = isAdvisoryExpired(advisory);
                    return (
                      <li key={advisory.id} data-expired={String(expired)} className={cx("advisory-item rounded-xl border bg-panel-solid p-3.5", expired ? "border-danger/50" : "border-line")}>
                        <div className="flex items-start justify-between gap-3">
                          <strong className={cx("text-[13.5px] font-semibold leading-tight", expired && "text-fg-2 line-through decoration-fg-3/60")}>{advisory.title}</strong>
                          <span
                            data-expired={String(expired)}
                            className={cx("advisory-badge shrink-0 rounded px-1.5 py-[2px] text-[10px] font-bold tracking-wider", expired ? "bg-danger text-white" : "bg-ok/15 text-ok")}
                          >
                            {expired ? "EXPIRED" : "ACTIVE"}
                          </span>
                        </div>
                        <p className="m-0 mt-1.5 text-[12.5px] leading-snug text-fg-2">{advisory.body}</p>
                        <p className="num m-0 mt-1.5 text-[11px] text-fg-3">
                          {advisory.source}{advisory.expiresAt ? ` · ${expired ? "expired" : "expires"} ${advisory.expiresAt.slice(0, 10)}` : ""}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div>
              <SectionHeader title="Offline manuals" count={documents?.length} />
              {documents === null ? (
                <p className="m-0 text-[13px] text-fg-2">The document library is not enabled on this rig.</p>
              ) : documents.length === 0 ? (
                <p className="m-0 text-[13px] text-fg-2">No manuals or PDFs uploaded yet.</p>
              ) : (
                <ul id="document-list" className="m-0 flex list-none flex-col rounded-xl border border-line bg-panel-solid p-0">
                  {documents.map(doc => (
                    <li key={doc.id} className="document-item flex items-center gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0">
                      <FileText size={16} className="shrink-0 text-fg-3" />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold">{doc.title || doc.filename}</span>
                        <span className="num block truncate text-[11px] text-fg-3">{doc.filename} · {formatBytes(doc.bytes)}</span>
                      </div>
                      <a className="manual-download btn btn-sm" href={documentURL(doc)}><Download size={12} /> Open</a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-6">
            <div>
              <SectionHeader title="Rig discovery" />
              <div id="discovery-card" className="flex flex-col gap-2.5 rounded-xl border border-line bg-panel-solid p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Radio size={15} className="text-fg-3" />
                    <strong id="discovery-hostname" className="text-[14px] font-semibold">{discovery?.hostname || "talus.local"}</strong>
                  </span>
                  <Badge tone={discovery?.mdnsStatus === "advertising" ? "ok" : discovery?.mdnsStatus === "degraded" ? "warn" : "neutral"}>
                    {discovery?.mdnsStatus === "advertising" ? "mDNS active" : discovery?.mdnsStatus === "degraded" ? "mDNS degraded" : discovery?.loopbackOnly ? "Loopback only" : "mDNS off"}
                  </Badge>
                </div>
                <CopyChip text={primaryURL} label="Copy rig URL" />
                <code id="discovery-primary-url" className="sr-only">{primaryURL}</code>
                {discovery?.lanUrls && discovery.lanUrls.filter(url => url !== primaryURL).length > 0 && (
                  <ul className="m-0 list-none p-0 text-[11.5px] text-fg-3">
                    {discovery.lanUrls.filter(url => url !== primaryURL).map(url => <li key={url} className="num">LAN · {url}</li>)}
                  </ul>
                )}
                {discovery?.manualConnection.hotspotFallbackHint && (
                  <p className="m-0 text-[11.5px] leading-snug text-fg-3">{discovery.manualConnection.hotspotFallbackHint}</p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  <button
                    id="discovery-qr-btn"
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onShowQR({
                      title: discovery?.hostname || "talus.local",
                      subtitle: "Rig LAN & cabin Wi-Fi address",
                      urls: qrUrls,
                    })}
                  >
                    <QrCode size={12} /> Show QR
                  </button>
                  {discovery?.manualConnection.packManifestUrl && (
                    <a id="pack-download-link" className="btn btn-sm" href={discovery.manualConnection.packManifestUrl}><Download size={12} /> Trip pack manifest</a>
                  )}
                  <a className="btn btn-sm btn-ghost" href="/docs"><ExternalLink size={12} /> API &amp; OpenAPI</a>
                </div>
              </div>
            </div>
            <div>
              <SectionHeader title="Engine health" />
              <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-xl border border-line bg-panel-solid text-[12.5px]">
                <tbody id="capability-matrix">
                  {capabilities ? ENGINE_ROWS.map(({ key, label }) => {
                    const capability = capabilities[key];
                    return (
                      <tr key={key} data-capability-cell={key} data-state={capability.state} className="[&:not(:last-child)>td]:border-b [&>td]:border-line">
                        <td className="w-40 px-3.5 py-2 font-medium">
                          <span className="flex items-center gap-2"><StatusDot state={dotState(capability)} />{label}</span>
                        </td>
                        <td className="w-28 px-2 py-2 text-fg-2">{stateLabel(capability)}</td>
                        <td className="px-3.5 py-2 text-[11.5px] text-fg-3">{capability.detail}</td>
                      </tr>
                    );
                  }) : (
                    <tr><td className="px-3.5 py-3 text-fg-3">Capability report unavailable.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
