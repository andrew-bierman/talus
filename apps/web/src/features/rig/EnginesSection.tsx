import { useAtom } from "jotai";
import { CheckCircle2, ChevronRight, HardDrive, RotateCcw, ShieldCheck } from "lucide-react";
import { useRef, useState, type FormEvent, type RefObject } from "react";
import {
  APIError,
  readOperatorToken,
  type EngineCapability,
  type EngineID,
  type EngineMode,
  type EngineStatus,
  type EngineVerifyResult,
} from "@/lib/api";
import { operatorTokenAtom } from "@/lib/atoms";
import { formatBytes } from "@/lib/geo";
import {
  useEnginesQuery,
  useRollbackEngineMutation,
  useUpdateEngineMutation,
  useVerifyEngineMutation,
} from "@/lib/queries";
import {
  Badge,
  cx,
  Message,
  SectionHeader,
  Segmented,
  StatusDot,
  type SegmentOption,
} from "@/components/ui/primitives";

const MODE_OPTIONS: SegmentOption<EngineMode>[] = [
  { value: "disabled", label: "Off" },
  { value: "managed", label: "Managed" },
  { value: "external", label: "External" },
];

const CAPABILITY_LABELS: Record<EngineCapability, string> = {
  tiles: "Tiles",
  reference: "Reference",
  routing: "Routing",
};

const MODE_LABELS: Record<EngineMode, string> = {
  disabled: "Off",
  managed: "Managed",
  external: "External",
};

export type EngineFeedback = { text: string; error: boolean };
type PendingAction = "verify" | "save" | "rollback";
type EngineDraft = { mode?: EngineMode; url?: string };

export function engineDotState(engine: Pick<EngineStatus, "mode" | "status">): "ok" | "error" | "off" {
  if (engine.mode === "disabled" || engine.status === "unconfigured") return "off";
  return engine.status === "healthy" ? "ok" : "error";
}

export function engineModeBadgeTone(engine: Pick<EngineStatus, "mode" | "status">): "neutral" | "ok" | "warn" | "accent" {
  if (engine.mode === "disabled") return "neutral";
  if (engine.status === "healthy") return "ok";
  if (engine.status === "unhealthy") return "warn";
  return "accent";
}

export function describeRollbackTarget(engine: Pick<EngineStatus, "previousMode" | "previousUrl">): string {
  if (!engine.previousMode || engine.previousMode === "disabled") return "Off";
  const modeLabel = MODE_LABELS[engine.previousMode];
  return engine.previousUrl ? `${modeLabel} (${engine.previousUrl})` : modeLabel;
}

export function formatVerifyFeedback(result: EngineVerifyResult): EngineFeedback {
  if (result.reachable) {
    const latency = typeof result.latencyMs === "number" ? ` · ${result.latencyMs} ms` : "";
    const code = result.httpStatus ? `HTTP ${result.httpStatus}` : "OK";
    return { text: `Verified ${result.probeUrl || result.url} (${code}${latency}).`, error: false };
  }
  if (result.mode === "disabled") {
    return { text: "Engine is set to Off (no active endpoint).", error: false };
  }
  return {
    text: `Probe failed for ${result.probeUrl || result.url}: ${result.error || "endpoint unreachable"}.`,
    error: true,
  };
}

export function formatSaveFeedback(updated: EngineStatus): EngineFeedback {
  if (updated.mode === "disabled") {
    return {
      text: updated.canRollback ? `${updated.name} disabled. Rollback remains available.` : `${updated.name} disabled.`,
      error: false,
    };
  }
  const latency = typeof updated.latencyMs === "number" ? ` · ${updated.latencyMs} ms` : "";
  return {
    text: `Saved ${MODE_LABELS[updated.mode]} endpoint ${updated.url} (${updated.status}${latency}).`,
    error: false,
  };
}

export function formatRollbackFeedback(restored: EngineStatus): EngineFeedback {
  if (restored.mode === "disabled") {
    return { text: `Rolled back ${restored.name} to Off.`, error: false };
  }
  return {
    text: `Rolled back ${restored.name} to ${MODE_LABELS[restored.mode]} (${restored.url}).`,
    error: false,
  };
}

function defaultUrlForMode(engine: EngineStatus, mode: EngineMode): string {
  if (mode === "disabled") return "";
  if (mode === "managed") return engine.mode === "managed" ? engine.url || engine.managedDefaultUrl : engine.managedDefaultUrl;
  return engine.mode === "external" ? engine.url || "" : "";
}

function EngineTokenPrompt({
  engine,
  busy,
  initialToken,
  onAuthorize,
  onCancel,
}: {
  engine: EngineStatus;
  busy: boolean;
  initialToken: string;
  onAuthorize(token: string): void;
  onCancel(): void;
}) {
  const [tokenDraft, setTokenDraft] = useState<string>(initialToken);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!trimmed || busy) return;
    onAuthorize(trimmed);
  }

  return (
    <form
      id={`engine-token-form-${engine.id}`}
      onSubmit={handleSubmit}
      noValidate
      className="flex flex-wrap items-center gap-1.5 rounded-[10px] bg-panel-2 p-2.5"
    >
      <input
        id={`engine-token-input-${engine.id}`}
        type="password"
        disabled={busy}
        value={tokenDraft}
        onChange={event => setTokenDraft(event.currentTarget.value)}
        placeholder="TALUS_OPERATOR_TOKEN"
        autoComplete="off"
        aria-label={`Operator bearer token for ${engine.name}`}
        className="field-input num min-w-[160px] flex-1"
      />
      <button
        id={`engine-token-submit-${engine.id}`}
        type="submit"
        disabled={busy}
        className="btn btn-sm btn-primary"
      >
        Authorize
      </button>
      <button type="button" disabled={busy} onClick={onCancel} className="btn btn-sm btn-subtle">
        Cancel
      </button>
    </form>
  );
}

function EngineStorageBanner({ engine }: { engine: EngineStatus }) {
  return (
    <div className="flex items-start gap-2 rounded-[10px] bg-panel-2 px-3 py-2 text-[12px]">
      <HardDrive size={14} className="mt-0.5 shrink-0 text-fg-3" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-fg">Storage impact</span>
          <span data-engine-storage={engine.id} className="num font-semibold text-fg">
            {engine.storageBytes > 0 ? formatBytes(engine.storageBytes) : "0 B"}
          </span>
        </div>
        <p className="m-0 mt-0.5 text-[11.5px] leading-snug text-fg-3">{engine.storageNote}</p>
      </div>
    </div>
  );
}

function EngineEndpointField({
  engine,
  mode,
  urlValue,
  disabled,
  onChange,
}: {
  engine: EngineStatus;
  mode: EngineMode;
  urlValue: string;
  disabled: boolean;
  onChange(nextUrl: string): void;
}) {
  if (mode === "disabled") return null;
  const urlInputId = `engine-url-${engine.id}`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={urlInputId} className="text-[11.5px] font-medium text-fg-2">
        {mode === "managed" ? "Managed Compose endpoint" : "External HTTP(S) endpoint URL"}
      </label>
      <input
        id={urlInputId}
        type="url"
        disabled={disabled}
        value={urlValue}
        onChange={event => onChange(event.currentTarget.value)}
        placeholder={mode === "managed" ? engine.managedDefaultUrl : "http://192.168.4.2:3000"}
        autoComplete="off"
        spellCheck={false}
        className="field-input num w-full"
      />
      {mode === "managed" && (
        <p className="m-0 text-[11.5px] leading-snug text-fg-3">
          Independent deployment via <code className="num text-fg-2">{engine.composeProfile}</code>.
        </p>
      )}
    </div>
  );
}

function EngineActionBar({
  engine,
  mode,
  busy,
  verifying,
  saving,
  rollingBack,
  onAction,
}: {
  engine: EngineStatus;
  mode: EngineMode;
  busy: boolean;
  verifying: boolean;
  saving: boolean;
  rollingBack: boolean;
  onAction(action: PendingAction): void;
}) {
  const rollbackLabel = describeRollbackTarget(engine);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {mode !== "disabled" && (
          <button
            id={`engine-verify-${engine.id}`}
            type="button"
            disabled={busy}
            onClick={() => onAction("verify")}
            className="btn btn-sm"
          >
            <CheckCircle2 size={13.5} /> {verifying ? "Verifying…" : "Verify Setup"}
          </button>
        )}
        <button
          id={`engine-save-${engine.id}`}
          type="button"
          disabled={busy}
          onClick={() => onAction("save")}
          className="btn btn-sm btn-primary"
        >
          {saving ? "Saving…" : mode === "disabled" ? "Save Off" : "Save & Verify"}
        </button>
        {engine.canRollback && (
          <button
            id={`engine-rollback-${engine.id}`}
            type="button"
            disabled={busy}
            title={`Restore ${rollbackLabel}`}
            onClick={() => onAction("rollback")}
            className="btn btn-sm btn-subtle"
          >
            <RotateCcw size={13} /> {rollingBack ? "Restoring…" : "Rollback"}
          </button>
        )}
      </div>

      {engine.canRollback && (
        <p className="m-0 text-[11.5px] text-fg-3">
          Last verified target: <span className="num text-fg-2">{rollbackLabel}</span>
        </p>
      )}
    </>
  );
}

function useEngineActionController({
  engine,
  mode,
  urlValue,
  inFlightRef,
  requestGenRef,
  onClearMatchingDraft,
  onFeedback,
}: {
  engine: EngineStatus;
  mode: EngineMode;
  urlValue: string;
  inFlightRef: RefObject<Partial<Record<EngineID, boolean>>>;
  requestGenRef: RefObject<Partial<Record<EngineID, number>>>;
  onClearMatchingDraft(submittedMode: EngineMode, submittedUrl: string): void;
  onFeedback(next: EngineFeedback): void;
}) {
  const [operatorToken, setOperatorToken] = useAtom(operatorTokenAtom);
  const verifyMutation = useVerifyEngineMutation();
  const updateMutation = useUpdateEngineMutation();
  const rollbackMutation = useRollbackEngineMutation();

  const [tokenPromptOpen, setTokenPromptOpen] = useState(false);
  const pendingActionRef = useRef<PendingAction | null>(null);
  const busy = verifyMutation.isPending || updateMutation.isPending || rollbackMutation.isPending;

  async function dispatchAction(
    action: PendingAction,
    token: string,
    effectiveURL: string,
    gen: number,
  ) {
    const isLatest = () => requestGenRef.current[engine.id] === gen;
    if (action === "verify") {
      onFeedback({ text: `Probing ${engine.name}…`, error: false });
      const result = await verifyMutation.mutateAsync({ engine: engine.id, mode, url: effectiveURL, token });
      if (isLatest()) onFeedback(formatVerifyFeedback(result));
      return;
    }
    if (action === "save") {
      onFeedback({
        text: mode === "disabled" ? `Disabling ${engine.name}…` : `Verifying and saving ${engine.name}…`,
        error: false,
      });
      const updated = await updateMutation.mutateAsync({
        engine: engine.id,
        mode,
        url: effectiveURL,
        verifyFirst: mode !== "disabled",
        token,
      });
      if (isLatest()) {
        onClearMatchingDraft(mode, urlValue);
        onFeedback(formatSaveFeedback(updated));
      }
      return;
    }
    onFeedback({ text: `Restoring previous ${engine.name} configuration…`, error: false });
    const restored = await rollbackMutation.mutateAsync({ engine: engine.id, token });
    if (isLatest()) {
      onClearMatchingDraft(mode, urlValue);
      onFeedback(formatRollbackFeedback(restored));
    }
  }

  async function execute(action: PendingAction, authToken = readOperatorToken() || operatorToken) {
    if (busy || inFlightRef.current[engine.id]) return;
    const trimmedToken = authToken.trim();
    if (!trimmedToken) {
      pendingActionRef.current = action;
      setTokenPromptOpen(true);
      onFeedback({ text: "Enter TALUS_OPERATOR_TOKEN to verify or update optional engines.", error: false });
      return;
    }

    const effectiveURL = mode === "disabled" ? "" : urlValue.trim() || (mode === "managed" ? engine.managedDefaultUrl : "");
    if (action !== "rollback" && mode === "external" && !effectiveURL) {
      onFeedback({ text: "Enter an HTTP or HTTPS endpoint URL for external mode.", error: true });
      return;
    }

    inFlightRef.current[engine.id] = true;
    const gen = (requestGenRef.current[engine.id] ?? 0) + 1;
    requestGenRef.current[engine.id] = gen;

    try {
      await dispatchAction(action, trimmedToken, effectiveURL, gen);
      if (requestGenRef.current[engine.id] === gen) {
        setTokenPromptOpen(false);
        pendingActionRef.current = null;
      }
    } catch (error) {
      if (requestGenRef.current[engine.id] === gen) {
        const message = error instanceof Error ? error.message : `Could not ${action} ${engine.name}.`;
        if (error instanceof APIError && (error.status === 401 || error.status === 403)) {
          pendingActionRef.current = action;
          setTokenPromptOpen(true);
        }
        onFeedback({ text: message, error: true });
      }
    } finally {
      inFlightRef.current[engine.id] = false;
    }
  }

  function authorize(trimmed: string) {
    if (busy || inFlightRef.current[engine.id]) return;
    setOperatorToken(trimmed);
    void execute(pendingActionRef.current ?? "save", trimmed);
  }

  function cancelTokenPrompt() {
    setTokenPromptOpen(false);
    pendingActionRef.current = null;
  }

  return {
    busy,
    verifying: verifyMutation.isPending,
    saving: updateMutation.isPending,
    rollingBack: rollbackMutation.isPending,
    tokenPromptOpen,
    initialToken: readOperatorToken() || operatorToken,
    execute,
    authorize,
    cancelTokenPrompt,
  };
}

function EngineConfigEditor({
  engine,
  expanded,
  feedback,
  inFlightRef,
  requestGenRef,
  onFeedback,
}: {
  engine: EngineStatus;
  expanded: boolean;
  feedback: EngineFeedback;
  inFlightRef: RefObject<Partial<Record<EngineID, boolean>>>;
  requestGenRef: RefObject<Partial<Record<EngineID, number>>>;
  onFeedback(next: EngineFeedback): void;
}) {
  const [draft, setDraft] = useState<EngineDraft>({});
  const mode = draft.mode ?? engine.mode;
  const urlValue = draft.url ?? defaultUrlForMode(engine, mode);
  const actions = useEngineActionController({
    engine,
    mode,
    urlValue,
    inFlightRef,
    requestGenRef,
    onClearMatchingDraft: (submittedMode, submittedUrl) => {
      setDraft(current => {
        const currentMode = current.mode ?? engine.mode;
        const currentUrl = current.url ?? defaultUrlForMode(engine, currentMode);
        return currentMode === submittedMode && currentUrl === submittedUrl ? {} : current;
      });
    },
    onFeedback,
  });

  return (
    <div
      id={`engine-panel-${engine.id}`}
      hidden={!expanded}
      className={cx("flex-col gap-3 border-t border-line px-3.5 py-3.5 sm:px-4", expanded ? "flex" : "hidden")}
    >
      <p className="m-0 text-[12.5px] leading-snug text-fg-2">{engine.description}</p>
      <EngineStorageBanner engine={engine} />

      <div className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-fg-2">Connection mode</span>
        <Segmented
          id={`engine-mode-${engine.id}`}
          label={`${engine.name} connection mode`}
          value={mode}
          options={MODE_OPTIONS}
          disabled={actions.busy}
          onChange={next => setDraft({ mode: next, url: defaultUrlForMode(engine, next) })}
          compact
        />
      </div>

      <EngineEndpointField
        engine={engine}
        mode={mode}
        urlValue={urlValue}
        disabled={actions.busy}
        onChange={url => setDraft({ mode, url })}
      />

      {engine.mode !== "disabled" && engine.error && (
        <p className="m-0 text-[11.5px] leading-snug text-danger-fg">
          Current probe error: {engine.error}
        </p>
      )}

      <EngineActionBar
        engine={engine}
        mode={mode}
        busy={actions.busy}
        verifying={actions.verifying}
        saving={actions.saving}
        rollingBack={actions.rollingBack}
        onAction={action => void actions.execute(action)}
      />

      {actions.tokenPromptOpen && (
        <EngineTokenPrompt
          engine={engine}
          busy={actions.busy}
          initialToken={actions.initialToken}
          onAuthorize={actions.authorize}
          onCancel={actions.cancelTokenPrompt}
        />
      )}

      <Message id={`engine-status-${engine.id}`} text={feedback.text} error={feedback.error} />
    </div>
  );
}

export function EnginesSection() {
  const enginesQuery = useEnginesQuery();
  const [expandedId, setExpandedId] = useState<EngineID | null>("martin");
  const [feedbackByEngine, setFeedbackByEngine] = useState<Partial<Record<EngineID, EngineFeedback>>>({});
  const inFlightRef = useRef<Partial<Record<EngineID, boolean>>>({});
  const requestGenRef = useRef<Partial<Record<EngineID, number>>>({});

  const data = enginesQuery.data ?? null;
  const engines = data?.engines ?? [];
  const activeCount = engines.filter(engine => engine.mode !== "disabled").length;

  function setEngineFeedback(id: EngineID, next: EngineFeedback) {
    setFeedbackByEngine(prev => ({ ...prev, [id]: next }));
  }

  return (
    <div id="optional-engines-section">
      <SectionHeader title="Optional Engines" count={activeCount} showZeroCount />
      <div className="inset-group divide-y divide-line overflow-hidden">
        {engines.length > 0 ? (
          engines.map(engine => {
            const expanded = expandedId === engine.id;
            const feedback = feedbackByEngine[engine.id] ?? { text: "", error: false };
            return (
              <div
                key={engine.id}
                data-engine-card={engine.id}
                data-mode={engine.mode}
                data-status={engine.status}
              >
                <button
                  id={`engine-toggle-${engine.id}`}
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpandedId(current => (current === engine.id ? null : engine.id))}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left transition-colors hover:bg-panel-2/60 sm:px-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <StatusDot state={engineDotState(engine)} />
                      <strong className="truncate text-[13.5px] font-semibold text-fg">{engine.name}</strong>
                      <span className="text-[11.5px] text-fg-3">{CAPABILITY_LABELS[engine.capability]}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pl-4 text-[11.5px] text-fg-3">
                      <span className="num truncate">
                        {engine.mode === "disabled" ? "Not connected" : engine.url}
                      </span>
                      <span className="num shrink-0">
                        · {engine.storageBytes > 0 ? formatBytes(engine.storageBytes) : "0 B"} on disk
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge tone={engineModeBadgeTone(engine)}>{MODE_LABELS[engine.mode]}</Badge>
                    <ChevronRight
                      size={15}
                      className={cx("text-fg-3 transition-transform duration-150 ease-out", expanded && "rotate-90")}
                    />
                  </div>
                </button>

                <EngineConfigEditor
                  engine={engine}
                  expanded={expanded}
                  feedback={feedback}
                  inFlightRef={inFlightRef}
                  requestGenRef={requestGenRef}
                  onFeedback={next => setEngineFeedback(engine.id, next)}
                />
              </div>
            );
          })
        ) : (
          <div className="px-4 py-3 text-[13px] text-fg-3">
            {enginesQuery.isLoading ? "Checking optional engines…" : "Optional engine management unavailable."}
          </div>
        )}

        {data?.operatorBoundary && (
          <div className="flex items-start gap-2 bg-panel-2/50 px-3.5 py-2.5 text-[11.5px] leading-snug text-fg-3 sm:px-4">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-fg-2" aria-hidden="true" />
            <p className="m-0">{data.operatorBoundary.summary}</p>
          </div>
        )}
      </div>
    </div>
  );
}
