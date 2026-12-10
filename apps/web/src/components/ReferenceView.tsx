import { FileText, FileUp, QrCode, Trash, Wifi } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, documentURL, isAdvisoryExpired, type Advisory, type Capabilities, type Capability, type Discovery, type UserDocument } from "../lib/api";
import { formatBytes } from "../lib/geo";
import type { QRTarget } from "./QrModal";
import { Badge, CopyChip, cx, Message, SectionHeader, StatusDot } from "./ui";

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

const dotState = (capability: Capability) =>
  capability.state === "ready" ? "ok" : capability.state === "unavailable" ? "error" : capability.state === "degraded" ? "warn" : "off";
const stateLabel = (capability: Capability) =>
  capability.state === "ready" ? "Ready" : capability.state === "unavailable" ? "Offline" : capability.state === "degraded" ? "Degraded" : "Not configured";

function defaultExpiryDate(daysAhead = 14): string {
  const date = new Date(Date.now() + daysAhead * 86_400_000);
  return date.toISOString().slice(0, 10);
}

async function readProblemDetail(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string; title?: string };
    return body.detail || body.title || fallback;
  } catch {
    return fallback;
  }
}

// macOS System Settings / iPadOS 18 Inset Grouped Field & Rig workspace.
export function ReferenceView({ advisories, documents, discovery, capabilities, onShowQR, onClose }: {
  advisories: Advisory[] | null;
  documents: UserDocument[] | null;
  discovery: Discovery | null;
  capabilities: Capabilities | null;
  onShowQR(target: QRTarget): void;
  onClose(): void;
}) {
  const [localAdvisories, setLocalAdvisories] = useState<Advisory[] | null>(advisories);
  const [localDocuments, setLocalDocuments] = useState<UserDocument[] | null>(documents);

  const [advisoryFormOpen, setAdvisoryFormOpen] = useState(false);
  const [advisoryBusy, setAdvisoryBusy] = useState(false);
  const [advisoryStatus, setAdvisoryStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });

  const [docFormOpen, setDocFormOpen] = useState(false);
  const [docBusy, setDocBusy] = useState(false);
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState("");
  const [docStatus, setDocStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const docFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLocalAdvisories(advisories);
  }, [advisories]);

  useEffect(() => {
    setLocalDocuments(documents);
  }, [documents]);

  async function handleCreateAdvisory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title") ?? "").trim();
    const source = String(data.get("source") ?? "").trim();
    const expiresDate = String(data.get("expiresAt") ?? "").trim();
    const body = String(data.get("body") ?? "").trim();

    if (!title || !source || !body || !expiresDate) {
      setAdvisoryStatus({ text: "Enter a title, source, expiration date, and field notes.", error: true });
      return;
    }

    const parsedDate = new Date(`${expiresDate}T23:59:59Z`);
    if (Number.isNaN(parsedDate.getTime())) {
      setAdvisoryStatus({ text: "Enter a valid expiration date.", error: true });
      return;
    }

    setAdvisoryBusy(true);
    setAdvisoryStatus({ text: "", error: false });
    try {
      const response = await fetch("/api/user/advisories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          source,
          body,
          expiresAt: parsedDate.toISOString(),
        }),
      });
      if (!response.ok) {
        throw new Error(await readProblemDetail(response, "Could not save field advisory."));
      }
      const created = (await response.json()) as Advisory;
      setLocalAdvisories(prev => [created, ...(prev ?? []).filter(item => item.id !== created.id)]);
      const refreshed = await api.advisories();
      if (refreshed?.advisories) setLocalAdvisories(refreshed.advisories);
      form.reset();
      setAdvisoryFormOpen(false);
      setAdvisoryStatus({ text: `Recorded “${created.title}”.`, error: false });
    } catch (error) {
      setAdvisoryStatus({ text: error instanceof Error ? error.message : "Could not save field advisory.", error: true });
    } finally {
      setAdvisoryBusy(false);
    }
  }

  async function handleDeleteAdvisory(advisory: Advisory) {
    try {
      const response = await fetch(`/api/user/advisories/${encodeURIComponent(advisory.id)}`, { method: "DELETE" });
      if (!response.ok) {
        throw new Error(await readProblemDetail(response, "Could not delete advisory."));
      }
      setLocalAdvisories(prev => (prev ? prev.filter(item => item.id !== advisory.id) : prev));
    } catch (error) {
      setAdvisoryStatus({ text: error instanceof Error ? error.message : "Could not delete advisory.", error: true });
    }
  }

  async function handleUploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!docFile) {
      setDocStatus({ text: "Choose a PDF, Markdown (.md), or plain-text (.txt) manual.", error: true });
      return;
    }

    setDocBusy(true);
    setDocStatus({ text: "", error: false });
    try {
      const formData = new FormData();
      formData.append("file", docFile);
      if (docTitle.trim()) formData.append("title", docTitle.trim());

      const response = await fetch("/api/user/documents", {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        throw new Error(await readProblemDetail(response, "Could not upload offline manual."));
      }
      const created = (await response.json()) as UserDocument;
      setLocalDocuments(prev => [created, ...(prev ?? []).filter(item => item.id !== created.id)]);
      const refreshed = await api.documents();
      if (refreshed?.documents) setLocalDocuments(refreshed.documents);
      setDocFile(null);
      setDocTitle("");
      if (docFileInputRef.current) docFileInputRef.current.value = "";
      setDocFormOpen(false);
      setDocStatus({ text: `Uploaded “${created.title || created.filename}”.`, error: false });
    } catch (error) {
      setDocStatus({ text: error instanceof Error ? error.message : "Could not upload offline manual.", error: true });
    } finally {
      setDocBusy(false);
    }
  }

  async function handleDeleteDocument(doc: UserDocument) {
    try {
      const response = await fetch(`/api/user/documents/${encodeURIComponent(doc.id)}`, { method: "DELETE" });
      if (!response.ok) {
        throw new Error(await readProblemDetail(response, "Could not delete manual."));
      }
      setLocalDocuments(prev => (prev ? prev.filter(item => item.id !== doc.id) : prev));
    } catch (error) {
      setDocStatus({ text: error instanceof Error ? error.message : "Could not delete manual.", error: true });
    }
  }

  const sorted = [...(localAdvisories ?? [])].sort((a, b) => Number(isAdvisoryExpired(b)) - Number(isAdvisoryExpired(a)));
  const primaryURL = discovery?.manualConnection.primaryUrl || location.origin;
  const extraLanURLs = (discovery?.lanUrls ?? []).filter(url => url !== primaryURL);
  const qrUrls = [
    { label: discovery?.hostname || "Primary", url: primaryURL },
    ...extraLanURLs.map((url, idx) => ({ label: extraLanURLs.length === 1 ? "LAN IP" : `LAN ${idx + 1}`, url })),
  ];

  return (
    <section id="view-reference" aria-label="Field reference and rig" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1040px] flex-col gap-7 px-5 pb-14 pt-[72px] sm:px-8 sm:pt-[76px]">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="display-title">Field &amp; Rig</h1>
            <p className="m-0 mt-1 text-[13.5px] text-fg-3">Cached advisories, offline manuals, local Wi-Fi pairing, and engine diagnostics.</p>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>Done</button>
        </header>

        <div className="grid gap-7 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="flex flex-col gap-7">
            {/* Field Advisories */}
            <div>
              <SectionHeader
                title="Field Advisories"
                count={localAdvisories?.length}
                action={localAdvisories !== null && (
                  <button
                    id="advisory-new-toggle"
                    type="button"
                    aria-expanded={advisoryFormOpen}
                    aria-controls="advisory-form"
                    onClick={() => {
                      setAdvisoryFormOpen(v => !v);
                      setAdvisoryStatus({ text: "", error: false });
                    }}
                    className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
                  >
                    {advisoryFormOpen ? "Cancel" : "+ New Advisory"}
                  </button>
                )}
              />

              {advisoryFormOpen && localAdvisories !== null && (
                <form
                  id="advisory-form"
                  onSubmit={handleCreateAdvisory}
                  noValidate
                  className="inset-group mb-3 flex flex-col gap-2.5 p-4"
                >
                  <input
                    id="advisory-title-input"
                    name="title"
                    className="field-input"
                    placeholder="Advisory title, e.g. Mosquito Pass snowdrift closure"
                    maxLength={200}
                    autoComplete="off"
                    aria-label="Advisory title"
                  />
                  <div className="grid gap-2 sm:grid-cols-[1fr_160px]">
                    <input
                      id="advisory-source-input"
                      name="source"
                      className="field-input"
                      placeholder="Source, e.g. USFS Leadville Ranger District"
                      maxLength={300}
                      autoComplete="off"
                      aria-label="Advisory source"
                    />
                    <input
                      id="advisory-expires-input"
                      name="expiresAt"
                      type="date"
                      defaultValue={defaultExpiryDate(14)}
                      className="field-input num"
                      aria-label="Advisory expiration date"
                    />
                  </div>
                  <textarea
                    id="advisory-body-input"
                    name="body"
                    rows={3}
                    maxLength={16000}
                    placeholder="Gate status, snowline elevation, washout coordinates, or seasonal MVUM dates…"
                    aria-label="Advisory details"
                    className="field-input min-h-[76px] resize-y py-2"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button type="button" className="btn btn-sm btn-subtle" onClick={() => setAdvisoryFormOpen(false)}>Cancel</button>
                    <button id="advisory-submit-btn" type="submit" disabled={advisoryBusy} className="btn btn-sm btn-primary">
                      {advisoryBusy ? "Saving…" : "Save Advisory"}
                    </button>
                  </div>
                </form>
              )}

              <Message id="advisory-form-status" text={advisoryStatus.text} error={advisoryStatus.error} className="mb-2 px-1" />

              {localAdvisories === null ? (
                <p className="m-0 px-1 text-[13.5px] text-fg-2">The advisory store is not enabled on this rig.</p>
              ) : sorted.length === 0 ? (
                <p className="m-0 px-1 text-[13.5px] text-fg-3">No advisories recorded on this rig.</p>
              ) : (
                <ul id="advisory-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                  {sorted.map(advisory => {
                    const expired = isAdvisoryExpired(advisory);
                    return (
                      <li
                        key={advisory.id}
                        data-expired={String(expired)}
                        className={cx("advisory-item px-4 py-3.5", expired && "bg-danger-soft/45")}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-2">
                            <StatusDot state={expired ? "error" : "ok"} />
                            <strong className={cx("truncate text-[14px] font-semibold leading-snug tracking-[-0.012em] text-fg", expired && "text-fg-2")}>
                              {advisory.title}
                            </strong>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              data-expired={String(expired)}
                              className={cx(
                                "advisory-badge shrink-0 rounded-full px-2 py-[2px] text-[10.5px] font-bold tracking-wide",
                                expired ? "bg-danger text-white" : "bg-ok/15 text-ok",
                              )}
                            >
                              {expired ? "EXPIRED" : "ACTIVE"}
                            </span>
                            <button
                              type="button"
                              aria-label={`Delete ${advisory.title}`}
                              onClick={() => void handleDeleteAdvisory(advisory)}
                              className="advisory-delete btn btn-sm btn-subtle btn-icon h-6 w-6 text-fg-3 hover:text-danger"
                            >
                              <Trash size={12.5} />
                            </button>
                          </div>
                        </div>
                        <p className="m-0 mt-1.5 pl-4 text-[13px] leading-snug text-fg-2">{advisory.body}</p>
                        <p className="num m-0 mt-1.5 pl-4 text-[11.5px] text-fg-3">
                          {advisory.source}
                          {advisory.expiresAt ? ` · ${expired ? "expired" : "expires"} ${advisory.expiresAt.slice(0, 10)}` : ""}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Offline Manuals */}
            <div>
              <SectionHeader
                title="Offline Manuals"
                count={localDocuments?.length}
                action={localDocuments !== null && (
                  <button
                    id="document-new-toggle"
                    type="button"
                    aria-expanded={docFormOpen}
                    aria-controls="document-upload-form"
                    onClick={() => {
                      setDocFormOpen(v => !v);
                      setDocStatus({ text: "", error: false });
                    }}
                    className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
                  >
                    {docFormOpen ? "Cancel" : "+ Upload Manual"}
                  </button>
                )}
              />

              {docFormOpen && localDocuments !== null && (
                <form
                  id="document-upload-form"
                  onSubmit={handleUploadDocument}
                  noValidate
                  className="inset-group mb-3 flex flex-col gap-2.5 p-4"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <label className="btn btn-sm cursor-pointer">
                      <FileUp size={13.5} /> Choose File
                      <input
                        id="document-file-input"
                        ref={docFileInputRef}
                        type="file"
                        accept=".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain"
                        className="sr-only"
                        onChange={event => {
                          const picked = event.currentTarget.files?.[0] ?? null;
                          setDocFile(picked);
                          if (picked && !docTitle.trim()) {
                            setDocTitle(picked.name.replace(/\.(pdf|md|markdown|txt)$/i, ""));
                          }
                        }}
                      />
                    </label>
                    <span className="num min-w-0 flex-1 truncate text-[12px] text-fg-3">
                      {docFile ? `${docFile.name} · ${formatBytes(docFile.size)}` : "PDF, Markdown, or plain text (up to 16 MB)"}
                    </span>
                  </div>
                  <input
                    id="document-title-input"
                    value={docTitle}
                    onChange={event => setDocTitle(event.currentTarget.value)}
                    className="field-input"
                    placeholder="Manual title, e.g. Winch recovery & tire repair field guide"
                    maxLength={200}
                    autoComplete="off"
                    aria-label="Manual title"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button type="button" className="btn btn-sm btn-subtle" onClick={() => setDocFormOpen(false)}>Cancel</button>
                    <button id="document-submit-btn" type="submit" disabled={docBusy} className="btn btn-sm btn-primary">
                      {docBusy ? "Uploading…" : "Upload Manual"}
                    </button>
                  </div>
                </form>
              )}

              <Message id="document-form-status" text={docStatus.text} error={docStatus.error} className="mb-2 px-1" />

              {localDocuments === null ? (
                <p className="m-0 px-1 text-[13.5px] text-fg-2">The document library is not enabled on this rig.</p>
              ) : localDocuments.length === 0 ? (
                <p className="m-0 px-1 text-[13.5px] text-fg-3">No manuals or PDFs uploaded yet.</p>
              ) : (
                <ul id="document-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
                  {localDocuments.map(doc => (
                    <li key={doc.id} className="document-item flex items-center gap-3 px-4 py-3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-accent-soft text-accent">
                        <FileText size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{doc.title || doc.filename}</span>
                        <span className="num block truncate text-[11.5px] text-fg-3">{doc.filename} · {formatBytes(doc.bytes)}</span>
                      </div>
                      <a className="manual-download btn btn-sm btn-ghost" href={documentURL(doc)}>Open</a>
                      <button
                        type="button"
                        aria-label={`Delete ${doc.title || doc.filename}`}
                        onClick={() => void handleDeleteDocument(doc)}
                        className="document-delete btn btn-sm btn-subtle btn-icon h-7 w-7 text-fg-3 hover:text-danger"
                      >
                        <Trash size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-7">
            {/* Rig Pairing & Local Wi-Fi */}
            <div>
              <SectionHeader title="Rig Wi-Fi & Pairing" />
              <div id="discovery-card" className="inset-group flex flex-col gap-3 p-4">
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-accent text-white">
                      <Wifi size={16} />
                    </span>
                    <strong id="discovery-hostname" className="text-[15px] font-semibold tracking-[-0.015em] text-fg">
                      {discovery?.hostname || "talus.local"}
                    </strong>
                  </div>
                  <Badge tone={discovery?.mdnsStatus === "advertising" ? "ok" : discovery?.mdnsStatus === "degraded" ? "warn" : "neutral"}>
                    {discovery?.mdnsStatus === "advertising" ? "mDNS Active" : discovery?.mdnsStatus === "degraded" ? "mDNS Degraded" : discovery?.loopbackOnly ? "Loopback Only" : "mDNS Off"}
                  </Badge>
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
                      title: discovery?.hostname || "talus.local",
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

            {/* Engine Health — Inset Grouped table */}
            <div>
              <SectionHeader title="Engine Diagnostics" />
              <div className="inset-group">
                <table className="w-full border-collapse text-[13px]">
                  <tbody id="capability-matrix" className="divide-y divide-line">
                    {capabilities ? ENGINE_ROWS.map(({ key, label }) => {
                      const capability = capabilities[key];
                      return (
                        <tr key={key} data-capability-cell={key} data-state={capability.state}>
                          <td className="w-40 py-2.5 pl-4 pr-2 font-medium text-fg">
                            <span className="flex items-center gap-2.5"><StatusDot state={dotState(capability)} />{label}</span>
                          </td>
                          <td className="w-28 px-2 py-2.5 text-[12.5px] text-fg-2">{stateLabel(capability)}</td>
                          <td className="py-2.5 pl-2 pr-4 text-[11.5px] text-fg-3">{capability.detail}</td>
                        </tr>
                      );
                    }) : (
                      <tr><td className="px-4 py-3 text-fg-3">Capability report unavailable.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
