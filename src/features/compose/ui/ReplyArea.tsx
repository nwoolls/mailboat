import type { Account, Identity, ThreadDetail } from "../../../platform/tauri/bindings";
import {
  AiIcon,
  ForwardIcon,
  type IconProps,
  PopOutIcon,
  ReplyAllIcon,
  ReplyIcon,
} from "../../../shared/ui/icons";
import { type ComposeEntry, poppedReplyIn, replyIn, waitingDrafts } from "../model/composeState";
import { canSwitchKind, editorKey } from "../model/draft";
import { ComposeForm, KIND_LABELS, type ReplyKind } from "./ComposeForm";
import { newestToAnswer } from "../model/replyTarget";
import { usePresence } from "../../../shared/ui/usePresence";
import { REVEAL_PRESENT_MS } from "../../ai/ui/InlineReveal";
import { openAssistantForNextReply, useAssistantOpen } from "../../ai/ui/assistantOpen";
import { aiChoices, canWrite } from "../../ai/model/providers";
import { useAiStatus, useAppSettings, usePrefetchAiReplyIdeas } from "../../../shared/lib/queries";
import { useEffect, useRef, useState } from "react";
import { useStuck } from "../../../shared/ui/useStuck";
import type { MessageId } from "../../../platform/tauri/bindings";
import {
  closeDraft,
  draftFinished,
  expandCard,
  popOutReply,
  resumeDraft,
  updateDraft,
  useComposeState,
} from "./useCompose";

/** Stands in while there's no reply (hooks can't be skipped). */
const NO_DRAFT = { id: -1, kind: "new", threadId: null } as const;

/**
 * The foot of a conversation: Reply / Reply all / Forward, or the reply
 * being written there (inline, as Gmail does), which can switch kind or
 * pop out into the floating card.
 */
export function ReplyArea({
  detail,
  identities,
  accounts,
  inTrashView = false,
  onStart,
  onSwitch,
  onSend,
}: {
  detail: ThreadDetail;
  identities: Identity[];
  accounts: Account[];
  /** Opened from the Trash: Reply answers its newest email in the Trash. */
  inTrashView?: boolean;
  onStart: (kind: ReplyKind) => void;
  /** Turns the reply being written into another kind, keeping its text. */
  onSwitch: (id: number, kind: ReplyKind) => void;
  /** `archive`: Send and archive. */
  onSend: (entry: ComposeEntry, archive: boolean) => void;
}) {
  const compose = useComposeState();
  const reply = replyIn(compose, detail.thread.id);
  const popped = poppedReplyIn(compose, detail.thread.id);
  // Once a reply was open on this visit, its draft isn't reopened by
  // itself: it was just sent, closed or deleted (the cached copy can
  // linger until the conversation refreshes).
  const [hadReply, setHadReply] = useState(false);
  if ((reply || popped) && !hadReply) setHadReply(true);
  // A draft reply saved in this conversation (here or in Gmail elsewhere)
  // opens as the reply being written, as in Gmail, once per visit.
  const pendingDraft = detail.messages.findLast((m) => m.draft);
  const resumeId =
    !reply &&
    !popped &&
    !hadReply &&
    pendingDraft &&
    detail.messages.some((m) => !m.draft) &&
    !draftFinished(pendingDraft.id)
      ? pendingDraft.id
      : null;
  const asked = useRef<MessageId | null>(null);
  const [failed, setFailed] = useState<MessageId | null>(null);
  // A draft the note's Open is fetching: one request at a time, and the
  // note is drawn again when it ends (a failed one is then finished).
  const [opening, setOpening] = useState<MessageId | null>(null);
  const settings = useAppSettings().data;
  const aiStatus = useAiStatus().data;
  // Offered while the writing provider (Settings → AI) is ready.
  const aiReady = canWrite(aiChoices(settings), aiStatus);
  const prefetchIdeas = usePrefetchAiReplyIdeas();
  // The writing assistant (⌘J), above the reply; kept per message, so it
  // stays open when the reply pops out into the card and back.
  const [assistant, setAssistant] = useAssistantOpen(reply?.draft ?? NO_DRAFT);
  // Drawn until it has certainly finished shrinking closed (`.inline-reveal`
  // is 180ms, but a slow machine can paint that late): removed early, its
  // last pixels went uncorrected and the reply crept down with each close.
  const assistantShown = usePresence(assistant, REVEAL_PRESENT_MS);
  useEffect(() => {
    if (resumeId === null || asked.current === resumeId) return;
    asked.current = resumeId;
    void resumeDraft(resumeId).then((outcome) => {
      if (outcome !== "opened") setFailed(resumeId);
    });
  }, [resumeId]);
  if (reply) {
    const { draft } = reply;
    const account = accounts.find((a) => a.id === draft.accountId);
    return (
      <section
        aria-label="Reply"
        // Esc in its text outlines the reply for the keyboard (`Shell.tsx`),
        // and focus follows the outline onto it (useReaderKeyboard), so a
        // screen reader names it. The outline is drawn in index.css.
        data-inline-reply
        tabIndex={-1}
        className="message-card mt-2 outline-none rounded-[10px] ring-1 ring-stroke ring-inset"
        style={{ boxShadow: `inset 3px 0 0 ${account?.color ?? "transparent"}` }}
      >
        <div className="flex items-center gap-2 pt-2 pr-2 pl-3 text-xs text-content/50">
          <span className="px-1">{KIND_LABELS[draft.kind === "new" ? "reply" : draft.kind]}</span>
          <button
            type="button"
            aria-label="Pop out"
            title="Pop out (keep writing while you read other mail)"
            disabled={reply.sending}
            onClick={() => popOutReply(draft.id)}
            className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-content/60 hover:bg-selection hover:text-content"
          >
            <PopOutIcon size={14} />
          </button>
        </div>
        <ComposeForm
          key={editorKey(draft)}
          entry={reply}
          identities={identities}
          accounts={accounts}
          inline
          onChange={(change) => updateDraft(draft.id, change)}
          onSwitchKind={canSwitchKind(draft) ? (kind) => onSwitch(draft.id, kind) : undefined}
          onSend={(archive) => onSend(reply, archive)}
          onDiscard={() => closeDraft(draft.id)}
          assistant={
            aiReady ? { open: assistant, shown: assistantShown, onToggle: setAssistant } : undefined
          }
        />
      </section>
    );
  }
  if (popped)
    return (
      <PinnedFoot className="flex items-center gap-2 px-1 py-2.5 text-xs text-content/50">
        Your {KIND_LABELS[popped.draft.kind === "new" ? "reply" : popped.draft.kind].toLowerCase()}{" "}
        is open in its own card.
        <button
          type="button"
          onClick={() => expandCard(popped.draft.id)}
          className="rounded px-1.5 py-0.5 text-content/70 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
        >
          Show it
        </button>
      </PinnedFoot>
    );
  if (resumeId !== null && failed !== resumeId)
    return <div className="px-4 pt-3 pb-4 text-xs text-content/45">Opening your draft…</div>;
  const writing = aiChoices(settings).writingProvider;
  // Reply all only when there's someone else to include.
  const last = newestToAnswer(detail.messages, inTrashView);
  const several = last ? last.to.length + last.cc.length > 1 : false;
  // Drafts that didn't open by themselves: a second one saved while
  // another was open (an AI app can save several), or one left after a
  // reply closed on this visit. Offered here rather than lost until the
  // conversation is opened again.
  const waiting = waitingDrafts(compose, detail.messages, draftFinished);
  const next = waiting.at(-1);
  return (
    <>
      {next && (
        <div className="flex items-center gap-2 px-2 pt-3 text-xs text-content/50">
          {waiting.length === 1 ? "A draft is" : `${waiting.length} drafts are`} saved in this
          conversation.
          <button
            type="button"
            disabled={opening !== null}
            onClick={() => {
              setOpening(next.id);
              void resumeDraft(next.id).finally(() => setOpening(null));
            }}
            className="rounded px-1.5 py-0.5 text-content/70 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
          >
            Open
          </button>
        </div>
      )}
      <PinnedFoot className="flex gap-2 px-1 py-2.5">
        <ReplyButton icon={ReplyIcon} label="Reply" shortcut="r" onClick={() => onStart("reply")} />
        {several && (
          <ReplyButton
            icon={ReplyAllIcon}
            label="Reply all"
            shortcut="a"
            onClick={() => onStart("replyAll")}
          />
        )}
        <ReplyButton
          icon={ForwardIcon}
          label="Forward"
          shortcut="f"
          onClick={() => onStart("forward")}
        />
        {aiReady && (
          // A plain Reply with the writing assistant open (its kind menu
          // turns it into Reply all), so nobody extra is emailed by default.
          <ReplyButton
            icon={AiIcon}
            label="Reply with AI"
            onClick={() => {
              openAssistantForNextReply(detail.thread.id);
              // The chips start being written now, while the reply loads.
              prefetchIdeas(detail.thread.id, writing, { inTrashView });
              onStart("reply");
            }}
          />
        )}
      </PinnedFoot>
    </>
  );
}

/**
 * Stays at the bottom of the reader while the email scrolls under it, so
 * Reply and Forward are always at hand (see `.reader-foot`). Its padding
 * is the same above and below, so the buttons sit in the middle of the
 * bar when it's pinned (owner report: 16px below, 12px above looked off).
 */
function PinnedFoot({ className, children }: { className: string; children: React.ReactNode }) {
  const [marker, stuck] = useStuck();
  return (
    <>
      <div className={`reader-foot ${className}`} data-stuck={stuck || undefined}>
        {children}
      </div>
      <div ref={marker} aria-hidden className="h-px" />
    </>
  );
}

function ReplyButton({
  icon: Icon,
  label,
  shortcut,
  onClick,
}: {
  icon: (props: IconProps) => React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={onClick}
      className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-content/75 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
    >
      <Icon size={15} />
      {label}
    </button>
  );
}
