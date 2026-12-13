import { spring } from "motion";
import { animate } from "motion/mini";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "@/components/ui/primitives";

export interface LiquidTabItem<T extends string> {
  value: T;
  label: string;
  ariaLabel?: string;
  title?: string;
  badge?: ReactNode;
  dataView?: string;
}

// Spring-morphing Liquid Glass capsule tab bar powered by Motion's WAAPI spring engine
// (stiffness: 420, damping: 32) with liquid horizontal droplet stretch on transition.
export function LiquidTabBar<T extends string>({
  items,
  value,
  onChange,
  layoutId = "liquid-tab-pill",
  ariaLabel,
  className,
}: {
  items: LiquidTabItem<T>[];
  value: T;
  onChange(next: T): void;
  layoutId?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const buttonRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const prevBox = useRef<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const pill = pillRef.current;
    const activeBtn = buttonRefs.current.get(value);
    if (!pill || !activeBtn) return;

    const syncPill = (animateSpring: boolean) => {
      const targetX = activeBtn.offsetLeft;
      const targetW = activeBtn.offsetWidth;
      if (targetW <= 0) return;

      const prev = prevBox.current;
      prevBox.current = { x: targetX, w: targetW };

      pill.style.width = `${targetW}px`;
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!animateSpring || prefersReducedMotion || !prev || (prev.x === targetX && prev.w === targetW)) {
        pill.style.transform = `translate3d(${targetX}px, 0, 0) scaleX(1)`;
        return;
      }

      const distance = Math.abs(targetX - prev.x);
      const stretch = Math.min(1.08, 1 + distance / 900);

      try {
        animate(
          pill,
          {
            transform: [
              `translate3d(${prev.x}px, 0, 0) scaleX(1)`,
              `translate3d(${(prev.x + targetX) / 2}px, 0, 0) scaleX(${stretch.toFixed(3)})`,
              `translate3d(${targetX}px, 0, 0) scaleX(1)`,
            ],
          },
          { type: spring, stiffness: 420, damping: 32 },
        );
      } catch {
        pill.style.transform = `translate3d(${targetX}px, 0, 0) scaleX(1)`;
      }
    };

    syncPill(true);

    if (typeof ResizeObserver === "undefined" || !trackRef.current) return;
    const ro = new ResizeObserver(() => syncPill(false));
    ro.observe(trackRef.current);
    return () => ro.disconnect();
  }, [value, items.length]);

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cx("liquid-tab-track relative flex items-center rounded-full bg-panel-2 p-[3px]", className)}
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        data-layout-id={layoutId}
        className="liquid-tab-pill pointer-events-none absolute bottom-[3px] left-0 top-[3px] rounded-full"
      />
      {items.map(item => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={node => {
              if (node) buttonRefs.current.set(item.value, node);
              else buttonRefs.current.delete(item.value);
            }}
            type="button"
            data-view={item.dataView}
            aria-pressed={active}
            aria-label={item.ariaLabel ?? item.label}
            title={item.title ?? item.label}
            onClick={() => onChange(item.value)}
            className={cx(
              "relative z-10 inline-flex h-[30px] items-center gap-1.5 rounded-full px-3.5 text-[12.5px] tracking-[-0.01em] transition-colors duration-150 ease-out max-sm:px-2.5 max-sm:text-[12px]",
              active ? "font-semibold text-fg" : "font-medium text-fg-2 hover:text-fg",
            )}
          >
            <span>{item.label}</span>
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
