import { useVirtualizer } from "@tanstack/react-virtual";
import { labelChipColors } from "../../accounts/model/labelColors";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  Label,
  LabelId,
  MailView,
  ThreadId,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import { rowLabels } from "../model/rowLabels";
import { rowName } from "../model/rowName";
import { AiIcon, AttachmentIcon, MutedIcon, ReplyIcon, StarIcon } from "../../../shared/ui/icons";
import {
  useAiStatus,
  useAppSettings,
  useContactPhotos,
  useIdentities,
} from "../../../shared/lib/queries";
import { listOwnAddresses } from "../../../shared/lib/ownAddresses";
import { rowPicture } from "../../../shared/lib/contactPhotos";
import { ContactPhoto, RoundPicture } from "../../../shared/ui/ContactPhoto";
import { useLineSummaries } from "../../ai/ui/lineSummaries";
import { CodePill } from "../../codes/ui/CodePill";
import { aiChoices, isReady } from "../../ai/model/providers";
import type { AccountIndex } from "../../accounts/model/accounts";
import { formatListDate, senderParts } from "../model/format";
import { rowNudge } from "../model/nudges";
import { swipeActions, swipePose } from "../model/swipe";
import { rowStep as listRowStep } from "../model/listPrefs";
import { listPrefs } from "./listPrefs";
import type { ThreadAction } from "../model/threadActions";
import { SwipeBack, SwipeButton } from "./SwipeLayers";
import type { OlderStatus } from "./useOlderMail";
import { useSwipe } from "./useSwipe";
import { useTextZoom } from "../../settings/ui/textSize";

/** Room before the row's text for the account ring and star (12px + gap). */
const ICON_COLUMN = 18;
/** The line under the last row while older mail loads (or failed to). */
const FOOTER_HEIGHT = 40;

/**
 * How far down each view was scrolled, by `selectionKey`, until the app
 * quits. Outside the component, which unmounts while a view is empty.
 */
const scrollPositions = new Map<string, number>();

type Props = {
  /** The accounts' user labels, for the chips on rows (`rowLabels`). */
  labels?: Label[];
  /** The label being viewed, if any: its chip is left off its rows. */
  viewingLabel?: LabelId | null;
  /**
   * Which view the list is for (`selectionKey`). Each view comes back
   * scrolled as far as it was left; one not seen yet starts at the top.
   */
  viewKey: string;
  /** The view itself: what a row says of its nudge depends on it. */
  view: MailView;
  /** `threads` are still the previous view's, until this one's arrive. */
  placeholder: boolean;
  threads: ThreadSummary[];
  accounts: AccountIndex;
  /** Show each row's account marker (views that mix accounts). */
  showAccount: boolean;
  selectedId: ThreadId | null;
  /** The row selected without being previewed: shaded like the open one. */
  cursorId: ThreadId | null;
  /** The row the keyboard last moved to, scrolled into view. */
  keepInView: ThreadId | null;
  /** Conversations picked with ⌘/⇧-click or `x`. */
  checked: ReadonlySet<ThreadId>;
  /** A click: open it, or with ⌘ toggle it, or with ⇧ pick a range. */
  onSelect: (id: ThreadId, how: "open" | "toggle" | "range") => void;
  /** A click on the empty area below the rows, as in Mail and Mimestream. */
  onClearSelection: () => void;
  /** Right-click on a row: its menu at the pointer. */
  onRowMenu: (id: ThreadId, at: { x: number; y: number }) => void;
  /** The row whose menu is open: outlined, as in Mail. */
  menuRowId: ThreadId | null;
  hasMore: boolean;
  loadMore: () => void;
  /** The first page, or the next cached page, is loading. */
  loading: boolean;
  /** Fetching older mail from Gmail past the end of the cache. */
  older: { status: OlderStatus; busy: boolean; retry: () => void; searching?: boolean };
  /** Shown when the view has no conversations. */
  empty: React.ReactNode;
  /** A two-finger swipe on a row did this (archive, trash, read…). */
  onSwipe: (id: ThreadId, action: ThreadAction) => void;
};

/** A row's element ID, for the list's `aria-activedescendant`. */
function rowDomId(id: ThreadId): string {
  return `conversation-row-${id}`;
}

/** No labels: one array for every render, not a new one each time. */
const NO_LABELS: Label[] = [];

export function ThreadList({
  labels = NO_LABELS,
  viewingLabel = null,
  viewKey,
  view,
  placeholder,
  threads,
  accounts,
  showAccount,
  selectedId,
  cursorId,
  keepInView,
  checked,
  onSelect,
  onClearSelection,
  onRowMenu,
  menuRowId,
  hasMore,
  loadMore,
  loading,
  older,
  empty,
  onSwipe,
}: Props) {
  const labelsById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The list element as state too, so the swipe's listeners attach once
  // it exists (it doesn't while the view is empty).
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  useEffect(() => {
    if (!listEl) return;
    // Rows sit 8px in from each side (mx-2).
    const observer = new ResizeObserver(() => setRowWidth(listEl.clientWidth - 16));
    observer.observe(listEl);
    return () => observer.disconnect();
  }, [listEl]);
  const { swipe, commit } = useSwipe(listEl, threads, onSwipe);
  const swipePrefs = listPrefs.use();
  const { previewLines, density } = swipePrefs;
  // Settings → Appearance → Text size: rows grow with their text, which
  // zooms inside them, so positions and swipes stay in whole rows.
  const zoom = useTextZoom();
  // Settings → List: density and preview lines set the row's height.
  const rowStep = Math.round(listRowStep(swipePrefs) * zoom);
  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowStep,
    overscan: 12,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [rowStep, virtualizer]);
  const items = virtualizer.getVirtualItems();
  // Settings → AI: a one-line summary in place of the email's first words,
  // for the rows on screen (written in the background as they come into view).
  const listProvider = aiChoices(useAppSettings().data).listSummaries;
  const aiStatus = useAiStatus().data;
  const summarize = listProvider !== null && isReady(aiStatus, listProvider);
  const onScreen = items.flatMap((i) => (threads[i.index] ? [threads[i.index]!.id] : []));
  const lines = useLineSummaries(onScreen, summarize && !placeholder);
  const { data: photos } = useContactPhotos();
  const { data: identities } = useIdentities();
  const accountList = useMemo(() => [...accounts.values()], [accounts]);
  const ownOf = useMemo(() => listOwnAddresses(accountList, identities), [accountList, identities]);

  // Fetch the next page when the user nears the end.
  const lastIndex = items.at(-1)?.index ?? 0;
  const busy = loading || older.busy;
  useEffect(() => {
    if (hasMore && !busy && lastIndex >= threads.length - 20) loadMore();
  }, [hasMore, busy, lastIndex, threads.length, loadMore]);
  const footer = older.status !== "idle";

  // Every view's list is drawn in this one scroll area, so without this a
  // new view opened scrolled down as far as the last one was. Once the new
  // view's own rows are in (not the previous view's, standing in), it goes
  // to where that view was left; before paint, so nothing jumps.
  const shownKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (placeholder || shownKey.current === viewKey) return;
    shownKey.current = viewKey;
    virtualizer.scrollToOffset(scrollPositions.get(viewKey) ?? 0);
  }, [viewKey, placeholder, virtualizer]);

  // Keep the keyboard's row visible (the selection, or a range's end).
  useEffect(() => {
    const index = threads.findIndex((t) => t.id === keepInView);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [keepInView, threads, virtualizer]);

  // Screen readers: the list keeps focus while the keyboard moves the
  // selection, so it points at the keyboard's row for them to read. Only a
  // row that is drawn (the list draws the rows on screen); the one moved to
  // is scrolled into view, and the next render points at it. Not while the
  // previous view's rows stand in for this one's.
  const activeRow =
    !placeholder && keepInView !== null && items.some((i) => threads[i.index]?.id === keepInView)
      ? rowDomId(keepInView)
      : undefined;
  // How many rows there are, for "3 of 50"; unknown while more pages remain.
  const setSize = hasMore ? -1 : threads.length;

  // Nothing yet, but Gmail is being asked (or failed): show that line
  // rather than "nothing here".
  if (!loading && threads.length === 0 && !footer) return empty;

  return (
    <div
      ref={(el) => {
        scrollRef.current = el;
        setListEl(el);
      }}
      role="listbox"
      // Focusable from code only (not a Tab stop): going back from a
      // conversation that filled the window returns focus here.
      tabIndex={-1}
      // Only a click on the list's own background (below the last row)
      // clears the selection; the gaps between rows belong to the rows'
      // container, so a slightly-off click there doesn't close the reader.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClearSelection();
      }}
      aria-label="Conversations"
      aria-activedescendant={activeRow}
      // Rows picked with ⌘-click or `x` are selected along with the open one.
      aria-multiselectable={checked.size > 0 || undefined}
      // Busy while it still shows the previous view, until its own rows come.
      aria-busy={placeholder || undefined}
      onScroll={(e) => {
        if (shownKey.current !== null)
          scrollPositions.set(shownKey.current, e.currentTarget.scrollTop);
      }}
      className="flex-1 overflow-x-hidden overflow-y-auto"
    >
      <div
        style={{
          height: virtualizer.getTotalSize() + (footer ? FOOTER_HEIGHT : 0),
          position: "relative",
        }}
      >
        {items.map((item) => {
          const t = threads[item.index]!;
          const selected = t.id === selectedId;
          const picked = checked.has(t.id);
          const account = showAccount ? accounts.get(t.accountId) : undefined;
          const swiped = swipe?.id === t.id ? swipe : null;
          const raw = swiped ? swipePose(swiped.d) : null;
          // Settling open (the spring overshoots a little) or resting
          // there, the ring stays empty: it only fills under the fingers.
          const pose =
            raw && swiped && (swiped.mode === "settle" || swiped.mode === "open")
              ? { ...raw, ring: 0, armed: false }
              : raw;
          // Pulled the other way past closed: the row moves, no button.
          const bare = swiped?.bare === true;
          const swipeAction = swiped && !bare ? swipeActions(t, swipePrefs)[swiped.side] : null;
          const rowHeight = rowStep - 4;
          // Sliding out, or out and waiting for the list to drop it.
          const out = swiped?.mode === "out" || swiped?.mode === "gone";
          const back = swiped?.mode === "back";
          const chips = rowLabels(t.labelIds, labelsById, viewingLabel);
          const self = ownOf(t.accountId);
          const senders = senderParts(t.senders, self);
          const picture = rowPicture(t.senders, self, accountList, identities, t.accountId, photos);
          // An empty summary shows the email's first words instead.
          const summary = (summarize && lines.get(t.id)) || undefined;
          const nudge = rowNudge(t, view);
          const date = nudge.date ?? formatListDate(t.lastMessageAt);
          return (
            <Fragment key={t.id}>
              {swiped && pose && !bare && !back && (
                <div
                  className="pointer-events-none absolute inset-x-0 mx-2"
                  style={{
                    top: item.start,
                    height: rowHeight,
                    opacity: out ? 0 : 1,
                    transition: out ? "opacity 140ms ease-in" : undefined,
                  }}
                >
                  <SwipeBack
                    pose={out ? { ...pose, shift: pose.shift + rowWidth } : pose}
                    side={swiped.side}
                    width={rowWidth}
                    height={rowHeight}
                    selected={selected || picked}
                  />
                </div>
              )}
              <div
                data-thread-id={t.id}
                id={rowDomId(t.id)}
                role="option"
                aria-selected={selected || picked}
                aria-setsize={setSize}
                aria-posinset={item.index + 1}
                aria-label={rowName({
                  unread: t.unread,
                  starred: t.starred,
                  muted: t.muted,
                  senders: senders.map((p) => p.text),
                  subject: t.subject,
                  needsReply: nudge.mark,
                  date,
                  messageCount: t.messageCount,
                  hasAttachments: t.hasAttachments,
                  labels: { shown: chips.shown.map((l) => l.name), more: chips.more },
                  signInCode: t.signInCode,
                  account: account?.email ?? null,
                  preview: previewLines > 0 ? (summary ?? t.snippet) : null,
                })}
                onClick={(e) =>
                  onSelect(t.id, e.metaKey || e.ctrlKey ? "toggle" : e.shiftKey ? "range" : "open")
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  onRowMenu(t.id, { x: e.clientX, y: e.clientY });
                }}
                // ⇧-click shouldn't also select the rows' text.
                onMouseDown={(e) => {
                  if (e.shiftKey) e.preventDefault();
                }}
                // pl-6 leaves a fixed gutter for the unread dot, so senders,
                // subjects and snippets line up whether a row is read or not.
                // thread-row: rows glide into place when one leaves or
                // arrives (index.css); swipe-out / swipe-back animate a swipe.
                className={`thread-row absolute inset-x-0 mx-2 flex flex-col justify-center gap-0.5 rounded-lg pr-3 pl-6 ${
                  out ? "swipe-out" : back ? "swipe-back" : ""
                } ${
                  // While swiped, the plate behind is drawn by SwipeBack.
                  swiped && !bare
                    ? ""
                    : picked
                      ? "bg-accent/18 ring-1 ring-accent/35 ring-inset"
                      : selected || t.id === cursorId
                        ? "bg-selection-strong"
                        : "hover:bg-selection-subtle"
                } ${
                  // The row a right-click menu is open for, without opening it.
                  t.id === menuRowId ? "outline-2 -outline-offset-2 outline-accent/60" : ""
                }`}
                style={{
                  top: item.start,
                  height: rowHeight,
                  transform: pose
                    ? `translateX(${(swiped?.side === "left" ? -1 : 1) * (pose.shift + (out ? rowWidth : 0))}px)`
                    : undefined,
                  opacity: out ? 0 : undefined,
                }}
              >
                {/* Sender, subject and snippet all start after a fixed icon
                  column (ICON_COLUMN): the account ring sits in it on the
                  first line and the star under it on the second, so icons
                  line up with icons and text with text on every row. */}
                <div
                  className={`flex min-w-0 flex-col ${density === "compact" ? "" : "gap-0.5"}`}
                  style={{ zoom }}
                >
                  <div
                    className="relative flex items-center gap-2"
                    style={{ paddingLeft: ICON_COLUMN }}
                  >
                    {t.unread && (
                      <span
                        className="absolute top-1/2 -left-3.5 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-accent"
                        aria-label="Unread"
                      />
                    )}
                    {account && (
                      // The account as a hollow ring in a softened account
                      // colour: hollow, so it can't be mistaken for the solid
                      // unread dot beside it, whatever the account's colour.
                      <span
                        className="absolute top-1/2 left-0.5 h-2 w-2 -translate-y-1/2 rounded-full"
                        style={{
                          border: `1.5px solid color-mix(in srgb, ${account.color} 75%, transparent)`,
                        }}
                        title={account.email}
                        aria-label={account.email}
                      />
                    )}
                    {/* The first other person's photo, only when they have
                    one: rows without a picture keep their names where they
                    were. Your own picture when only you wrote. */}
                    {picture?.kind === "contact" && (
                      <ContactPhoto id={picture.id} className="h-4 w-4" />
                    )}
                    {picture?.kind === "own" && (
                      <RoundPicture key={picture.src} src={picture.src} className="h-4 w-4" />
                    )}
                    {/* As in Gmail: people with unread mail in bold, the rest
                    plain, then the message count in grey. */}
                    <span className="truncate">
                      {senders.map((part, i) => (
                        <span key={part.key}>
                          {i > 0 && (
                            <span className="text-content/60">
                              {part.text === "…" ? " " : ", "}
                            </span>
                          )}
                          <span
                            className={
                              part.unread
                                ? "font-semibold text-content"
                                : "font-medium text-content/75"
                            }
                          >
                            {part.text}
                          </span>
                          {part.text === "…" && " "}
                        </span>
                      ))}
                      {t.messageCount > 1 && (
                        <span className="ml-1.5 text-xs font-normal text-content/45">
                          {t.messageCount}
                        </span>
                      )}
                    </span>
                    {t.muted && (
                      // In place of the mute label's chip: what the label
                      // means, by the date (`mail_core::mute`).
                      <MutedIcon
                        size={12}
                        strokeWidth={2}
                        className="ml-auto shrink-0 text-content/40"
                        aria-label="Muted"
                      />
                    )}
                    <span
                      className={`${t.muted ? "" : "ml-auto "}shrink-0 text-xs text-content/40`}
                    >
                      {date}
                    </span>
                  </div>
                  <div
                    // Not `truncate` here: its clipping would hide the paperclip
                    // in the gutter; the subject truncates itself.
                    className={`relative flex min-w-0 items-center ${t.unread ? "font-semibold text-content" : "font-medium text-content/70"}`}
                    style={{ paddingLeft: ICON_COLUMN }}
                  >
                    {t.hasAttachments && (
                      // In the gutter under the unread dot, centred on the same
                      // line, so it never pushes the subject around.
                      <AttachmentIcon
                        size={11}
                        strokeWidth={2}
                        className="absolute top-1/2 -left-4 -translate-y-1/2 text-content/35"
                        aria-label="Has attachments"
                      />
                    )}
                    {t.starred && (
                      <StarIcon
                        size={12}
                        strokeWidth={2}
                        className="absolute top-1/2 left-0 -translate-y-1/2 text-warn"
                        aria-label="Starred"
                      />
                    )}
                    <span className="truncate">{t.subject || "(no subject)"}</span>
                    {t.signInCode && <CodePill code={t.signInCode} />}
                    <RowLabels {...chips} />
                    {nudge.mark && (
                      <span
                        data-needs-reply
                        className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-xs font-normal text-content/45"
                      >
                        <ReplyIcon size={11} strokeWidth={2} aria-hidden />
                        Needs reply
                      </span>
                    )}
                  </div>
                  {previewLines > 0 && (
                    <div
                      className={`relative text-xs font-medium text-content/40 ${previewLines === 2 ? "line-clamp-2" : "truncate"}`}
                      style={{ paddingLeft: ICON_COLUMN }}
                    >
                      {summary ? (
                        // Hovering shows the email's own first words. The
                        // sparkle sits in the icon column, under the star.
                        <span title={t.snippet}>
                          <AiIcon
                            size={10}
                            strokeWidth={2}
                            className="absolute top-1/2 left-px -translate-y-1/2 text-accent/70"
                            aria-label="Summary"
                          />
                          {summary}
                        </span>
                      ) : (
                        t.snippet
                      )}
                    </div>
                  )}
                </div>
              </div>
              {swiped && pose && swipeAction && !out && !back && (
                <div
                  className="pointer-events-none absolute inset-x-0 mx-2"
                  style={{ top: item.start, height: rowHeight }}
                >
                  <SwipeButton
                    pose={pose}
                    side={swiped.side}
                    height={rowHeight}
                    action={swipeAction}
                    open={swiped.mode === "open"}
                    onCommit={commit}
                  />
                </div>
              )}
            </Fragment>
          );
        })}
        {footer && (
          <div
            className="absolute inset-x-0 flex items-center justify-center gap-1.5 text-xs text-content/45"
            style={{ top: virtualizer.getTotalSize(), height: FOOTER_HEIGHT }}
          >
            {older.status === "loading" ? (
              older.searching ? (
                "Searching Gmail…"
              ) : (
                "Loading older mail…"
              )
            ) : (
              <>
                {older.searching ? "Couldn’t search Gmail." : "Couldn’t load older mail."}
                <button
                  type="button"
                  className="underline hover:text-content"
                  onClick={older.retry}
                >
                  Try again
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A row's label chips, after its subject: each in its Gmail color (a label
 * with none is a plain gray chip), then "+N" for the rest. They keep their
 * size; the subject shortens first.
 */
function RowLabels({ shown, more }: { shown: Label[]; more: number }) {
  if (shown.length === 0) return null;
  return (
    <span className="ml-1.5 flex shrink-0 items-center gap-1 text-[11px] leading-[17px] font-normal">
      {shown.map((l) => (
        <span
          key={l.id}
          className="max-w-28 truncate rounded px-1.5"
          title={l.name}
          style={
            labelChipColors(l) ?? {
              background: "var(--color-selection)",
              color: "inherit",
              opacity: 0.8,
            }
          }
        >
          {l.name}
        </span>
      ))}
      {more > 0 && <span className="text-content/45">+{more}</span>}
    </span>
  );
}
