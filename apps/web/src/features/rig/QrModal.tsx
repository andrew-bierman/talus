import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { encodeQR, qrSVGPath } from "@/lib/qr";
import { CopyChip, Segmented } from "@/components/ui/primitives";

export interface QRTarget {
  title: string;
  subtitle: string;
  urls: { label: string; url: string }[];
}

// Local Wi-Fi QR pairing modal powered by Radix Dialog.
export function QrModal({ target, onClose }: { target: QRTarget; onClose(): void }) {
  const targetKey = `${target.title}|${target.urls.map(item => item.url).join("|")}`;
  return <QrModalBody key={targetKey} target={target} onClose={onClose} />;
}

function QrModalBody({ target, onClose }: { target: QRTarget; onClose(): void }) {
  const [index, setIndex] = useState("0");

  const selected = target.urls[Number(index)] ?? target.urls[0];
  const urlOptions = useMemo(
    () => target.urls.map((item, idx) => ({ value: String(idx), label: item.label })),
    [target.urls],
  );
  const encoded = useMemo(() => {
    if (!selected) return null;
    try {
      const matrix = encodeQR(selected.url);
      return { matrix, svg: qrSVGPath(matrix, 3), error: "" };
    } catch (error) {
      return { matrix: null, svg: null, error: error instanceof Error ? error.message : "Could not generate QR code." };
    }
  }, [selected]);

  if (!selected) return null;

  const hasLanFallback = target.urls.length > 1;

  return (
    <Dialog
      open={true}
      onOpenChange={open => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        id="qr-modal"
        overlayId="qr-modal-backdrop"
        closeLabel="Close QR code"
        className="max-w-[364px]"
      >
        <DialogHeader className="pr-8">
          <DialogTitle id="qr-modal-title" className="truncate">{target.title}</DialogTitle>
          <DialogDescription>{target.subtitle}</DialogDescription>
        </DialogHeader>

        {hasLanFallback && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-fg-2">Network</span>
            <Segmented
              id="qr-url-select"
              label="Connection address"
              compact
              value={index}
              onChange={setIndex}
              options={urlOptions}
            />
          </div>
        )}

        <div className="flex items-center justify-center rounded-[16px] bg-white p-4 shadow-[0_0_0_0.5px_rgba(0,0,0,0.08)]">
          {encoded?.svg && encoded.matrix ? (
            <svg
              id="qr-svg"
              data-qr-value={selected.url}
              data-qr-version={String(encoded.matrix.version)}
              data-qr-size={String(encoded.matrix.size)}
              viewBox={encoded.svg.viewBox}
              shapeRendering="crispEdges"
              role="img"
              aria-label={`QR code for ${selected.url}`}
              className="block h-52 w-52"
            >
              <rect width="100%" height="100%" fill="#ffffff" />
              <path d={encoded.svg.path} fill="#1d1d1f" />
            </svg>
          ) : (
            <p className="m-0 py-12 text-center text-[12.5px] text-[#c41e14]">{encoded?.error || "QR unavailable"}</p>
          )}
        </div>

        <CopyChip text={selected.url} label={`Copy ${target.title} URL`} />

        <ol className="m-0 flex list-none flex-col gap-1.5 rounded-[12px] bg-panel-2 p-3 text-[11.5px] leading-snug text-fg-2">
          <li className="flex gap-2">
            <span className="num shrink-0 font-semibold text-accent">1.</span>
            <span>Join the same rig Wi-Fi or vehicle hotspot on your phone or tablet.</span>
          </li>
          <li className="flex gap-2">
            <span className="num shrink-0 font-semibold text-accent">2.</span>
            <span>
              Scan with your camera or the Talus iOS app. Traffic stays on local Wi-Fi.
              {hasLanFallback && " Switch to LAN IP above if your hotspot blocks .local mDNS."}
            </span>
          </li>
        </ol>
      </DialogContent>
    </Dialog>
  );
}
