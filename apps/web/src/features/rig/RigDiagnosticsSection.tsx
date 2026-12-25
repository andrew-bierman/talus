import { useAtom } from "jotai";
import { Archive, QrCode, Wifi } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { APIError, readOperatorToken, type Capabilities, type Capability, type Discovery, type RigBackupResult } from "@/lib/api";
import { operatorTokenAtom } from "@/lib/atoms";
import { formatBytes } from "@/lib/geo";
import { useBackupRigStateMutation } from "@/lib/queries";
import type { QRTarget } from "./QrModal";
import { Badge, CopyChip, Message, SectionHeader, StatusDot } from "@/components/ui/primitives";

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
  { key: "assistant", label: "Assistant" },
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

export function RigBackupSection() {
  const [operatorToken, setOperatorToken] = useAtom(operatorTokenAtom);
  const backupMutation = useBackupRigStateMutation();
  const [tokenPromptOpen, setTokenPromptOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState<string>(() => readOperatorToken() || operatorToken);
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [lastBackup, setLastBackup] = useState<RigBackupResult | null>(null);
  const backingUpRef = useRef(false);
  const busy = backupMutation.isPending;

  async function runBackup(authToken = readOperatorToken() || operatorToken) {
    if (busy || backingUpRef.current) return;
    const trimmed = authToken.trim();
    if (!trimmed) {
      setTokenPromptOpen(true);
      setStatus({ text: "Enter TALUS_OPERATOR_TOKEN to create a rig backup.", error: false });
      return;
    }
    backingUpRef.current = true;
    setStatus({ text: "Snapshotting user.sqlite and jobs.json…", error: false });
    try {
      const result = await backupMutation.mutateAsync(trimmed);
      setLastBackup(result);
      setTokenPromptOpen(false);
      setStatus({ text: `Saved ${result.path} (${formatBytes(result.sizeBytes)})`, error: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not back up rig state.";
      if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
        setTokenPromptOpen(true);
      }
      setStatus({ text: message, error: true });
    } finally {
      backingUpRef.current = false;
    }
  }

  function submitToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!trimmed) return;
    setOperatorToken(trimmed);
    void runBackup(trimmed);
  }

  return (
    <div>
      <SectionHeader title="Rig State Backup" />
      <div id="rig-backup-card" className="inset-group flex flex-col gap-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <p className="m-0 min-w-0 flex-1 text-[12.5px] leading-snug text-fg-2">
            Snapshot waypoints, tracks, advisories, and operator job history into a verified archive on rig storage.
          </p>
          <button
            id="rig-backup-btn"
            type="button"
            disabled={busy}
            onClick={() => void runBackup()}
            className="btn btn-sm shrink-0"
          >
            <Archive size={13.5} /> {busy ? "Backing up…" : "Backup Rig State"}
          </button>
        </div>

        {tokenPromptOpen && (
          <form id="rig-operator-token-form" onSubmit={submitToken} noValidate className="flex flex-wrap items-center gap-1.5 rounded-[10px] bg-panel-2 p-2.5">
            <input
              id="rig-operator-token-input"
              type="password"
              value={tokenDraft}
              onChange={event => setTokenDraft(event.currentTarget.value)}
              placeholder="TALUS_OPERATOR_TOKEN"
              autoComplete="off"
              aria-label="Operator bearer token for rig backup"
              className="field-input num min-w-[160px] flex-1"
            />
            <button id="rig-operator-token-submit" type="submit" disabled={busy} className="btn btn-sm btn-primary">
              Authorize
            </button>
            <button
              type="button"
              onClick={() => setTokenPromptOpen(false)}
              className="btn btn-sm btn-subtle"
            >
              Cancel
            </button>
          </form>
        )}

        <Message id="rig-backup-status" text={status.text} error={status.error} />

        {lastBackup && (
          <div id="rig-backup-result" className="flex flex-col gap-1.5 rounded-[10px] bg-panel-2 p-2.5 text-[11.5px]">
            <div className="num flex items-center justify-between gap-2 text-fg-2">
              <span className="truncate font-medium text-fg">{lastBackup.path}</span>
              <span className="shrink-0 text-fg-3">{formatBytes(lastBackup.sizeBytes)}</span>
            </div>
            <CopyChip text={lastBackup.sha256} label="Copy backup SHA-256" />
          </div>
        )}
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
              if (!capability) return null;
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
