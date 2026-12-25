import { ChevronRight } from "lucide-react";
import { useRef } from "react";
import type { Advisory, Capabilities, Discovery, UserDocument } from "@/lib/api";
import { AssistantSection, availableAssistant } from "./AssistantSection";
import { EnginesSection } from "./EnginesSection";
import { FieldAdvisoriesSection } from "./FieldAdvisoriesSection";
import { OfflineManualsSection } from "./OfflineManualsSection";
import type { QRTarget } from "./QrModal";
import { ENGINE_ROWS, EngineDiagnosticsSection, RigBackupSection, RigPairingSection } from "./RigDiagnosticsSection";
import { Message } from "@/components/ui/primitives";
import { useReturnFocus } from "@/lib/a11y";

export { ENGINE_ROWS };

export function ReferenceView({ connectionError = "", advisories, documents, discovery, capabilities, onShowQR, onClose }: {
  connectionError?: string;
  advisories: Advisory[] | null;
  documents: UserDocument[] | null;
  discovery: Discovery | null;
  capabilities: Capabilities | null;
  onShowQR(target: QRTarget): void;
  onClose(): void;
}) {
  const viewRef = useRef<HTMLElement>(null);
  useReturnFocus(viewRef);
  const assistant = availableAssistant(capabilities);
  return (
    <section ref={viewRef} id="view-reference" aria-label="Field reference and rig" className="absolute inset-0 z-30 overflow-y-auto bg-bg">
      <div className="mx-auto flex max-w-[1080px] flex-col gap-6 px-4 pb-24 pt-6 sm:px-8 lg:gap-7 lg:pb-14 lg:pt-[76px]">
        <header className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="display-title">Field &amp; Rig</h1>
            <p className="m-0 mt-1 text-[13.5px] text-fg-3">Field advisories, manuals, cabin Wi-Fi pairing, state backups, and service health.</p>
          </div>
          <button type="button" className="btn btn-sm mt-0.5 shrink-0" onClick={onClose} aria-label="Back to Map">
            <ChevronRight size={14} className="rotate-180" />
            <span>Map</span>
          </button>
        </header>

        <Message id="reference-connection-status" text={connectionError} error />

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] lg:gap-7">
          <div className="flex min-w-0 flex-col gap-6 lg:gap-7">
            {assistant && <AssistantSection capability={assistant} />}
            <FieldAdvisoriesSection advisories={advisories} />
            <OfflineManualsSection documents={documents} />
          </div>

          <div className="flex min-w-0 flex-col gap-6 lg:gap-7">
            <RigPairingSection discovery={discovery} onShowQR={onShowQR} />
            <EnginesSection />
            <RigBackupSection />
            <EngineDiagnosticsSection capabilities={capabilities} />
          </div>
        </div>
      </div>
    </section>
  );
}
