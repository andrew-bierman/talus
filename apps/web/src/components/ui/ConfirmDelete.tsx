import { Trash } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createSingleFlight } from "@/lib/singleFlight";
import { cx } from "./primitives";

export type DeleteKind = "archive" | "pack" | "waypoint" | "track" | "advisory" | "document";

/** "authorize" means the caller now asks for the operator token, and moved focus there. */
export type DeleteOutcome = "deleted" | "failed" | "authorize";

/** Put this on whatever else a row offers, so that the question fits on a phone. */
export const HIDE_WHILE_CONFIRMING = "group-has-[[data-confirming]]/row:hidden";

// A row and a token form can both ask for the same delete. The second joins the request of the first.
const inFlight = createSingleFlight();

/**
 * Picks where focus goes once the row around `control` is deleted: the next row that can be deleted, else the
 * list heading. Call it before the delete, while the row still has neighbours.
 */
function prepareFocusAfterDelete(control: Element | null): () => void {
  const targets: HTMLElement[] = [];
  const row = control?.closest("li");
  for (let next = row?.nextElementSibling; next; next = next.nextElementSibling) {
    const button = next.querySelector<HTMLElement>("[data-delete-control]");
    if (button) targets.push(button);
  }
  for (let parent = row?.parentElement; parent; parent = parent.parentElement) {
    const heading = parent.querySelector<HTMLElement>("[data-section-heading]");
    if (heading) {
      targets.push(heading);
      break;
    }
  }
  return () => targets.find(target => target.isConnected)?.focus();
}

export const deleteButtonOf = (kind: DeleteKind, id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-delete-${kind}="${CSS.escape(id)}"]`);

/**
 * Whether focus is still where a delete started from, inside one of `places`, or the person has moved on meanwhile.
 * When a place goes away with the focus in it, focus falls back to the page or to the sheet around it. Call it
 * before the delete.
 */
function watchFocus(places: (Element | null | undefined)[]): () => boolean {
  const around: Element[] = [];
  for (const place of places) {
    for (let parent = place?.parentElement; parent; parent = parent.parentElement) around.push(parent);
  }
  return () => {
    const focused = document.activeElement;
    return !focused || places.some(place => place?.contains(focused)) || around.includes(focused);
  };
}

/**
 * Runs a delete that a token form authorized, then moves focus on as the row's own control would. `places` are the
 * form and whatever takes the focus when it closes.
 */
export async function deleteFromForm(
  places: (Element | null)[],
  kind: DeleteKind,
  id: string,
  onDelete: () => Promise<DeleteOutcome>,
): Promise<void> {
  const focusStayed = watchFocus(places);
  const focusNext = prepareFocusAfterDelete(deleteButtonOf(kind, id));
  const outcome = await inFlight(`${kind}:${id}`, onDelete);
  if (outcome === "authorize" || !focusStayed()) return;
  if (outcome === "deleted") focusNext();
  else deleteButtonOf(kind, id)?.focus();
}

/** The trash button of a list row. It asks once, in place, before `onDelete` runs. */
export function ConfirmDelete({ kind, id, name, onDelete, className }: {
  kind: DeleteKind;
  id: string;
  name: string;
  onDelete(): Promise<DeleteOutcome>;
  className?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusControl = () => rootRef.current?.querySelector<HTMLElement>("[data-delete-control]")?.focus();

  function show(next: boolean) {
    flushSync(() => setConfirming(next));
    focusControl();
  }

  async function confirm() {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    const focusStayed = watchFocus([rootRef.current?.closest("li")]);
    const focusNext = prepareFocusAfterDelete(rootRef.current);
    const outcome = await inFlight(`${kind}:${id}`, onDelete);
    deletingRef.current = false;
    const ours = focusStayed();
    flushSync(() => {
      setDeleting(false);
      setConfirming(false);
    });
    if (!ours || outcome === "authorize") return;
    if (outcome === "deleted") focusNext();
    else focusControl();
  }

  // Runs ahead of the sheet and the workspace, which would close the panel around the list.
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || !rootRef.current?.contains(event.target as Node)) return;
    event.preventDefault();
    if (!deletingRef.current) show(false);
  });
  useEffect(() => {
    if (!confirming) return;
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [confirming]);

  if (!confirming) {
    return (
      <div key="offer" ref={rootRef} className="flex shrink-0">
        <button
          type="button"
          data-delete-control=""
          {...{ [`data-delete-${kind}`]: id }}
          aria-label={`Delete ${name}`}
          title={`Delete ${name}`}
          onClick={() => show(true)}
          className={cx("btn btn-sm btn-subtle btn-icon text-fg-3 hover:text-danger-fg", className)}
        >
          <Trash size={13} />
        </button>
      </div>
    );
  }
  return (
    <div
      key="ask"
      ref={rootRef}
      role="group"
      aria-label={`Delete ${name}?`}
      data-confirming=""
      className="flex shrink-0 items-center gap-1"
    >
      {/* These stay focusable while deleting: a disabled button would drop the keyboard focus. */}
      <button
        type="button"
        {...{ [`data-confirm-delete-${kind}`]: id }}
        aria-disabled={deleting}
        onClick={() => void confirm()}
        className="btn btn-sm bg-danger-badge px-2.5 text-[11.5px] font-semibold text-white hover:brightness-105"
      >
        {deleting ? "Deleting…" : "Delete"}
      </button>
      <button
        type="button"
        data-delete-control=""
        aria-disabled={deleting}
        onClick={() => {
          if (!deletingRef.current) show(false);
        }}
        className="btn btn-sm btn-subtle px-2 text-[11.5px]"
      >
        Cancel
      </button>
    </div>
  );
}
