import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { commands, type ThreadDetail, type ThreadId } from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { useAiStatus, useAppSettings } from "../../../shared/lib/queries";
import { AiIcon, ClearIcon, SyncIcon } from "../../../shared/ui/icons";
import { aiChoices, canSummarize, PROVIDER_NAMES } from "../model/providers";
import { pointsSoFar } from "../model/summary";
import { dropText, newRequestId, useStreamedText } from "./stream";
import { useSummaryRequests } from "./summaryRequests";
import { FadeWords, Shimmer, ThinkingSparkle, usePacedText } from "./paced";

/** Conversations whose next summary request should skip the cache. */
const askAgain = new Set<ThreadId>();

/**
 * The AI summary above an opened conversation (Settings → AI): written
 * by itself for long conversations, or when Summarize is pressed. Leaving
 * the conversation while it's being written stops it. Summarize from ⌘K
 * or a menu (`summaryRequests`) asks as the button does, and shows the
 * card again if it was hidden.
 */
export function ThreadSummaryCard({ detail, zoom }: { detail: ThreadDetail; zoom: number }) {
  const ai = aiChoices(useAppSettings().data);
  const status = useAiStatus().data;
  const provider = ai.readerProvider;
  const usable = canSummarize(ai, status);
  const threadId = detail.thread.id;
  const requests = useSummaryRequests(threadId);
  // A summary covers the conversation up to its newest email. An emoji
  // reaction isn't one (Rust leaves it out too).
  const newest = detail.messages.findLast((m) => !m.draft && !m.reaction)?.id ?? 0;
  // Asked for the conversation as it is now: a button press or a menu request
  // covers the newest message it was made at, so mail that arrives afterwards
  // goes back to waiting for a new ask (a cloud summary is a transfer the
  // person starts each time, not one that follows them as mail comes in).
  const [askedFor, setAskedFor] = useState<number | null>(requests > 0 ? newest : null);
  const [seenRequests, setSeenRequests] = useState(requests);
  if (requests !== seenRequests) {
    setSeenRequests(requests);
    setAskedFor(newest);
  }
  const asked = askedFor === newest;
  // Hidden until the next request from a menu.
  const [hiddenAt, setHiddenAt] = useState<number | null>(null);
  const hidden = hiddenAt === requests;
  const [requestId, setRequestId] = useState<number | null>(null);
  const automatic = !asked;
  const query = useQuery({
    queryKey: ["aiSummary", threadId, newest, automatic],
    queryFn: async ({ signal }) => {
      const id = newRequestId();
      setRequestId(id);
      signal.addEventListener("abort", () => void commands.aiCancel(id));
      const fresh = askAgain.delete(threadId);
      try {
        return await unwrap(commands.aiThreadSummary(threadId, automatic, fresh, id));
      } finally {
        dropText(id);
      }
    },
    enabled: IS_TAURI && usable && (asked || ai.readerSummary === "auto"),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
    // Offline, Rust would summarize from the emails' snippets where a body
    // isn't downloaded yet, and keep that summary; this waits instead.
    networkMode: "online",
  });
  const streamed = useStreamedText(query.isFetching ? requestId : null);
  // Asked again (mail changed), the summary shown stays until new text
  // arrives: Rust usually answers from its cache with the same one, and
  // dropping to the one-line placeholder meanwhile made the card shrink
  // and grow back, moving a reply being written below it.
  const text = (query.isFetching && streamed) || (query.data?.text ?? "");
  // Let out at an even pace as it's written; one from the cache shows at once.
  const paced = usePacedText(text, !query.isFetching);
  const shown = paced.text;
  // Until all of it is on screen: the header, busy state and "Summarize
  // again" go by this, not by the request alone.
  const writing = query.isFetching || shown.length < text.length;
  // A request from a menu brings the card into view (the email may be
  // scrolled well past it).
  const card = useRef<HTMLElement>(null);
  const seen = useRef(requests);
  useEffect(() => {
    if (requests === seen.current) return;
    seen.current = requests;
    card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [requests]);
  if (!usable || hidden) return null;

  if (ai.readerSummary === "button" && !asked)
    return (
      <div className="px-4 pb-2" style={{ zoom }}>
        <button
          type="button"
          onClick={() => setAskedFor(newest)}
          title={`Summarize with ${PROVIDER_NAMES[provider]}`}
          className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs text-content/60 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
        >
          <AiIcon size={13} className="text-accent" />
          Summarize
        </button>
      </div>
    );

  // Short conversations (automatic) get none.
  if (query.data === null) return null;
  const points = pointsSoFar(shown);

  return (
    <section
      ref={card}
      aria-label="Summary"
      aria-busy={writing}
      className="message-card mb-2 rounded-[10px] px-4 pt-2.5 pb-3 ring-1 ring-stroke ring-inset"
      style={{ zoom }}
    >
      <header className="flex h-6 items-center gap-1.5 text-xs text-content/50">
        {writing ? (
          <ThinkingSparkle size={13} className="text-accent" />
        ) : (
          <AiIcon size={13} className="text-accent" />
        )}
        <span className="font-medium text-content/70">
          {writing ? <Shimmer>Summarizing…</Shimmer> : "Summary"}
        </span>
        <span title="Change in Settings → AI">· {PROVIDER_NAMES[provider]}</span>
        <span className="ml-auto flex items-center">
          {!writing && (
            <button
              type="button"
              aria-label="Summarize again"
              title="Summarize again"
              onClick={() => {
                askAgain.add(threadId);
                // Asked for now: a new request (its own query) if the
                // first was automatic, else this one again.
                if (asked) void query.refetch();
                else setAskedFor(newest);
              }}
              className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-selection hover:text-content"
            >
              <SyncIcon size={13} />
            </button>
          )}
          <button
            type="button"
            aria-label="Hide summary"
            title="Hide"
            onClick={() => setHiddenAt(requests)}
            className="flex h-6 w-6 items-center justify-center rounded-md hover:bg-selection hover:text-content"
          >
            <ClearIcon size={13} />
          </button>
        </span>
      </header>
      {query.error ? (
        <p className="selectable mt-1 text-xs text-danger">
          Couldn’t summarize: {query.error.message}{" "}
          <button
            type="button"
            className="text-content/60 underline hover:text-content"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </p>
      ) : points.length === 0 ? (
        <div className="ai-sweep mt-1.5 h-3 w-2/3 rounded" />
      ) : (
        <ul className="selectable mt-1 list-disc space-y-0.5 pl-4 text-[13px] leading-relaxed text-content/85 marker:text-content/35">
          {points.map((p, i) => (
            // oxlint-disable-next-line react/no-array-index-key -- by place, so a point being written keeps its words (and their fade) as it grows
            <li key={i}>
              <FadeWords text={p} fade={paced.fade} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
