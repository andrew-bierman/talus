import { Download, FileText } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { documentURL, type UserDocument } from "@/lib/api";
import { formatBytes } from "@/lib/geo";
import { useDeleteDocumentMutation, useUploadDocumentMutation } from "@/lib/queries";
import { ConfirmDelete, HIDE_WHILE_CONFIRMING, type DeleteOutcome } from "@/components/ui/ConfirmDelete";
import { cx, Message, SectionHeader } from "@/components/ui/primitives";

export function OfflineManualsSection({ documents }: { documents: UserDocument[] | null }) {
  const uploadDocumentMutation = useUploadDocumentMutation();
  const deleteDocumentMutation = useDeleteDocumentMutation();
  const [formOpen, setFormOpen] = useState(false);
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docTitle, setDocTitle] = useState("");
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadingRef = useRef(false);
  const busy = uploadDocumentMutation.isPending;

  async function handleUploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || uploadingRef.current) return;
    if (!docFile) {
      setStatus({ text: "Choose a PDF, Markdown (.md), or plain-text (.txt) manual.", error: true });
      return;
    }

    uploadingRef.current = true;
    setStatus({ text: "", error: false });
    try {
      const formData = new FormData();
      formData.append("file", docFile);
      if (docTitle.trim()) formData.append("title", docTitle.trim());
      const created = await uploadDocumentMutation.mutateAsync(formData);
      setDocFile(null);
      setDocTitle("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setFormOpen(false);
      setStatus({ text: `Uploaded “${created.title || created.filename}”.`, error: false });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not upload offline manual.", error: true });
    } finally {
      uploadingRef.current = false;
    }
  }

  async function handleDeleteDocument(doc: UserDocument): Promise<DeleteOutcome> {
    setStatus({ text: "", error: false });
    try {
      await deleteDocumentMutation.mutateAsync(doc.id);
      return "deleted";
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not delete manual.", error: true });
      return "failed";
    }
  }

  return (
    <div>
      <SectionHeader
        title="Offline Manuals"
        count={documents?.length}
        action={documents !== null && (
          <button
            id="document-new-toggle"
            type="button"
            aria-expanded={formOpen}
            aria-controls="document-upload-form"
            onClick={() => {
              setFormOpen(v => !v);
              setStatus({ text: "", error: false });
            }}
            className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
          >
            {formOpen ? "Cancel" : "+ Upload Manual"}
          </button>
        )}
      />

      {formOpen && documents !== null && (
        <form
          id="document-upload-form"
          onSubmit={handleUploadDocument}
          noValidate
          className="inset-group mb-3 flex flex-col gap-2.5 p-4"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="btn btn-sm cursor-pointer">
              <Download size={13.5} className="rotate-180" /> Choose File
              <input
                id="document-file-input"
                ref={fileInputRef}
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
            placeholder="Manual title, e.g. Winch recovery & tire repair guide"
            maxLength={200}
            autoComplete="off"
            aria-label="Manual title"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button type="button" className="btn btn-sm btn-subtle" onClick={() => setFormOpen(false)}>Cancel</button>
            <button id="document-submit-btn" type="submit" disabled={busy} className="btn btn-sm btn-primary">
              {busy ? "Uploading…" : "Upload Manual"}
            </button>
          </div>
        </form>
      )}

      <Message id="document-form-status" text={status.text} error={status.error} className="mb-2 px-1" />

      {documents === null ? (
        <p className="m-0 px-1 text-[13.5px] text-fg-2">The document library is not enabled on this rig.</p>
      ) : documents.length === 0 ? (
        <p className="m-0 px-1 text-[13.5px] text-fg-3">No manuals or PDFs uploaded yet.</p>
      ) : (
        <ul id="document-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
          {documents.map(doc => (
            <li key={doc.id} className="document-item group/row flex items-center gap-3 px-4 py-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-accent-soft text-accent">
                <FileText size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium tracking-[-0.01em] text-fg">{doc.title || doc.filename}</span>
                <span className="num block truncate text-[11.5px] text-fg-3">{doc.filename} · {formatBytes(doc.bytes)}</span>
              </div>
              <a className={cx("manual-download btn btn-sm btn-ghost", HIDE_WHILE_CONFIRMING)} href={documentURL(doc)}>Open</a>
              <ConfirmDelete
                kind="document"
                id={doc.id}
                name={doc.title || doc.filename}
                onDelete={() => handleDeleteDocument(doc)}
                className="h-7 w-7"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
