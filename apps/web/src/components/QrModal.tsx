import { QrCode } from "lucide-react";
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

  return (
    <div
      id="qr-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        id="qr-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        className="float-panel flex w-full max-w-[348px] flex-col gap-3 bg-panel-solid p-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="eyebrow flex items-center gap-1.5"><QrCode size={12} /> Offline QR</span>
            <h2 id="qr-modal-title" className="m-0 mt-0.5 truncate text-[15px] font-semibold text-fg">{target.title}</h2>
            <p className="m-0 mt-0.5 text-[12px] text-fg-3">{target.subtitle}</p>
          </div>
          <CloseButton onClick={onClose} label="Close QR code" />
        </div>

        {target.urls.length > 1 && (
          <Segmented
            id="qr-url-select"
            label="Connection address"
            value={index}
            onChange={setIndex}
            options={target.urls.map((item, idx) => ({ value: String(idx), label: item.label }))}
          />
        )}

        <div className="flex items-center justify-center rounded-xl border border-line bg-[#fbfaf5] p-3">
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
              <rect width="100%" height="100%" fill="#fbfaf5" />
              <path d={encoded.svg.path} fill="#111916" />
            </svg>
          ) : (
            <p className="m-0 py-12 text-center text-[12px] text-danger">{encoded?.error || "QR unavailable"}</p>
          )}
        </div>

        <CopyChip text={selected.url} label={`Copy ${target.title} URL`} />
        <p className="m-0 text-[11px] leading-snug text-fg-3">
          Scan with a phone or tablet on the same Wi-Fi or vehicle hotspot. Generated locally with zero network calls.
        </p>
      </div>
    </div>
  );
}
