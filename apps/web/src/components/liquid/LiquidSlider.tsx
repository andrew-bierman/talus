import { useState } from "react";
import { cx } from "@/components/ui/primitives";

type DataAttributes = { [key: `data-${string}`]: string | undefined };

// Tactile iOS 26 Liquid Glass continuous slider with specular droplet capsule thumb
// that swells into a translucent refractive lens while dragging.
export function LiquidSlider({ value, onChange, label, min = 0, max = 100, step = 5, suffix = "%", id, ...rest }: {
  value: number;
  onChange(next: number): void;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  id?: string;
} & DataAttributes) {
  const [dragging, setDragging] = useState(false);
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(1, max - min)) * 100));
  const fill = `${pct}%`;

  return (
    <div data-liquid-slider="true" data-dragging={String(dragging)} className="flex items-center gap-2.5">
      <div className="relative flex flex-1 items-center">
        <input
          id={id}
          type="range"
          className={cx("slider liquid-slider", dragging && "is-dragging")}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          style={{ ["--fill" as string]: fill }}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          onChange={event => onChange(Number(event.currentTarget.value))}
          {...rest}
        />
      </div>
      <span className="num w-10 shrink-0 text-right text-[11.5px] text-fg-3">{value}{suffix}</span>
    </div>
  );
}
