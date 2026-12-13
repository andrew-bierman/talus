import { Trash } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { isAdvisoryExpired, type Advisory } from "@/lib/api";
import { useCreateAdvisoryMutation, useDeleteAdvisoryMutation } from "@/lib/queries";
import { cx, Message, SectionHeader, StatusDot } from "@/components/ui/primitives";

function defaultExpiryDate(daysAhead = 14): string {
  return new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
}

export function FieldAdvisoriesSection({ advisories }: { advisories: Advisory[] | null }) {
  const createAdvisoryMutation = useCreateAdvisoryMutation();
  const deleteAdvisoryMutation = useDeleteAdvisoryMutation();
  const [formOpen, setFormOpen] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const submittingRef = useRef(false);
  const busy = createAdvisoryMutation.isPending;

  async function handleCreateAdvisory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submittingRef.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title") ?? "").trim();
    const source = String(data.get("source") ?? "").trim();
    const expiresDate = String(data.get("expiresAt") ?? "").trim();
    const body = String(data.get("body") ?? "").trim();

    if (!title || !source || !body || !expiresDate) {
      setStatus({ text: "Enter a title, source, expiration date, and field notes.", error: true });
      return;
    }

    const parsedDate = new Date(`${expiresDate}T23:59:59Z`);
    if (Number.isNaN(parsedDate.getTime())) {
      setStatus({ text: "Enter a valid expiration date.", error: true });
      return;
    }

    submittingRef.current = true;
    setStatus({ text: "", error: false });
    try {
      const created = await createAdvisoryMutation.mutateAsync({
        title,
        source,
        body,
        expiresAt: parsedDate.toISOString(),
      });
      form.reset();
      setFormOpen(false);
      setStatus({ text: `Recorded “${created.title}”.`, error: false });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not save field advisory.", error: true });
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleDeleteAdvisory(advisory: Advisory) {
    try {
      await deleteAdvisoryMutation.mutateAsync(advisory.id);
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : "Could not delete advisory.", error: true });
    }
  }

  const sorted = [...(advisories ?? [])].sort((a, b) => Number(isAdvisoryExpired(b)) - Number(isAdvisoryExpired(a)));

  return (
    <div>
      <SectionHeader
        title="Field Advisories"
        count={advisories?.length}
        action={advisories !== null && (
          <button
            id="advisory-new-toggle"
            type="button"
            aria-expanded={formOpen}
            aria-controls="advisory-form"
            onClick={() => {
              setFormOpen(v => !v);
              setStatus({ text: "", error: false });
            }}
            className="btn btn-sm btn-ghost px-2.5 text-[12.5px]"
          >
            {formOpen ? "Cancel" : "+ New Advisory"}
          </button>
        )}
      />

      {formOpen && advisories !== null && (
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
            placeholder="Advisory title, e.g. High-pass snowdrift closure"
            maxLength={200}
            autoComplete="off"
            aria-label="Advisory title"
          />
          <div className="grid gap-2 sm:grid-cols-[1fr_160px]">
            <input
              id="advisory-source-input"
              name="source"
              className="field-input"
              placeholder="Source, e.g. Ranger district or avalanche center"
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
            <button type="button" className="btn btn-sm btn-subtle" onClick={() => setFormOpen(false)}>Cancel</button>
            <button id="advisory-submit-btn" type="submit" disabled={busy} className="btn btn-sm btn-primary">
              {busy ? "Saving…" : "Save Advisory"}
            </button>
          </div>
        </form>
      )}

      <Message id="advisory-form-status" text={status.text} error={status.error} className="mb-2 px-1" />

      {advisories === null ? (
        <p className="m-0 px-1 text-[13.5px] text-fg-2">The advisory store is not enabled on this rig.</p>
      ) : sorted.length === 0 ? (
        <p className="m-0 px-1 text-[13.5px] text-fg-3">No advisories recorded on this rig.</p>
      ) : (
        <ul id="advisory-list" className="inset-group m-0 flex list-none flex-col divide-y divide-line p-0">
          {sorted.map(advisory => (
            <AdvisoryRow key={advisory.id} advisory={advisory} onDelete={handleDeleteAdvisory} />
          ))}
        </ul>
      )}
    </div>
  );
}

function AdvisoryRow({ advisory, onDelete }: { advisory: Advisory; onDelete(advisory: Advisory): Promise<void> }) {
  const expired = isAdvisoryExpired(advisory);
  return (
    <li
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
              "advisory-badge shrink-0 rounded-full px-2 py-[2px] text-[11px] font-bold tracking-wide",
              expired ? "bg-danger-badge text-white" : "bg-ok/15 text-ok-fg",
            )}
          >
            {expired ? "EXPIRED" : "ACTIVE"}
          </span>
          <button
            type="button"
            aria-label={`Delete ${advisory.title}`}
            onClick={() => void onDelete(advisory)}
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
}
