import { useEffect, useMemo, useState } from "react";
import { encodeQR, qrSVGPath } from "../lib/qr";
import { CloseButton, CopyChip, Segmented } from "./ui";

export interface QRTarget {
  title: string;
  subtitle: string;
  urls: { label: string; url: string }[];
}

export function QrModal({ target, onClose }: { target: QRTarget; onClose(): void }) {
  const [index, setIndex] = useState("0");
  useEffect(() => {
    setIndex("0");
  }, [target]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const selected = target.urls[Number(index)] ?? target.urls[0];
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
    <div
      id="qr-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        id="qr-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        className="float-panel flex w-full max-w-[356px] flex-col gap-3 rounded-lg border border-line bg-panel-solid p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 id="qr-modal-title" className="m-0 truncate text-[15px] font-semibold tracking-[-0.01em] text-fg">{target.title}</h2>
            <p className="m-0 mt-0.5 text-[12px] text-fg-3">{target.subtitle}</p>
          </div>
          <CloseButton onClick={onClose} label="Close QR code" />
        </div>

        {hasLanFallback && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] text-fg-2">Address</span>
            <Segmented
              id="qr-url-select"
              label="Connection address"
              compact
              value={index}
              onChange={setIndex}
              options={target.urls.map((item, idx) => ({ value: String(idx), label: item.label }))}
            />
          </div>
        )}

        <div className="flex items-center justify-center rounded-lg border border-line bg-white p-3.5">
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
              <path d={encoded.svg.path} fill="#0f172a" />
            </svg>
          ) : (
            <p className="m-0 py-12 text-center text-[12px] text-danger">{encoded?.error || "QR unavailable"}</p>
          )}
        </div>

        <CopyChip text={selected.url} label={`Copy ${target.title} URL`} />

        <ol className="m-0 flex list-none flex-col gap-1 border-t border-line pt-2.5 pl-0 text-[11.5px] leading-snug text-fg-2">
          <li className="flex gap-2">
            <span className="num shrink-0 font-semibold text-fg-3">1.</span>
            <span>Connect your phone or tablet to the same rig Wi-Fi or vehicle hotspot.</span>
          </li>
          <li className="flex gap-2">
            <span className="num shrink-0 font-semibold text-fg-3">2.</span>
            <span>
              Scan with the camera or Talus mobile app — generated locally with zero network calls.
              {hasLanFallback && " Switch to LAN IP above if a phone hotspot blocks .local mDNS."}
            </span>
          </li>
        </ol>
      </div>
    </div>
  );
}
