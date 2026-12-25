import { useLayoutEffect, type KeyboardEvent, type RefObject } from "react";

// Index a radio group moves to for a key, or null when the key is not its own.
export function nextRadioIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (current + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

// Arrow-key selection for role="radiogroup" containers whose radios are buttons.
export function handleRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
  const current = radios.findIndex(radio => radio === event.target);
  if (current < 0) return;
  const next = nextRadioIndex(event.key, current, radios.length);
  if (next === null) return;
  event.preventDefault();
  radios[next]?.focus();
  radios[next]?.click();
}

interface FocusRoot {
  readonly activeElement: Element | null;
}

// Remembers what had focus when a panel opened. The returned function gives it
// back, but only if focus is still inside the panel that is going away.
export function captureFocusReturn(panel: Pick<Node, "contains">, root: FocusRoot): () => void {
  const opener = root.activeElement as HTMLElement | null;
  return () => {
    if (panel.contains(root.activeElement) && opener?.isConnected) opener.focus({ preventScroll: true });
  };
}

// Without this, closing a panel from inside drops keyboard focus to <body>.
export function useReturnFocus(panelRef: RefObject<HTMLElement | null>, open = true) {
  useLayoutEffect(() => {
    if (!open || !panelRef.current) return;
    return captureFocusReturn(panelRef.current, document);
  }, [open, panelRef]);
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
