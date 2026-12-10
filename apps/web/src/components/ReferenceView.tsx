import { FileText, FileUp, Trash } from "lucide-react";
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
      <div className="mx-auto flex max-w-[1160px] flex-col gap-6 px-5 py-6 sm:px-8 sm:py-7">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
          <div>
            <h1 className="m-0 text-[20px] font-semibold tracking-[-0.015em] text-fg">Field reference &amp; rig status</h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-fg-3">Cached advisories, offline manuals, local Wi-Fi pairing, and engine diagnostics.</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>Back to map</button>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="flex flex-col gap-6">
            {/* Field Advisories */}
            <div>
              <SectionHeader
                title="Field advisories"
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
                    className="btn btn-sm btn-ghost px-2 text-[12px]"
                  >
                    {advisoryFormOpen ? "Cancel" : "+ New advisory"}
                  </button>
                )}
              />

              {advisoryFormOpen && localAdvisories !== null && (
                <form
                  id="advisory-form"
                  onSubmit={handleCreateAdvisory}
                  noValidate
                  className="mb-3 flex flex-col gap-2 rounded-lg border border-line bg-panel-solid p-3.5"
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
                    className="field-input min-h-[72px] resize-y py-1.5"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAdvisoryFormOpen(false)}>Cancel</button>
                    <button id="advisory-submit-btn" type="submit" disabled={advisoryBusy} className="btn btn-sm btn-primary">
                      {advisoryBusy ? "Saving…" : "Save advisory"}
                    </button>
                  </div>
                </form>
              )}

              <Message id="advisory-form-status" text={advisoryStatus.text} error={advisoryStatus.error} className="mb-2" />

              {localAdvisories === null ? (
                <p className="m-0 text-[13px] text-fg-2">The advisory store is not enabled on this rig.</p>
              ) : sorted.length === 0 ? (
                <p className="m-0 text-[13px] text-fg-3">No advisories recorded on this rig.</p>
              ) : (
                <ul id="advisory-list" className="m-0 flex list-none flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel-solid p-0">
                  {sorted.map(advisory => {
                    const expired = isAdvisoryExpired(advisory);
                    return (
                      <li
                        key={advisory.id}
                        data-expired={String(expired)}
                        className={cx("advisory-item px-4 py-3", expired && "border-l-2 border-l-danger")}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <strong className={cx("text-[13.5px] font-semibold leading-snug text-fg", expired && "text-fg-2 line-through decoration-fg-3/60")}>
                            {advisory.title}
                          </strong>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span
                              data-expired={String(expired)}
                              className={cx(
                                "advisory-badge shrink-0 rounded-[4px] px-1.5 py-[1px] text-[10px] font-semibold tracking-wide",
                                expired ? "bg-danger text-white" : "border border-ok/25 bg-ok/10 text-ok",
                              )}
                            >
                              {expired ? "EXPIRED" : "ACTIVE"}
                            </span>
                            <button
                              type="button"
                              aria-label={`Delete ${advisory.title}`}
                              onClick={() => void handleDeleteAdvisory(advisory)}
                              className="advisory-delete btn btn-sm btn-ghost btn-icon h-6 w-6 text-fg-3 hover:text-danger"
                            >
                              <Trash size={12.5} />
                            </button>
                          </div>
                        </div>
                        <p className="m-0 mt-1 text-[12.5px] leading-snug text-fg-2">{advisory.body}</p>
                        <p className="num m-0 mt-1.5 text-[11px] text-fg-3">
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
                title="Offline manuals"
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
                    className="btn btn-sm btn-ghost px-2 text-[12px]"
                  >
                    {docFormOpen ? "Cancel" : "+ Upload manual"}
                  </button>
                )}
              />

              {docFormOpen && localDocuments !== null && (
                <form
                  id="document-upload-form"
                  onSubmit={handleUploadDocument}
                  noValidate
                  className="mb-3 flex flex-col gap-2.5 rounded-lg border border-line bg-panel-solid p-3.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="btn btn-sm cursor-pointer">
                      <FileUp size={13} /> Choose file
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
                    <span className="num min-w-0 flex-1 truncate text-[11.5px] text-fg-3">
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
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDocFormOpen(false)}>Cancel</button>
                    <button id="document-submit-btn" type="submit" disabled={docBusy} className="btn btn-sm btn-primary">
                      {docBusy ? "Uploading…" : "Upload manual"}
                    </button>
                  </div>
                </form>
              )}

              <Message id="document-form-status" text={docStatus.text} error={docStatus.error} className="mb-2" />

              {localDocuments === null ? (
                <p className="m-0 text-[13px] text-fg-2">The document library is not enabled on this rig.</p>
              ) : localDocuments.length === 0 ? (
                <p className="m-0 text-[13px] text-fg-3">No manuals or PDFs uploaded yet.</p>
              ) : (
                <ul id="document-list" className="m-0 flex list-none flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel-solid p-0">
                  {localDocuments.map(doc => (
                    <li key={doc.id} className="document-item flex items-center gap-3 px-4 py-2.5">
                      <FileText size={15} className="shrink-0 text-fg-3" />
                      <div className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-fg">{doc.title || doc.filename}</span>
                        <span className="num block truncate text-[11px] text-fg-3">{doc.filename} · {formatBytes(doc.bytes)}</span>
                      </div>
                      <a className="manual-download btn btn-sm btn-ghost" href={documentURL(doc)}>Open</a>
                      <button
                        type="button"
                        aria-label={`Delete ${doc.title || doc.filename}`}
                        onClick={() => void handleDeleteDocument(doc)}
                        className="document-delete btn btn-sm btn-ghost btn-icon h-7 w-7 text-fg-3 hover:text-danger"
                      >
                        <Trash size={12.5} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-6">
            {/* Rig Discovery */}
            <div>
              <SectionHeader title="Rig discovery" />
              <div id="discovery-card" className="flex flex-col gap-2.5 rounded-lg border border-line bg-panel-solid p-4">
                <div className="flex items-center justify-between gap-2">
                  <strong id="discovery-hostname" className="text-[14px] font-semibold text-fg">{discovery?.hostname || "talus.local"}</strong>
                  <Badge tone={discovery?.mdnsStatus === "advertising" ? "ok" : discovery?.mdnsStatus === "degraded" ? "warn" : "neutral"}>
                    {discovery?.mdnsStatus === "advertising" ? "mDNS active" : discovery?.mdnsStatus === "degraded" ? "mDNS degraded" : discovery?.loopbackOnly ? "Loopback only" : "mDNS off"}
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
                  <p className="m-0 text-[11.5px] leading-snug text-fg-3">{discovery.manualConnection.hotspotFallbackHint}</p>
                )}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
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
                    Show QR
                  </button>
                  {discovery?.manualConnection.packManifestUrl && (
                    <a id="pack-download-link" className="btn btn-sm" href={discovery.manualConnection.packManifestUrl}>Trip pack manifest</a>
                  )}
                  <a className="btn btn-sm btn-ghost" href="/docs">API &amp; OpenAPI</a>
                </div>
              </div>
            </div>

            {/* Engine Health */}
            <div>
              <SectionHeader title="Engine health" />
              <table className="w-full border-separate border-spacing-0 overflow-hidden rounded-lg border border-line bg-panel-solid text-[12.5px]">
                <tbody id="capability-matrix">
                  {capabilities ? ENGINE_ROWS.map(({ key, label }) => {
                    const capability = capabilities[key];
                    return (
                      <tr key={key} data-capability-cell={key} data-state={capability.state} className="[&:not(:last-child)>td]:border-b [&>td]:border-line">
                        <td className="w-40 px-3.5 py-2 font-medium text-fg">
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
