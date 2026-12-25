import { spring } from "motion";
import { animate } from "motion/mini";
import { useEffect, useRef, useState } from "react";
import { cx } from "@/components/ui/primitives";
import { prefersReducedMotion } from "@/lib/a11y";

type DataAttributes = { [key: `data-${string}`]: string | undefined };

// Tactile iOS 26 Liquid Glass toggle switch (Apple Green #34C759 / #30D158)
// with stretchy specular liquid-droplet thumb physics powered by Motion springs.
export function LiquidSwitch({ checked, onChange, label, className, ...rest }: {
  checked: boolean;
  onChange(next: boolean): void;
  label: string;
  className?: string;
} & DataAttributes) {
  const thumbRef = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    const thumb = thumbRef.current;
    if (!thumb) return;
    const toX = checked ? 18 : 0;
    if (!mounted.current || prefersReducedMotion()) {
      mounted.current = true;
      thumb.style.transform = `translate3d(${toX}px, 0, 0) scaleX(1)`;
      return;
    }
    const fromX = checked ? 0 : 18;
    try {
      animate(
        thumb,
        {
          transform: [
            `translate3d(${fromX}px, 0, 0) scaleX(1)`,
            `translate3d(${(fromX + toX) / 2}px, 0, 0) scaleX(1.18)`,
            `translate3d(${toX}px, 0, 0) scaleX(1)`,
          ],
        },
        { type: spring, stiffness: 520, damping: 28 },
      );
    } catch {
      thumb.style.transform = `translate3d(${toX}px, 0, 0) scaleX(1)`;
    }
  }, [checked]);

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-liquid-switch="true"
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onClick={() => onChange(!checked)}
      className={cx(
        "liquid-switch relative inline-flex h-[25px] w-[44px] shrink-0 items-center rounded-full p-[2.5px] transition-colors duration-200 ease-out",
        checked ? "bg-ok shadow-[inset_0_1px_2px_rgba(0,0,0,0.14)]" : "bg-panel-3 shadow-[inset_0_1px_2px_rgba(0,0,0,0.1)]",
        className,
      )}
      {...rest}
    >
      <span
        ref={thumbRef}
        style={{ transform: `translate3d(${checked ? 18 : 0}px, 0, 0)` }}
        className={cx(
          "liquid-switch-thumb block h-[20px] rounded-full transition-[width] duration-150 ease-out",
          pressed ? "w-[23px]" : "w-[20px]",
        )}
      />
    </button>
  );
}
