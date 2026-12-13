import { forwardRef, useCallback, useRef, type HTMLAttributes, type PointerEvent } from "react";
import { cx } from "@/components/ui/primitives";

export type LiquidVariant = "panel" | "capsule" | "stack" | "solid";

export interface LiquidSurfaceProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "aside" | "nav" | "section";
  variant?: LiquidVariant;
  interactiveSheen?: boolean;
}

// iOS 26 Liquid Glass container with SVG edge refraction, dual-bevel 0.5px specular rim,
// and rAF-throttled pointer-reactive specular caustic sheen (--mx / --my).
export const LiquidSurface = forwardRef<HTMLElement, LiquidSurfaceProps>(function LiquidSurface(
  { as: Tag = "div", variant = "panel", interactiveSheen = true, className, onPointerMove, onPointerLeave, children, ...rest },
  externalRef,
) {
  const localRef = useRef<HTMLElement | null>(null);
  const frameRef = useRef(0);

  const setRefs = useCallback((node: HTMLElement | null) => {
    localRef.current = node;
    if (typeof externalRef === "function") externalRef(node);
    else if (externalRef) externalRef.current = node;
  }, [externalRef]);

  const handlePointerMove = useCallback((event: PointerEvent<HTMLElement>) => {
    onPointerMove?.(event);
    if (!interactiveSheen || variant === "solid") return;
    const el = localRef.current;
    if (!el || frameRef.current) return;
    const { clientX, clientY } = event;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const xPct = Math.round(((clientX - rect.left) / rect.width) * 100);
      const yPct = Math.round(((clientY - rect.top) / rect.height) * 100);
      el.style.setProperty("--mx", `${xPct}%`);
      el.style.setProperty("--my", `${yPct}%`);
    });
  }, [interactiveSheen, variant, onPointerMove]);

  const handlePointerLeave = useCallback((event: PointerEvent<HTMLElement>) => {
    onPointerLeave?.(event);
    const el = localRef.current;
    if (!el || !interactiveSheen) return;
    el.style.removeProperty("--mx");
    el.style.removeProperty("--my");
  }, [interactiveSheen, onPointerLeave]);

  const variantClass =
    variant === "capsule"
      ? "glass-capsule liquid-surface"
      : variant === "stack"
        ? "glass-stack liquid-surface"
        : variant === "solid"
          ? "liquid-solid-capsule"
          : "float-panel liquid-surface";

  return (
    <Tag
      ref={setRefs as never}
      data-liquid-variant={variant}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cx(variantClass, className)}
      {...rest}
    >
      {children}
    </Tag>
  );
});
