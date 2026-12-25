import { useEffect, useRef, useState, type ReactNode } from "react";
import { Drawer } from "vaul";
import { cx } from "@/components/ui/primitives";
import { useReturnFocus } from "@/lib/a11y";

// Reactive viewport media query hook for switching floating desktop Liquid Glass sheets
// into Vaul iOS swipeable bottom sheets on mobile/tablet (< 768px).
export function useIsMobileSheet(maxWidthPx = 767): boolean {
  const [mobile, setMobile] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(`(max-width: ${maxWidthPx}px)`).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(`(max-width: ${maxWidthPx}px)`);
    const update = () => setMobile(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [maxWidthPx]);

  return mobile;
}

export interface LiquidSheetProps {
  id?: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  description?: string;
  snapPoints?: (number | string)[];
  defaultSnap?: number | string;
  desktopClassName?: string;
  mobileClassName?: string;
  keepMountedOnDesktop?: boolean;
  dataAttributes?: Record<string, string | undefined>;
  children: ReactNode;
}

// Hybrid Apple Liquid Glass Sheet:
// - Desktop (>= 768px): Floating refractive Liquid Glass panel positioned beside its trigger.
// - Mobile / Tablet (< 768px): Vaul iOS-physics draggable bottom sheet with snap detents,
//   rubber-band swipe-to-dismiss, Liquid Glass grabber pill, and non-blocking map canvas (modal=false).
export function LiquidSheet({
  id,
  open,
  onOpenChange,
  title,
  description,
  snapPoints,
  defaultSnap,
  desktopClassName,
  mobileClassName,
  keepMountedOnDesktop = false,
  dataAttributes,
  children,
}: LiquidSheetProps) {
  const isMobile = useIsMobileSheet();
  const desktopRef = useRef<HTMLDivElement>(null);
  useReturnFocus(desktopRef, open && !isMobile);

  if (!isMobile) {
    if (!open && !keepMountedOnDesktop) return null;
    return (
      <div
        ref={desktopRef}
        id={id}
        hidden={!open}
        role="region"
        aria-label={title}
        data-liquid-sheet="desktop"
        className={cx("float-panel liquid-surface", desktopClassName)}
        {...dataAttributes}
      >
        {children}
      </div>
    );
  }

  // When closed on mobile and keepMountedOnDesktop is set (e.g. #layers-panel so offline DOM queries
  // can still inspect #raster-list / #overlay-list counts), keep an inert hidden container mounted.
  if (!open) {
    if (!keepMountedOnDesktop) return null;
    return (
      <div id={id} hidden aria-label={title} {...dataAttributes}>
        {children}
      </div>
    );
  }

  return (
    <MobileVaulSheet
      id={id}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      snapPoints={snapPoints}
      defaultSnap={defaultSnap}
      mobileClassName={mobileClassName}
      dataAttributes={dataAttributes}
    >
      {children}
    </MobileVaulSheet>
  );
}

function MobileVaulSheet({
  id,
  onOpenChange,
  title,
  description,
  snapPoints,
  defaultSnap,
  mobileClassName,
  dataAttributes,
  children,
}: Omit<LiquidSheetProps, "open" | "desktopClassName" | "keepMountedOnDesktop">) {
  const [userSnap, setUserSnap] = useState<number | string | null>(null);
  const activeSnap = userSnap ?? defaultSnap ?? snapPoints?.[0] ?? null;

  const rootProps = snapPoints
    ? {
        open: true,
        onOpenChange,
        modal: false,
        noBodyStyles: true,
        repositionInputs: false,
        snapPoints,
        activeSnapPoint: activeSnap,
        setActiveSnapPoint: setUserSnap,
      }
    : {
        open: true,
        onOpenChange,
        modal: false,
        noBodyStyles: true,
        repositionInputs: false,
      };

  return (
    <Drawer.Root {...rootProps}>
      <Drawer.Portal>
        <Drawer.Content
          id={id}
          data-liquid-sheet="vaul"
          className={cx(
            "liquid-vaul-sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[86vh] flex-col overflow-hidden rounded-t-[26px] outline-none",
            mobileClassName,
          )}
          {...dataAttributes}
        >
          <Drawer.Title className="sr-only">{title}</Drawer.Title>
          <Drawer.Description className="sr-only">{description || title}</Drawer.Description>
          <div className="flex shrink-0 flex-col items-center pb-1 pt-2.5">
            <Drawer.Handle className="liquid-sheet-grabber" />
          </div>
          {children}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
