import { useState, type FormEvent, type KeyboardEvent } from "react";
import {
  APIError,
  type AssistantAnswer,
  type AssistantAsk,
  type AssistantSource,
  type AssistantTopic,
  type Capabilities,
  type Capability,
} from "@/lib/api";
import { formatLngLat } from "@/lib/geo";
import { useAskAssistantMutation, usePacksQuery, useTracksQuery } from "@/lib/queries";
import { Badge, SectionHeader, Segmented, type SegmentOption } from "@/components/ui/primitives";

export const MAX_QUESTION_LENGTH = 1000;

const TOPICS: SegmentOption<AssistantTopic>[] = [
  { value: "places", label: "Places" },
  { value: "gpx", label: "GPX tracks" },
  { value: "notes", label: "Field notes" },
];

const PLACEHOLDERS: Record<AssistantTopic, string> = {
  places: "Which campgrounds are near Leadville?",
  gpx: "How long is this track, and how much does it climb?",
  notes: "Where did I mark water?",
};

const SOURCE_LABELS: Record<AssistantSource["kind"], string> = {
  place: "Place",
  track: "Track",
  waypoint: "Waypoint",
  advisory: "Advisory",
};

// The only gate for the assistant: null unless this rig reports it as available.
export function availableAssistant(capabilities: Capabilities | null | undefined): Capability | null {
  const assistant = capabilities?.assistant;
  return assistant?.available === true ? assistant : null;
}

// Sends only the scope that belongs to the chosen topic.
export function buildAssistantAsk(topic: AssistantTopic, question: string, packId: string, trackId: string): AssistantAsk {
  return {
    question: question.trim(),
    topic,
    ...(topic === "places" && packId ? { packId } : {}),
    ...(topic === "gpx" && trackId ? { trackId } : {}),
  };
}

function AssistantScopePicker({
  busy,
  onPackChange,
  onTrackChange,
  packId,
  packs,
  topic,
  trackId,
  tracks,
}: {
  busy: boolean;
  onPackChange: (value: string) => void;
  onTrackChange: (value: string) => void;
  packId: string;
  packs: Array<{ id: string; name: string }>;
  topic: AssistantTopic;
  trackId: string;
  tracks: Array<{ id: string; name: string }>;
}) {
  if (topic === "gpx") {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor="assistant-track" className="text-[12px] font-medium text-fg-2">Track</label>
        <select
          id="assistant-track"
          className="field-input"
          value={trackId}
          disabled={busy}
          onChange={event => onTrackChange(event.currentTarget.value)}
        >
          <option value="">All recent tracks</option>
          {tracks.map(track => <option key={track.id} value={track.id}>{track.name}</option>)}
        </select>
      </div>
    );
  }
  if (topic === "places" && packs.length > 0) {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor="assistant-pack" className="text-[12px] font-medium text-fg-2">Pack</label>
        <select
          id="assistant-pack"
          className="field-input"
          value={packId}
          disabled={busy}
          onChange={event => onPackChange(event.currentTarget.value)}
        >
          <option value="">Default trip pack</option>
          {packs.map(pack => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
        </select>
      </div>
    );
  }
  return null;
}

function AssistantResultRegion({
  answer,
  busy,
  error,
  fallbackDisclaimer,
  question,
}: {
  answer: AssistantAnswer | undefined;
  busy: boolean;
  error: string;
  fallbackDisclaimer?: string | undefined;
  question: string;
}) {
  return (
    <div id="assistant-result" aria-live="polite" className="empty:-mt-3">
      {busy && (
        <p id="assistant-pending" className="m-0 text-[12.5px] leading-snug text-fg-2">
          Working on it. A local model can take a minute or more on a small rig.
        </p>
      )}
      {error && (
        <p id="assistant-error" data-error="true" className="m-0 text-[12.5px] leading-snug text-danger-fg">{error}</p>
      )}
      {answer && (
        <AssistantAnswerCard
          question={question}
          result={answer}
          fallbackDisclaimer={fallbackDisclaimer}
        />
      )}
    </div>
  );
}

function formatAssistantError(missingQuestion: boolean, askError: unknown): string {
  if (missingQuestion) return "Enter a question.";
  if (!askError) return "";
  return askError instanceof APIError ? askError.message : "Could not reach the rig.";
}

function buildKeyedSources(sources: AssistantSource[]) {
  const seen = new Map<string, number>();
  return sources.map(source => {
    const base = `${source.kind}:${source.id ?? source.title}:${source.latitude ?? ""}:${source.longitude ?? ""}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${count}`, source };
  });
}

export function AssistantSection({ capability }: { capability: Capability }) {
  const ask = useAskAssistantMutation();
  const tracks = useTracksQuery().data ?? [];
  const packs = (usePacksQuery().data ?? []).filter(pack => pack.id !== "default");
  const [topic, setTopic] = useState<AssistantTopic>("places");
  const [question, setQuestion] = useState("");
  const [pickedTrack, setPickedTrack] = useState("");
  const [pickedPack, setPickedPack] = useState("");
  const [missingQuestion, setMissingQuestion] = useState(false);

  // A track or pack deleted since it was picked falls back to the default scope.
  const trackId = tracks.some(track => track.id === pickedTrack) ? pickedTrack : "";
  const packId = packs.some(pack => pack.id === pickedPack) ? pickedPack : "";
  const busy = ask.isPending;
  const model = capability.profiles?.[0];
  const error = formatAssistantError(missingQuestion, ask.error);

  // An answer belongs to the scope it was asked in, so changing scope clears it.
  function clearAnswer() {
    ask.reset();
    setMissingQuestion(false);
  }

  function handleAsk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const body = buildAssistantAsk(topic, question, packId, trackId);
    setMissingQuestion(!body.question);
    if (!body.question) {
      ask.reset();
      return;
    }
    ask.mutate(body);
  }

  function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  return (
    <div id="assistant-section">
      <SectionHeader title="Local Assistant" action={model && <Badge className="num">{model}</Badge>} />
      <div className="inset-group flex flex-col gap-3 p-4">
        <p className="m-0 text-[12.5px] leading-snug text-fg-2">
          Ask about places, tracks, and notes saved on this rig. The model runs here and works offline.
        </p>

        <form id="assistant-form" onSubmit={handleAsk} noValidate className="flex flex-col gap-3">
          <Segmented
            id="assistant-topic"
            label="Topic"
            value={topic}
            options={TOPICS}
            disabled={busy}
            onChange={next => {
              if (next === topic) return;
              setTopic(next);
              clearAnswer();
            }}
          />

          <AssistantScopePicker
            busy={busy}
            onPackChange={value => {
              setPickedPack(value);
              clearAnswer();
            }}
            onTrackChange={value => {
              setPickedTrack(value);
              clearAnswer();
            }}
            packId={packId}
            packs={packs}
            topic={topic}
            trackId={trackId}
            tracks={tracks}
          />

          <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="assistant-question" className="text-[12px] font-medium text-fg-2">Question</label>
              <span id="assistant-question-count" className="num text-[11px] text-fg-3">
                {question.length}/{MAX_QUESTION_LENGTH}
              </span>
            </div>
            <textarea
              id="assistant-question"
              value={question}
              rows={2}
              maxLength={MAX_QUESTION_LENGTH}
              enterKeyHint="send"
              placeholder={PLACEHOLDERS[topic]}
              aria-describedby="assistant-question-count"
              aria-invalid={missingQuestion || undefined}
              onChange={event => {
                setQuestion(event.currentTarget.value);
                setMissingQuestion(false);
              }}
              onKeyDown={submitOnEnter}
              className="field-input min-h-[58px] resize-y py-2"
            />
          </div>

          <div className="flex items-center justify-end">
            <button id="assistant-submit" type="submit" disabled={busy} className="btn btn-sm btn-primary">
              {busy ? "Asking…" : "Ask"}
            </button>
          </div>
        </form>

        {/* Always mounted, so screen readers announce what appears inside it. */}
        <AssistantResultRegion
          answer={missingQuestion ? undefined : ask.data}
          busy={busy}
          error={error}
          fallbackDisclaimer={capability.disclaimer}
          question={ask.variables?.question ?? ""}
        />
      </div>
    </div>
  );
}

// The answer is model output: render it as text only, never as HTML or Markdown.
export function AssistantAnswerCard({ question, result, fallbackDisclaimer }: {
  question: string;
  result: AssistantAnswer;
  fallbackDisclaimer?: string | undefined;
}) {
  const keyedSources = buildKeyedSources(result.sources ?? []);
  return (
    <div id="assistant-answer" className="flex flex-col gap-2.5 rounded-[10px] bg-panel-2 p-3">
      <p className="m-0 break-words text-[12px] font-medium leading-snug text-fg-3">{question}</p>
      <p className="m-0 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-fg">{result.answer}</p>

      {!result.grounded && (
        <p data-note="ungrounded" className="m-0 text-[12px] leading-snug text-warn-fg">
          Nothing saved on this rig matched, so the model was not asked.
        </p>
      )}
      {result.truncated && (
        <p data-note="truncated" className="m-0 text-[12px] leading-snug text-warn-fg">
          This answer may be incomplete. Some matching data or part of the reply was left out.
        </p>
      )}

      {keyedSources.length > 0 && (
        <div>
          <h4 className="m-0 text-[12px] font-semibold text-fg-2">Sources</h4>
          <ul id="assistant-sources" className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
            {keyedSources.map(({ key, source }) => (
              <li key={key} className="text-[12px] leading-snug text-fg-2">
                <span className="text-fg-3">{SOURCE_LABELS[source.kind] ?? source.kind}</span>{" "}
                <span className="break-words font-medium text-fg">{source.title}</span>
                {source.latitude !== undefined && source.longitude !== undefined && (
                  <span className="num ml-1.5 whitespace-nowrap text-[11px] text-fg-3">
                    {formatLngLat([source.longitude, source.latitude])}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p id="assistant-disclaimer" className="m-0 border-t border-line pt-2 text-[11.5px] leading-snug text-fg-3">
        {result.grounded && <>Answered by <span className="num">{result.model}</span>. </>}
        {result.disclaimer || fallbackDisclaimer}
      </p>
    </div>
  );
}
