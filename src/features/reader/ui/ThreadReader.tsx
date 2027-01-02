import { useEffect, useRef, useState } from "react";
import { labelChipColors } from "../../accounts/model/labelColors";
import type {
  Address,
  MessageId,
  MessageMeta,
  ThreadDetail,
  ThreadId,
} from "../../../platform/tauri/bindings";
import { isNotFound } from "../../../platform/tauri/ipc";
import { useIdentities, useMessageBcc, useThread } from "../../../shared/lib/queries";
import { ownAddresses } from "../../../shared/lib/ownAddresses";
import { AccountDot } from "../../../shared/ui/AccountDot";
import { BackIcon } from "../../../shared/ui/icons";
import { useStuck } from "../../../shared/ui/useStuck";
import type { AccountIndex } from "../../accounts/model/accounts";
import { displayName, formatFullDate, formatListDate, isSelf } from "../../mailbox/model/format";
import { useThreadAction } from "../../mailbox/ui/useThreadAction";
import { MARK_READ_DELAY_MS, inOrder } from "../../mailbox/model/viewingPrefs";
import { viewingPrefs } from "../../mailbox/ui/viewingPrefs";
import { EMAIL_HEADER_ATTR, emailCardLabel } from "../model/readerKeys";
import { wholePixelSlack } from "../model/pixelSnap";
import { useTextZoom } from "../../settings/ui/textSize";
import { EmailContextMenu } from "./EmailContextMenu";
import { EMAIL_MORE_ATTR, EMAIL_REACT_ATTR, EmailButtons, EmailMenu } from "./EmailActions";
import { ReactionPicker } from "./ReactionPicker";
import {
  forgetLeaving,
  type LeavingReaction,
  useLeavingReactions,
  useSendReaction,
} from "../../compose/ui/reacting";
import type { EmailAction } from "../model/emailActions";
import { foldedEmails, foldedLine, readerItems } from "../model/emailChanges";
import { anchorBelow, type MenuAnchor } from "../../../shared/ui/Menu";
import { ThreadSummaryCard } from "../../ai/ui/ThreadSummaryCard";
import { isMuteLabel } from "../../mailbox/model/mute";
import { MuteBanner } from "./MuteBanner";
import { NudgeBanner } from "./NudgeBanner";
import { nudgeKey, useDismissedNudges } from "../../../shared/lib/dismissedNudges";
import { Reactions } from "./Reactions";
import { foldReactions, type Reacted } from "../model/reactions";
import { UnsubscribeLink } from "./Unsubscribe";
import { EMAIL_LOADING_ATTR } from "../model/emailLoading";
import { MessageFrame } from "./MessageFrame";
import { focusReader } from "./readerKeys";
import { REPLY_STOP, useReaderKeyboard } from "./useReaderKeyboard";
import { FindBar } from "./FindBar";
import { useFind } from "./useFind";
import { matchCount } from "../model/find";
import {
  READER_TAKEN_EVENT,
  REPLY_FOLLOW_EVENT,
  REPLY_HOLDS_ATTR,
} from "../../../shared/lib/replyFollow";
import { detailLines, fullAddress, recipientsLine } from "../model/recipients";
import {
  PERSON_NAME_ATTR,
  PersonCard,
  type PersonActions,
  PersonInitial,
  usePersonCard,
} from "./PersonCard";

/**
 * Messages expanded when a thread opens: unread ones plus the newest.
 * A draft reply doesn't count as the newest (it shows as the reply being
 * written instead), so the last real message opens whether or not the
 * draft has been cached yet.
 */
export function initiallyExpanded(
  messages: Pick<MessageMeta, "id" | "unread" | "draft">[],
): Set<MessageId> {
  const real = messages.filter((m) => !m.draft);
  const shown = real.length > 0 ? real : messages;
  const open = new Set(shown.filter((m) => m.unread).map((m) => m.id));
  const last = shown.at(-1);
  if (last) open.add(last.id);
  return open;
}

/**
 * Unread messages that weren't in the conversation when last looked at:
 * a reply that arrived while it was open. Pressing `u` changes no message
 * IDs, so it never counts as an arrival.
 */
export function unreadArrivals(
  seen: ReadonlySet<MessageId>,
  messages: Pick<MessageMeta, "id" | "unread" | "draft">[],
): MessageId[] {
  return messages.filter((m) => m.unread && !m.draft && !seen.has(m.id)).map((m) => m.id);
}

/**
 * The email a conversation opens scrolled to: the first unread one, when
 * read ones come before it (it's at the top already otherwise). In the
 * order shown, so "newest first" lands on the newest unread. An email with
 * an unread emoji reaction on it counts as unread.
 */
export function landingMessage(
  shown: Pick<MessageMeta, "id" | "unread" | "draft">[],
  reactions: ReadonlyMap<MessageId, Pick<MessageMeta, "unread">[]> = new Map(),
): MessageId | null {
  const index = shown.findIndex(
    (m) => !m.draft && (m.unread || reactions.get(m.id)?.some((r) => r.unread)),
  );
  return index > 0 ? shown[index]!.id : null;
}

/**
 * How long the landing email is kept at the top after the emails last
 * grew, while they settle.
 */
const LANDING_SETTLE_MS = 1500;

/** Asks the reader to open an email (`openEmail`). */
const OPEN_EMAIL_EVENT = "reader:open-email";

/**
 * Opens an email in the reader if it's closed, as a translation shows
 * inside it (Translate from ⌘K, as well as from its own menu).
 */
export function openEmail(id: MessageId) {
  window.dispatchEvent(new CustomEvent<MessageId>(OPEN_EMAIL_EVENT, { detail: id }));
}

/** Asks the reader to show the emojis to react to an email with. */
const REACT_EVENT = "reader:react";

/** Shows them (React to this email, from ⌘K). */
export function openReactions(id: MessageId) {
  window.dispatchEvent(new CustomEvent<MessageId>(REACT_EVENT, { detail: id }));
}

/** Asks the reader to fold an email again (`refoldEmail`). */
const REFOLD_EMAIL_EVENT = "reader:refold-email";

/**
 * Lets an email shown from its folded line fold again: called as it's
 * sent back where emails fold (deleted again; opened from the Trash, moved
 * to the Inbox), from its menu or ⌘K. Only then: a move that Gmail
 * refuses puts it back where it was, and it stays shown.
 */
export function refoldEmail(id: MessageId) {
  window.dispatchEvent(new CustomEvent<MessageId>(REFOLD_EMAIL_EVENT, { detail: id }));
}

/** Tells the reader a conversation was marked unread by hand (`keepUnread`). */
const KEEP_UNREAD_EVENT = "reader:keep-unread";

/**
 * Marking a conversation or some of its emails unread by hand cancels the
 * mark-read that opening it scheduled (Settings → Viewing, "after a few
 * seconds"), which would otherwise mark them read again when it fires
 * (code review).
 */
export function keepUnread(id: ThreadId) {
  window.dispatchEvent(new CustomEvent<ThreadId>(KEEP_UNREAD_EVENT, { detail: id }));
}

/** One email, with the conversation it's shown in. */
export type EmailRef = { threadId: ThreadId; messageId: MessageId };

/**
 * The email outlined for the keyboard (↑ ↓) that has its own actions, for
 * ⌘K's "This email". Read before the palette takes focus: the outline
 * shows only while the conversation has the keyboard. The conversation is
 * the one it's drawn in, which can still be the last one while the next
 * loads.
 */
export function outlinedEmail(): EmailRef | null {
  const card = document.querySelector<HTMLElement>(
    "section[data-outlined][data-email-actions][data-message-id][data-conversation-id]",
  );
  return card
    ? {
        threadId: Number(card.dataset.conversationId) as ThreadId,
        messageId: Number(card.dataset.messageId) as MessageId,
      }
    : null;
}

/**
 * Where a menu for an email opens: under its ⋯ while that shows, under
 * its header otherwise (⌘K, or the pointer gone), or near the top of the
 * window if the email isn't drawn.
 */
export function emailAnchor(email: EmailRef): MenuAnchor {
  return shownEmailAnchor(email) ?? { x: window.innerWidth / 2, y: window.innerHeight / 4 };
}

/**
 * Below the email's ⋯, or the button marked `buttonAttr` (or its header), or null when the email isn't shown
 * in full (folded into a line, or gone).
 */
export function shownEmailAnchor(
  { threadId, messageId }: EmailRef,
  buttonAttr = EMAIL_MORE_ATTR,
): MenuAnchor | null {
  const card = document.querySelector(
    `section[data-message-id="${messageId}"][data-conversation-id="${threadId}"]`,
  );
  const more = card?.querySelector<HTMLElement>(`[${buttonAttr}]`);
  const header = card?.querySelector(`[${EMAIL_HEADER_ATTR}]`);
  const at = more?.checkVisibility() ? more : header;
  return at ? anchorBelow(at) : null;
}

/** A way back to the list, when the reader takes the whole window. */
export type ReaderBack = { label: string; onBack: () => void };

export function ThreadReader({
  threadId,
  accounts,
  renderFooter,
  back,
  people,
  onEmailAction,
  onUnmute,
  onReportSpam,
  finding = 0,
  onFindClose,
  inTrashView = false,
  visit = 0,
  visible = true,
  readOnly = false,
}: {
  threadId: ThreadId;
  accounts: AccountIndex;
  /**
   * Counts the visits: each time a conversation is opened, or shown again
   * after the reader was hidden. Each marks it read (Settings → Viewing),
   * though `u` kept it unread on the last one.
   */
  visit?: number;
  /**
   * Whether the reader shows (it stays drawn while hidden): a conversation
   * is only marked read while it does, and hiding it cancels a mark-read
   * still waiting (Settings → Viewing → after a few seconds).
   */
  visible?: boolean;
  /**
   * Only for reading, in a conversation's own window until its actions are
   * built: nothing is marked read, and the buttons that change mail or the
   * calendar are left out, as is the AI summary, which would be asked for
   * once by each window.
   */
  readOnly?: boolean;
  /**
   * Opened from the Trash: its emails outside the Trash fold into a line,
   * where elsewhere the ones in it do (`foldedEmails`).
   */
  inTrashView?: boolean;
  /** Find in this conversation: how often it was asked for; 0 while closed. */
  finding?: number;
  onFindClose?: () => void;
  /** What a person's card can do beyond copying (a new message, a search). */
  people?: PersonActions;
  /**
   * Runs an action on one email (its buttons, its menu); without it, the
   * emails have neither. The conversation is the one the email is drawn
   * in: the last one stays up, dimmed, while the next loads.
   */
  onEmailAction?: (action: EmailAction, email: EmailRef) => void;
  /** Unmute from the banner, through the app's actions (toast, Undo, errors). */
  onUnmute?: (thread: ThreadId) => void;
  /** Report spam in the warning above an email, likewise. */
  onReportSpam?: (thread: ThreadId) => void;
  /** Under the last message: the reply buttons, or a reply being written. */
  renderFooter?: (detail: ThreadDetail) => React.ReactNode;
  /** Shown above the subject while the list and reader take turns. */
  back?: ReaderBack;
}) {
  const thread = useThread(threadId);
  // The way back shows while the conversation loads, or if it can't. One
  // that's gone (the cache cleared, or a sync removed it) shows no error:
  // the app closes it (Shell), and the reader slides away with what it
  // last showed, or empty if it never loaded.
  if (thread.error && !isNotFound(thread.error))
    return (
      <div className="flex-1">
        {back && <BackBar back={back} />}
        <div className="selectable p-8 text-danger">{thread.error.message}</div>
      </div>
    );
  if (!thread.data) return <div className="flex-1">{back && <BackBar back={back} />}</div>;
  // Keyed by thread so expansion state starts fresh for each conversation,
  // and so each new conversation plays the entrance animation. While the
  // next one loads, the previous stays up, dimmed.
  return (
    <ThreadBody
      key={thread.data.thread.id}
      detail={thread.data}
      accounts={accounts}
      leaving={thread.isPlaceholderData}
      renderFooter={renderFooter}
      back={back}
      people={people}
      onEmailAction={onEmailAction}
      onUnmute={onUnmute}
      onReportSpam={onReportSpam}
      finding={thread.isPlaceholderData ? 0 : finding}
      onFindClose={onFindClose}
      inTrashView={inTrashView}
      visit={visit}
      visible={visible}
      readOnly={readOnly}
    />
  );
}

function ThreadBody({
  detail: data,
  accounts,
  leaving,
  renderFooter,
  back,
  people,
  onEmailAction,
  onUnmute,
  onReportSpam,
  finding,
  onFindClose,
  inTrashView,
  visit,
  visible,
  readOnly,
}: {
  detail: ThreadDetail;
  accounts: AccountIndex;
  leaving: boolean;
  finding: number;
  onFindClose?: () => void;
  inTrashView: boolean;
  visit: number;
  visible: boolean;
  readOnly: boolean;
  renderFooter?: (detail: ThreadDetail) => React.ReactNode;
  back?: ReaderBack;
  people?: PersonActions;
  onEmailAction?: (action: EmailAction, email: EmailRef) => void;
  /** Unmute from the banner, through the app's actions (toast, Undo, errors). */
  onUnmute?: (thread: ThreadId) => void;
  /** Report spam in the warning above an email, likewise. */
  onReportSpam?: (thread: ThreadId) => void;
}) {
  const dismissedNudges = useDismissedNudges();
  const contentRef = useWholePixelHeight();
  // Settings → Appearance → Text size. Zoomed piece by piece, never around
  // an email: WebKit misreports a frame's size inside a zoomed parent, so
  // each email zooms itself (`MessageFrame`).
  const zoom = useTextZoom();
  // Deleted emails (or, in the Trash, the rest) fold into a line, as in
  // Gmail, until it's clicked (owner, 2026-12-05). Each line shows only
  // its own emails, and one deleted later folds again (code review).
  const [revealed, setRevealed] = useState<ReadonlySet<MessageId>>(new Set());
  // `emails` is what's shown; `data.messages` is every email, reactions too.
  const { emails, reactions } = foldReactions(data.messages);
  const folded = new Set([...foldedEmails(emails, inTrashView)].filter((id) => !revealed.has(id)));
  const reveal = (ids: MessageId[]) => setRevealed((prev) => new Set([...prev, ...ids]));
  const openAtFirst = () => initiallyExpanded(emails.filter((m) => !folded.has(m.id)));
  const [expanded, setExpanded] = useState<Set<MessageId>>(openAtFirst);
  // The emails whose Details (everyone, in full) are showing.
  const [detailed, setDetailed] = useState<Set<MessageId>>(() => new Set());
  // Every message opened so far; its body stays mounted when closed.
  const [opened, setOpened] = useState<Set<MessageId>>(expanded);
  if ([...expanded].some((id) => !opened.has(id))) setOpened(new Set([...opened, ...expanded]));
  // Opening a conversation marks it read, once (pressing `u` afterwards
  // leaves it unread), and so does each unread reply that arrives while
  // it's open, which also opens that reply. Counted rather than read from
  // the thread's unread flag, so a later `u` doesn't re-trigger it.
  // Settings → Viewing: at once, after a few seconds (moving on sooner
  // leaves it unread), or never. Also the order of the messages.
  const [seen, setSeen] = useState<ReadonlySet<MessageId>>(
    () => new Set(data.messages.map((m) => m.id)),
  );
  const [readRequests, setReadRequests] = useState(data.thread.unread ? 1 : 0);
  // A new visit asks again, though `u` kept it unread on the last one: the
  // same conversation can stay drawn across visits (while the reader is
  // hidden, or as the last one, dimmed, while the next loads, and then
  // opened again). Not while it's that last one: the visit isn't its own
  // until it's the conversation opened again.
  const [visitSeen, setVisitSeen] = useState(visit);
  if (visit !== visitSeen && !leaving) {
    setVisitSeen(visit);
    if (data.thread.unread) setReadRequests((r) => r + 1);
  }
  // Reactions count here, though they aren't emails of their own.
  let arrived: MessageId[] = [];
  if (data.messages.some((m) => !seen.has(m.id))) {
    arrived = unreadArrivals(seen, data.messages);
    setSeen(new Set(data.messages.map((m) => m.id)));
    if (arrived.length > 0) setReadRequests(readRequests + 1);
  }
  // Open emails that are no longer shown are forgotten. When the only one
  // turned out to be a reaction (its text had to be read to tell), what
  // would be open without it opens instead.
  const isShown = (id: MessageId) => emails.some((m) => m.id === id);
  const left = [...expanded].filter(isShown);
  const opening = arrived.filter(isShown);
  if (left.length < expanded.size || opening.length > 0) {
    const reacted = data.messages.some((m) => expanded.has(m.id) && !isShown(m.id));
    setExpanded(
      left.length + opening.length === 0 && reacted
        ? openAtFirst()
        : new Set([...left, ...opening]),
    );
  }
  const { markRead, order } = viewingPrefs.use();
  const threadId = data.thread.id;
  const { mutate: act } = useThreadAction();
  // Marked unread by hand: the requests so far are dropped; a reply that
  // arrives later asks again.
  const [keptAt, setKeptAt] = useState(0);
  useEffect(() => {
    const keep = (e: Event) => {
      if ((e as CustomEvent<ThreadId>).detail === threadId) setKeptAt(readRequests);
    };
    window.addEventListener(KEEP_UNREAD_EVENT, keep);
    return () => window.removeEventListener(KEEP_UNREAD_EVENT, keep);
  }, [threadId, readRequests]);
  // The last request sent, so showing the reader again doesn't send it
  // twice; a request hiding cancelled is still to send.
  const sent = useRef(0);
  // Only while it's the conversation shown: not while hidden, nor as the
  // last one while the next loads (a wait running then is cancelled).
  useEffect(() => {
    if (
      readOnly ||
      !visible ||
      leaving ||
      readRequests <= Math.max(keptAt, sent.current) ||
      markRead === "never"
    )
      return;
    const read = () => {
      sent.current = readRequests;
      act({ ids: [threadId], action: { kind: "read", read: true } });
    };
    if (markRead === "open") return read();
    const timer = window.setTimeout(read, MARK_READ_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [threadId, readRequests, keptAt, markRead, act, visible, leaving, readOnly]);
  // A draft reply opens as the reply being written at the foot (as in
  // Gmail), so it isn't listed as a message too. A conversation that's
  // only a draft still shows it.
  const real = emails.filter((m) => !m.draft);
  const shown = inOrder(real.length > 0 ? real : emails, order);
  const items = readerItems(shown, folded);
  const account = accounts.get(data.thread.accountId);
  // The mute label is the banner below the subject, not a chip.
  const labels = data.labels.filter((l) => !isMuteLabel(l));
  const selfEmails = ownAddresses(account, useIdentities().data);
  // Which account it's in matters only when there's more than one.
  const showAccount = accounts.size > 1;
  const [landed, setLanded] = useState(() =>
    landingMessage(
      shown.filter((m) => !folded.has(m.id)),
      reactions,
    ),
  );
  // Landed on what turned out to be a reaction: on to the email it's on.
  if (landed !== null && !isShown(landed))
    setLanded(data.messages.find((m) => m.id === landed)?.reaction?.on ?? null);
  const personCard = usePersonCard();
  // The email whose menu is open, and where (its ⋯, or the pointer).
  const [emailMenu, setEmailMenu] = useState<{
    id: MessageId;
    anchor: MenuAnchor;
    trigger?: Element;
  } | null>(null);
  // Shown only while its email is still here, and not while this
  // conversation is on its way out (the next one loading): an action on
  // it would land where the reader no longer shows it.
  const menuEmail = emailMenu && !leaving ? real.find((m) => m.id === emailMenu.id) : undefined;
  const menu = menuEmail && !folded.has(menuEmail.id) ? emailMenu : null;
  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent<MessageId>).detail;
      setExpanded((prev) => (prev.has(id) ? prev : new Set([...prev, id])));
    };
    window.addEventListener(OPEN_EMAIL_EVENT, open);
    return () => window.removeEventListener(OPEN_EMAIL_EVENT, open);
  }, []);
  useEffect(() => {
    const refold = (e: Event) => {
      const id = (e as CustomEvent<MessageId>).detail;
      setRevealed((prev) => (prev.has(id) ? new Set([...prev].filter((r) => r !== id)) : prev));
    };
    window.addEventListener(REFOLD_EMAIL_EVENT, refold);
    return () => window.removeEventListener(REFOLD_EMAIL_EVENT, refold);
  }, []);
  // The email whose emojis are open to react with.
  const [reacting, setReacting] = useState<{
    id: MessageId;
    anchor: MenuAnchor;
    trigger?: Element;
  } | null>(null);
  const reactAnchor = (id: MessageId) =>
    shownEmailAnchor({ threadId: data.thread.id, messageId: id }, EMAIL_REACT_ATTR);
  const picker =
    reacting &&
    visible &&
    !leaving &&
    !folded.has(reacting.id) &&
    real.some((m) => m.id === reacting.id && m.canReact)
      ? reacting
      : null;
  // Closed for good, so it doesn't come back with the email or the reader.
  if (reacting && !picker) setReacting(null);
  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent<MessageId>).detail;
      const anchor = shownEmailAnchor({ threadId, messageId: id }, EMAIL_REACT_ATTR);
      if (anchor) setReacting({ id, anchor });
    };
    window.addEventListener(REACT_EVENT, open);
    return () => window.removeEventListener(REACT_EVENT, open);
  }, [threadId]);
  const isMe = (a: Address) => isSelf(a, selfEmails);
  const onItsWay = useLeavingReactions();
  const hasArrived = (r: LeavingReaction) =>
    (reactions.get(r.on) ?? []).some((h) => h.reaction?.emoji === r.emoji && isMe(h.from));
  const nowHere = onItsWay.filter(hasArrived);
  // Dropped, not only hidden: deleting the real one mustn't bring it back.
  useEffect(() => forgetLeaving(nowHere));
  /** An email's reactions, with yours still on their way. */
  const reactionsOn = (id: MessageId): Reacted[] => {
    const here = reactions.get(id) ?? [];
    return [
      ...here,
      ...onItsWay
        .filter((r) => r.on === id && !nowHere.includes(r))
        .map((r) => ({
          from: { name: null, email: account?.email ?? "" },
          reaction: { emoji: r.emoji },
        })),
    ];
  };
  const sendReaction = useSendReaction();
  /** The same one twice from you would show once and send another email. */
  const react = (id: MessageId, emoji: string) => {
    setReacting(null);
    if (!reactionsOn(id).some((r) => r.reaction?.emoji === emoji && isMe(r.from)))
      sendReaction(data.thread.id, id, emoji);
  };
  const onEmail = (action: EmailAction, id: MessageId) => {
    if (action === "react") {
      const anchor = reactAnchor(id);
      if (anchor) setReacting({ id, anchor });
    } else onEmailAction?.(action, { threadId: data.thread.id, messageId: id });
  };
  const articleRef = useLandOn(landed);
  const keyboard = useReaderKeyboard({
    landed,
    back: back?.onBack,
    setOpen: (id, open) =>
      open && folded.has(id)
        ? reveal(items.flatMap((i) => (i.kind === "folded" && i.ids.includes(id) ? i.ids : [])))
        : setExpanded((prev) => {
            const next = new Set(prev);
            if (open) next.add(id);
            else next.delete(id);
            return next;
          }),
  });

  // A folded email isn't searched until its line is clicked.
  const find = useFind({
    readerRef: articleRef,
    finding: finding > 0,
    emails: shown.filter((m) => !folded.has(m.id)).map((m) => m.id),
    open: expanded,
    onOpen: (id) => setExpanded((prev) => new Set([...prev, id])),
  });

  const article = (
    <article
      ref={articleRef}
      // macOS overlay scrollbars take no width, so a long email appearing
      // doesn't narrow the reader or reflow it. No padding of its own: the
      // window's 8px edge and the splitter frame the cards, so the last
      // card's bottom lines up with the list panel's at the end.
      // Bottom corners round like the list panel's, so whatever reaches
      // the bottom edge is clipped to the same curve, scrolled or not.
      // `reader-scroll`: the frame the reply foot pins itself to (index.css).
      className={`reader-enter reader-scroll flex-1 overflow-y-auto rounded-b-[10px] transition-opacity duration-150 focus-visible:outline-none ${
        leaving ? "opacity-50" : ""
      }`}
      // Takes the keyboard (→ or Enter from the list, or a click), and the
      // outlined email shows where it is (useReaderKeyboard).
      tabIndex={-1}
      // The reply being written is drawn by its own component: outlined
      // through this (index.css).
      data-outline-reply={keyboard.outlined === REPLY_STOP || undefined}
      {...keyboard.handlers}
    >
      <div ref={contentRef}>
        {back && <BackBar back={back} />}
        <header className={`px-4 pb-3 ${back ? "pt-2" : "pt-5"}`} style={{ zoom }}>
          <h1 className="selectable text-lg leading-snug font-semibold">
            {data.thread.subject || "(no subject)"}
          </h1>
          {(showAccount || labels.length > 0) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-content/50">
              {showAccount && (
                <>
                  <AccountDot account={account} />
                  <span>{account?.email}</span>
                </>
              )}
              {labels.map((l) => (
                <span
                  key={l.id}
                  className="rounded px-1.5 py-0.5"
                  style={
                    labelChipColors(l) ?? {
                      background: "var(--color-selection)",
                    }
                  }
                >
                  {l.name}
                </span>
              ))}
            </div>
          )}
        </header>
        {data.thread.muted && !leaving && (
          <div style={{ zoom }}>
            <MuteBanner
              onUnmute={
                readOnly
                  ? undefined
                  : () =>
                      onUnmute
                        ? onUnmute(threadId)
                        : act({ ids: [threadId], action: { kind: "mute", muted: false } })
              }
            />
          </div>
        )}
        {data.thread.nudge && !dismissedNudges.has(nudgeKey(data.thread.nudge)) && !leaving && (
          <div style={{ zoom }}>
            <NudgeBanner nudge={data.thread.nudge} readOnly={readOnly} />
          </div>
        )}
        {!readOnly && <ThreadSummaryCard detail={data} zoom={zoom} />}
        {/* Each message is a card on the glass, edged and rounded like the
          list panel; collapsed ones are a shade lighter. Avatar, notice and
          body share one left edge (16px), as does the subject above. */}
        <div className="flex flex-col gap-2">
          {items.map((item) => {
            if (item.kind === "folded") {
              // A stop for the reader's ↑ ↓ too (n / p go from email to
              // email), known by its first email; Enter or → there shows
              // the folded emails, as its button does (code review).
              const at = item.ids[0]!;
              const line = foldedLine(item.ids.length, inTrashView);
              return (
                <section
                  key={`folded-${at}`}
                  data-message-id={at}
                  data-folded=""
                  data-outlined={keyboard.outlined === at || undefined}
                  tabIndex={-1}
                  aria-label={line}
                  style={{ zoom }}
                  className={`mx-auto rounded-md outline-none ring-inset ${
                    keyboard.outlined === at ? "ring-2 ring-accent/70" : ""
                  }`}
                >
                  <button
                    type="button"
                    className="rounded-md px-2 py-1 text-xs text-content/50 hover:bg-selection hover:text-content"
                    onClick={() => reveal(item.ids)}
                  >
                    {line} · Show
                  </button>
                </section>
              );
            }
            const m = item.email;
            const isOpen = expanded.has(m.id);
            const name = displayName(m.from, selfEmails);
            // A draft is the reply being written, not mail to act on; and
            // a conversation on its way out has no actions (see `menu`).
            const actions = onEmailAction !== undefined && !m.draft && !leaving;
            const menuHere = menu?.id === m.id;
            const reactHere = picker?.id === m.id;
            const reacted = reactionsOn(m.id);
            const toggle = () =>
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(m.id)) next.delete(m.id);
                else next.add(m.id);
                return next;
              });
            return (
              <section
                key={m.id}
                data-message-id={m.id}
                data-outlined={keyboard.outlined === m.id || undefined}
                data-email-actions={actions || undefined}
                data-conversation-id={data.thread.id}
                // Keyboard focus follows the outline onto the card, so a
                // screen reader says whose email it is (useReaderKeyboard);
                // the ring shows it, not the browser's focus outline.
                tabIndex={-1}
                role="article"
                aria-label={emailCardLabel({
                  name,
                  date: formatFullDate(m.internalDate),
                  unread: m.unread,
                  draft: m.draft,
                  open: isOpen,
                  inTrash: m.trashed && !inTrashView,
                })}
                className={`rounded-[10px] outline-none ring-inset transition-colors duration-[120ms] ${
                  keyboard.outlined === m.id ? "ring-2 ring-accent/70" : "ring-1 ring-stroke"
                } ${isOpen ? "message-card email-sheet" : "message-card-collapsed"}`}
              >
                {/* The first line (avatar, name, date) is identical open or
                  closed, so nothing jumps; the snippet fades, and the
                  addresses and body slide in below. Hovered, the date gives
                  way to the email's own buttons (EmailButtons). */}
                <div
                  className="email-head relative flex items-start"
                  data-menu-open={menuHere || reactHere || undefined}
                  style={{ zoom }}
                  onContextMenu={
                    actions
                      ? (e) => {
                          e.preventDefault();
                          setEmailMenu({
                            id: m.id,
                            anchor: { x: e.clientX, y: e.clientY },
                          });
                        }
                      : undefined
                  }
                >
                  <button
                    type="button"
                    // Block, not the button default (inline), which left a
                    // descender gap under collapsed cards. Collapsed cards are
                    // tighter; the padding eases open with the message. Open, the
                    // bottom gap belongs under the addressing line below.
                    className={`block min-w-0 flex-1 pl-4 text-left transition-[padding] duration-200 ease-out motion-reduce:transition-none ${
                      isOpen ? "pt-3 pb-0" : "py-2"
                    } pr-4`}
                    onClick={toggle}
                    aria-expanded={isOpen}
                    {...{ [EMAIL_HEADER_ATTR]: "" }}
                  >
                    <div className="flex h-7 items-center gap-3">
                      <PersonInitial
                        name={name}
                        accountId={data.thread.accountId}
                        email={m.from.email}
                      />
                      {/* Resting the pointer here opens the sender's card;
                      a click still opens or closes the email, as the
                      header is its button. Details has them as buttons. */}
                      <span
                        className={`max-w-[60%] min-w-0 shrink-0 truncate ${m.unread ? "font-semibold" : "font-medium"}`}
                        {...personCard.trigger(m.from, `${m.id}-sender`)}
                      >
                        {name}
                      </span>
                      {m.draft && (
                        // As in Gmail: an unsent draft in the conversation.
                        <span className="shrink-0 text-xs font-medium text-danger">Draft</span>
                      )}
                      {m.trashed && !inTrashView && (
                        // Shown after its folded line was clicked.
                        <span className="shrink-0 text-xs text-content/50">In Trash</span>
                      )}
                      <span
                        aria-hidden={isOpen}
                        className={`min-w-0 flex-1 truncate text-content/50 transition-opacity duration-150 ${
                          isOpen ? "opacity-0" : "opacity-100"
                        }`}
                      >
                        {m.snippet}
                      </span>
                      {!isOpen && find.countIn(m.id) > 0 && (
                        <span className="shrink-0 rounded-full bg-[#ffe27a] px-2 py-px text-xs whitespace-nowrap text-[#1d1d20]">
                          {matchCount(find.countIn(m.id))}
                        </span>
                      )}
                      {actions ? (
                        <>
                          {/* Keeps the date's room in the line, given to
                            the buttons while they show; the date itself
                            sits over it, so it can fade where it was while
                            the buttons fade in (index.css, `.email-head`). */}
                          <span
                            aria-hidden
                            className="email-date-room invisible shrink-0 overflow-hidden text-xs whitespace-nowrap"
                          >
                            {formatListDate(m.internalDate)}
                          </span>
                          <span
                            className="email-date absolute right-4 pl-2 text-xs whitespace-nowrap text-content/45"
                            title={formatFullDate(m.internalDate)}
                          >
                            {formatListDate(m.internalDate)}
                          </span>
                        </>
                      ) : (
                        <span
                          className="shrink-0 pl-2 text-xs text-content/45"
                          title={formatFullDate(m.internalDate)}
                        >
                          {formatListDate(m.internalDate)}
                        </span>
                      )}
                    </div>
                  </button>
                  {actions && (
                    <EmailButtons
                      sender={name}
                      menuOpen={menuHere}
                      canReact={m.canReact}
                      reactOpen={reactHere}
                      onAction={(action) => onEmail(action, m.id)}
                      onReact={(button) =>
                        setReacting((open) =>
                          open?.id === m.id
                            ? null
                            : { id: m.id, anchor: anchorBelow(button), trigger: button },
                        )
                      }
                      onMore={(button) =>
                        setEmailMenu((open) =>
                          open?.id === m.id
                            ? null
                            : { id: m.id, anchor: anchorBelow(button), trigger: button },
                        )
                      }
                      // Over the header's right padding (all but 4px of it), so the
                      // snippet gives up only the buttons' own width.
                      className={`email-buttons -ml-3 h-7 box-content pr-3 ${isOpen ? "pt-3" : "pt-2"}`}
                    />
                  )}
                </div>
                {/* Who it went to, cut off to one line; Details shows
                  everyone in full (a sent email's long list couldn't
                  be read without widening the window). Outside the button
                  above, which a button can't hold. */}
                <Fold open={isOpen}>
                  <WithBcc message={m} asking={isOpen && detailed.has(m.id)}>
                    {(bcc) => (
                      <div className="px-4 pb-3 text-xs text-content/45" style={{ zoom }}>
                        <div className="flex items-baseline gap-2 pl-10">
                          <div className="min-w-0 flex-1 truncate">
                            {m.from.email} →{" "}
                            {recipientsLine(m, bcc, (a) => displayName(a, selfEmails))}
                          </div>
                          {actions && (
                            <UnsubscribeLink
                              threadId={data.thread.id}
                              message={m}
                              open={isOpen}
                              onUnsubscribe={() => onEmail("unsubscribe", m.id)}
                            />
                          )}
                          <button
                            type="button"
                            className="shrink-0 rounded px-1 text-content/55 hover:bg-selection hover:text-content"
                            aria-expanded={detailed.has(m.id)}
                            aria-controls={`details-${m.id}`}
                            onClick={() =>
                              setDetailed((prev) => {
                                const next = new Set(prev);
                                if (next.has(m.id)) next.delete(m.id);
                                else next.add(m.id);
                                return next;
                              })
                            }
                          >
                            Details
                          </button>
                        </div>
                        <Fold open={detailed.has(m.id)}>
                          <dl id={`details-${m.id}`} className="selectable space-y-1 pt-2 pl-10">
                            {detailLines(m, bcc).map((line) => (
                              <div key={line.label} className="flex gap-2">
                                <dt className="w-7 shrink-0 text-content/45">{line.label}</dt>
                                <dd className="min-w-0 break-words text-content/75">
                                  {line.people.map((p, i) => {
                                    const at = `${m.id}-${line.label}-${i}`;
                                    return (
                                      <span key={at}>
                                        {i > 0 && ", "}
                                        <button
                                          type="button"
                                          // Inline, so a long list wraps as text
                                          // does; its text can still be selected.
                                          className="inline cursor-default rounded-sm text-left break-words select-text hover:text-content hover:underline"
                                          aria-haspopup="menu"
                                          {...{ [PERSON_NAME_ATTR]: "" }}
                                          aria-expanded={personCard.isOpen(at)}
                                          {...personCard.trigger(p, at)}
                                          onClick={(e) =>
                                            personCard.openNow(p, e.currentTarget, at)
                                          }
                                        >
                                          {fullAddress(p)}
                                        </button>
                                      </span>
                                    );
                                  })}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </Fold>
                      </div>
                    )}
                  </WithBcc>
                </Fold>
                {/* Stays loaded after the first open, so closing animates too. */}
                <Fold open={isOpen}>
                  {opened.has(m.id) && (
                    <div className="px-4 pb-4">
                      <MessageFrame
                        messageId={m.id}
                        headersKnown={m.unsubscribe.state !== "unknown"}
                        readOnly={readOnly}
                        onReportSpam={
                          leaving
                            ? undefined
                            : () =>
                                onReportSpam
                                  ? onReportSpam(threadId)
                                  : act({ ids: [threadId], action: { kind: "spam", spam: true } })
                        }
                      />
                    </div>
                  )}
                </Fold>
                {/* On a closed email too, as the reaction can be what's new. */}
                {reacted.length > 0 && (
                  <div style={{ zoom }}>
                    <Reactions
                      reactions={reacted}
                      open={isOpen}
                      zoom={zoom}
                      nameOf={(a) => displayName(a, selfEmails)}
                      isMe={isMe}
                      onReact={actions && m.canReact ? (emoji) => react(m.id, emoji) : undefined}
                    />
                  </div>
                )}
              </section>
            );
          })}
        </div>
        {renderFooter?.(data)}
      </div>
      <EmailContextMenu />
      {menu && menuEmail && (
        <EmailMenu
          anchor={menu.anchor}
          trigger={menu.trigger}
          email={menuEmail}
          onAction={(action) => onEmail(action, menu.id)}
          onClose={() => setEmailMenu(null)}
        />
      )}
      {picker && (
        <ReactionPicker
          key={picker.id}
          anchor={picker.anchor}
          follow={() => reactAnchor(picker.id)}
          trigger={picker.trigger}
          onPick={(emoji) => react(picker.id, emoji)}
          onClose={() => setReacting(null)}
        />
      )}
      <PersonCard card={personCard} accountId={data.thread.accountId} actions={people} />
    </article>
  );
  return (
    <>
      {finding > 0 && (
        <FindBar
          find={find}
          run={finding}
          below={back !== undefined}
          onClose={() => {
            onFindClose?.();
            focusReader();
          }}
        />
      )}
      {article}
    </>
  );
}

/**
 * Scrolls the reader so the given email's card is at the top, and keeps it
 * there while what's above it finishes laying out (the summary arriving,
 * an expanded email measured), or it would land short. Stops as soon as
 * the reader is scrolled by hand. Given another email before that, it goes
 * to that one instead; after, it leaves the reader where it is.
 */
function useLandOn(messageId: MessageId | null) {
  const ref = useRef<HTMLElement>(null);
  const over = useRef(false);
  useEffect(() => {
    const scroller = ref.current;
    if (over.current) return;
    const card = scroller?.querySelector(`[data-message-id="${messageId}"]`);
    if (messageId === null || !scroller || !card) return;
    // A reply already holding it (back to a conversation being answered)
    // keeps the reader at its end (REPLY_HOLDS_ATTR).
    if (scroller.querySelector(`[${REPLY_HOLDS_ATTR}]`)) return;
    // Where the landing last left the reader, and the sizes then.
    let at = { top: 0, height: 0, view: 0 };
    const land = () => {
      scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      at = {
        top: scroller.scrollTop,
        height: scroller.scrollHeight,
        view: scroller.clientHeight,
      };
    };
    land();
    // Kept until no email is still loading (its text, or its frame's
    // first measure: EMAIL_LOADING_ATTR), and counted from the last time
    // the emails grew, not from opening: text or frames that arrived later
    // than that (a slow machine, a slow fetch) left the reader at the top
    // (found in CI). Once the last one is in, a full wait more, for growth
    // the resize observer reports after. So whether any is loading is
    // looked at as each wait starts too, not only as it ends: on a stalled
    // page the last one can finish just before that, its growth not
    // reported yet (likely what CI hit, 2026-12-30).
    let settled = 0;
    let loading = false;
    const isLoading = () => scroller.querySelector(`[${EMAIL_LOADING_ATTR}]`) !== null;
    const later = () => {
      loading = isLoading();
      window.clearTimeout(settled);
      settled = window.setTimeout(done, LANDING_SETTLE_MS);
    };
    const done = () => {
      if (loading || isLoading()) later();
      else end();
    };
    const growing = new ResizeObserver(() => {
      land();
      later();
    });
    // The wheel over an email's text goes to its frame, which runs no
    // scripts, so it shows here only as the reader scrolling: moved from
    // where the landing left it, with the pointer over an email and
    // nothing resized, it's a hand (as in ComposeForm). Any other move
    // lands again: an email briefly smaller (its frame put in) can pull
    // the reader to the top and be back to its height before this is
    // told, so the sizes alone can't tell a hand (found in CI).
    const onScroll = () => {
      if (Math.abs(scroller.scrollTop - at.top) <= 1) return;
      const resized = scroller.scrollHeight !== at.height || scroller.clientHeight !== at.view;
      const overEmail = scroller.querySelector("iframe:hover") !== null;
      if (overEmail && !resized) end();
      else land();
    };
    const byHand = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
    // Everything let go at once, whichever way the landing ends.
    const stop = () => {
      growing.disconnect();
      window.clearTimeout(settled);
      scroller.removeEventListener("scroll", onScroll);
      for (const type of byHand) window.removeEventListener(type, end, { capture: true });
      scroller.removeEventListener(REPLY_FOLLOW_EVENT, end);
      scroller.removeEventListener(READER_TAKEN_EVENT, end);
    };
    const end = () => {
      over.current = true;
      stop();
    };
    later();
    if (scroller.firstElementChild) growing.observe(scroller.firstElementChild);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    for (const type of byHand) window.addEventListener(type, end, { capture: true });
    // A reply opening (a resumed draft, with no hand input) keeps itself in
    // view from then on.
    scroller.addEventListener(REPLY_FOLLOW_EVENT, end);
    scroller.addEventListener(READER_TAKEN_EVENT, end);
    return stop;
  }, [messageId]);
  return ref;
}

/**
 * Keeps the element's height a whole number of pixels by adding the
 * missing fraction as padding at its top (where it can't be seen). Text
 * line heights make the reader's content end part-way through a pixel;
 * scrolled to the end, that sliver of the last card (its bottom edge) was
 * cut off, leaving it half a point off the list panel's bottom.
 */
function useWholePixelHeight() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The content box excludes the padding set here, so this never loops.
    const observer = new ResizeObserver(([entry]) => {
      const height = entry?.contentRect.height ?? 0;
      el.style.paddingTop = `${wholePixelSlack(height)}px`;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** Animates its content's height open and closed. */
/**
 * An email's Bcc, for its addressing line and Details: from the cache, or,
 * for one of your sent emails cached before the app kept Bcc, asked of
 * Gmail once its Details open (`asking`). `null` while it isn't known, or
 * when Gmail couldn't be asked (offline): then there's no Bcc line.
 */
function WithBcc({
  message,
  asking,
  children,
}: {
  message: MessageMeta;
  asking: boolean;
  children: (bcc: Address[] | null) => React.ReactNode;
}) {
  const asked = useMessageBcc(message.id, asking && message.bcc === null);
  return children(message.bcc ?? asked.data ?? null);
}

function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      }`}
      inert={!open}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * The way back to the list while the reader fills the window: pinned at the
 * top as the conversation scrolls under it, so it's always in reach, with a
 * target big enough to hit easily (owner).
 */
function BackBar({ back }: { back: ReaderBack }) {
  const ref = useRef<HTMLButtonElement>(null);
  // A new one replaces the last when the conversation changes (j/k) or
  // finishes loading; if focus went with the old one, it comes here.
  // Focus somewhere still shown (a reply being written) stays put.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active.closest("[inert]"))
      ref.current?.focus({ preventScroll: true });
  }, []);
  // Tinted only while the conversation scrolls under it (as the reply bar
  // at the bottom is); at the top it blends in (owner).
  const [marker, stuck] = useStuck("top");
  return (
    <>
      <div ref={marker} aria-hidden className="h-px" />
      <div className="reader-back -mt-px px-2 py-1" data-stuck={stuck || undefined}>
        <button
          ref={ref}
          type="button"
          onClick={back.onBack}
          aria-label={`Back to ${back.label}`}
          title={`Back to ${back.label} (Esc)`}
          data-reader-back
          className="flex min-h-8 items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-accent hover:bg-selection"
        >
          <BackIcon size={16} />
          {back.label}
        </button>
      </div>
    </>
  );
}
