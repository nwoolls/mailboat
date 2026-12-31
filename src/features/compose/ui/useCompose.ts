import { useQueryClient } from "@tanstack/react-query";
import { forgetChat } from "../../ai/ui/AssistantPanel";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { commands } from "../../../platform/tauri/bindings";
import type {
  Account,
  AccountId,
  Address,
  DraftId,
  KeptDraftId,
  Mailto,
  MessageId,
  ReplySource,
  Template,
  ThreadId,
} from "../../../platform/tauri/bindings";
import { IpcError, unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { dismissToast, showToast, toastUp } from "../../../shared/lib/toast";
import * as S from "../model/composeState";
import type { Size, Spot } from "../model/snap";
import {
  htmlToText,
  type ComposeKind,
  type Draft,
  hasChanges,
  newDraft,
  replyDraft,
  resumedDraft,
  sendAgainDraft,
  switchedKind,
  preferredIdentity,
  toOutgoing,
  withIdentity,
  withSelection,
} from "../model/draft";
import { draftRefs, lostFiles, readKept, writeKept } from "../model/keptDraft";
import { replyTarget } from "../model/replyTarget";
import { selectedInMessage } from "../../reader/ui/MessageFrame";
import { draftFromMailto } from "../model/mailto";
import { composingPrefs } from "./composingPrefs";
import { shrinkToTab } from "./cardMotion";

/**
 * Drafts on screen, shared app-wide (the toolbar, keys and the reader all
 * open them), like the toast.
 */
let state: S.ComposeState = S.EMPTY;
const listeners = new Set<() => void>();
function set(next: S.ComposeState) {
  state = next;
  for (const l of listeners) l();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useComposeState(): S.ComposeState {
  return useSyncExternalStore(subscribe, () => state);
}

/**
 * A reply already open in this conversation that `openReply` keeps rather
 * than replacing (popped out, or written in): opening a reply there shows
 * it, so it says which email the reply answers.
 */
export function replyKeptIn(threadId: ThreadId): S.ComposeEntry | undefined {
  const popped = S.poppedReplyIn(state, threadId);
  if (popped) return popped;
  const existing = S.replyIn(state, threadId);
  return existing && hasChanges(existing.draft) ? existing : undefined;
}

/**
 * The latest reply asked for in each conversation. Each waits on Gmail,
 * so an earlier one can finish last; only the latest opens, or it would
 * replace the newer reply (untouched, so replaceable) with the older.
 */
const replyAsked = new Map<ThreadId, number>();

/**
 * Where the card rests (lower right at first). Shared, so the next new
 * message opens where the last one was left, and the tabs keep clear.
 */
let spot: Spot = "bottom-right";
export function useCardSpot(): Spot {
  return useSyncExternalStore(subscribe, () => spot);
}
export function setCardSpot(next: Spot) {
  spot = next;
  for (const l of listeners) l();
}

/** The window's size, kept current on resize. */
export function useViewport(): Size {
  const [size, setSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

/** Changes to drafts so far, to tell whether any came while others saved. */
let edits = 0;

export function updateDraft(id: number, change: (d: Draft) => Draft) {
  edits += 1;
  set(S.updateDraft(state, id, change));
  const entry = S.entryById(state, id);
  if (entry && hasChanges(entry.draft)) scheduleSave(id);
}

/**
 * Saving to Gmail's Drafts as you write: once typing pauses for a moment,
 * the draft is created (first time) or replaced. Saves of one draft never
 * overlap, so it can't be created twice; a save that finishes after the
 * draft was discarded deletes what it made.
 */
const SAVE_DELAY_MS = 2500;

/**
 * Draft messages that were reopened and then closed, sent or discarded
 * this session. A conversation opens its draft reply automatically, but
 * not one of these: the cached copy lingers until the next sync.
 */
const finishedDrafts = new Set<MessageId>();

export function draftFinished(message: MessageId): boolean {
  return finishedDrafts.has(message);
}

/**
 * Those of them that were only closed, so they're still in Drafts: Reply
 * goes on with one, rather than starting a second.
 */
const keptDrafts = new Set<MessageId>();

function finish(entry: S.ComposeEntry | undefined) {
  const from = entry?.draft.resumedFrom;
  if (from == null) return;
  finishedDrafts.add(from);
  keptDrafts.delete(from);
}

function stillInDrafts(entry: S.ComposeEntry | undefined) {
  if (entry?.draft.resumedFrom != null) keptDrafts.add(entry.draft.resumedFrom);
}

/**
 * Messages being sent, Undo's wait included. Their saved draft can still be
 * in the conversation: opened from there, the same message could be sent
 * twice. Only until they're sent, as a later draft can get the same ID.
 */
type Leaving = { savedId: () => DraftId | null; saving: Promise<Saved>; back: boolean };
const leaving = new Set<Leaving>();

/** How a save went: in Gmail, kept on this computer (`keep`), or neither. */
type Saved = "gmail" | "kept" | "failed";
type SaveSlot = {
  timer?: number;
  running?: Promise<Saved>;
  /** The draft as it was closed: saving carries on after the card is gone. */
  closed?: S.ComposeEntry;
  discarded?: boolean;
  /** The latest saved draft ID, kept here too in case the entry closed meanwhile. */
  savedId?: DraftId;
};
const saves = new Map<number, SaveSlot>();

function slot(id: number): SaveSlot {
  let s = saves.get(id);
  if (!s) saves.set(id, (s = {}));
  return s;
}

function scheduleSave(id: number) {
  const s = slot(id);
  window.clearTimeout(s.timer);
  s.timer = window.setTimeout(() => void saveNow(id), SAVE_DELAY_MS);
}

/**
 * The accounts for which Google refused this copy of the app at the last
 * try (`client_retired`), so nothing of theirs reaches Gmail until it's
 * updated: a save that then fails for any reason (no connection, say) is
 * kept here too. Another account's access can go on for up to an hour.
 */
const retired = new Set<AccountId>();

/** Where each message kept on this computer is, by draft ID. */
const kept = new Map<number, KeptDraftId>();

/** Keeps a message on this computer, over its earlier copy there. */
async function keep(entry: S.ComposeEntry, savedId: DraftId | null): Promise<"kept" | "failed"> {
  const { minimized, maybeSent } = entry;
  const draft = { ...entry.draft, savedId };
  try {
    kept.set(
      draft.id,
      await unwrap(
        commands.keptDraftSave(
          kept.get(draft.id) ?? null,
          draft.accountId,
          writeKept({ draft, minimized, maybeSent }),
          draftRefs(draft),
        ),
      ),
    );
    return "kept";
  } catch {
    return "failed";
  }
}

/**
 * Gmail has it, or it was sent or discarded: no copy stays here. If it
 * can't be deleted, the next save tries again.
 */
async function dropKept(id: number) {
  const keptId = kept.get(id);
  if (keptId === undefined) return;
  try {
    await unwrap(commands.keptDraftDelete(keptId));
    // Unless it was kept anew meanwhile.
    if (kept.get(id) === keptId) kept.delete(id);
  } catch {
    // Left behind, it only opens again at the next start.
  }
}

/**
 * Saves of closed messages and sends still going on, Undo's wait included.
 * They aren't on screen, so installing an update waits for them here.
 */
const unfinished = new Set<Promise<void>>();

export function track(work: Promise<void>) {
  unfinished.add(work);
  void work.finally(() => unfinished.delete(work));
}

let restored = false;

/**
 * Opens the messages kept on this computer again, once per start, and
 * saves them to Gmail, which an updated copy can do again.
 */
export async function restoreKeptDrafts() {
  if (restored) return;
  restored = true;
  const rows = await unwrap(commands.keptDraftsList()).catch(() => []);
  const found = rows.flatMap((row) => {
    const read = readKept(row.draft, row.refs);
    if (!read) return [];
    kept.set(read.draft.id, row.id);
    return [{ ...read, error: lostFiles(row.draft, read) }];
  });
  if (found.length === 0) return;
  set(S.restoreKept(state, found));
  for (const { draft } of found) void saveNow(draft.id);
}

/**
 * Saves now (after any save already running), resolving to how it went.
 * Works for a draft whose card has closed, from `closed`.
 */
async function saveNow(id: number): Promise<Saved> {
  const s = slot(id);
  window.clearTimeout(s.timer);
  if (s.running) {
    // One save at a time: wait, then save the latest content.
    await s.running;
    return saveNow(id);
  }
  const entry = S.entryById(state, id) ?? s.closed;
  if (!entry || !hasChanges(entry.draft)) return "gmail";
  // A message kept here still is while its next save is on its way.
  if (entry.save !== "kept") set(S.setSaved(state, id, "saving"));
  const savedId = s.savedId ?? entry.draft.savedId;
  const { accountId } = entry.draft;
  s.running = unwrap(
    commands.draftSave(
      savedId,
      toOutgoing(entry.draft, composingPrefs.get().style),
      entry.maybeSent,
    ),
  )
    .then(async (saved): Promise<Saved> => {
      retired.delete(accountId);
      s.savedId = saved;
      await dropKept(id);
      if (s.discarded) {
        // The delete sent when it was discarded may have been for a draft
        // this save replaced.
        track(unwrap(commands.draftDelete(saved)).then(() => {}, couldNotDelete));
        return "gmail";
      }
      set(S.setSaved(state, id, "saved", saved));
      return "gmail";
    })
    .catch(async (e: unknown) => {
      if (isRetired(e)) retired.add(accountId);
      const update = retired.has(accountId);
      // A copy here stays current whatever the reason, such as no connection
      // right after the update; "kept" alone asks for an update.
      const copied =
        !s.discarded && (update || kept.has(id)) ? await keep(entry, savedId) : "failed";
      const how = update ? copied : "failed";
      // Discarded while it was being kept.
      if (s.discarded) await dropKept(id);
      else set(S.setSaved(state, id, how));
      return how;
    })
    .finally(() => {
      s.running = undefined;
    });
  return s.running;
}

/** Google no longer accepts this copy of the app (`CoreError::ClientRetired`). */
function isRetired(e: unknown): boolean {
  return e instanceof IpcError && e.kind === "client_retired";
}

/**
 * Saves every open draft (new messages and replies) now, for before the app
 * restarts to update: what was typed since the last save would be lost. Says
 * whether each is safe, in Gmail or kept on this computer. Messages just
 * closed or being sent finish first; one that fails is open again by then.
 * Whatever is written, closed or sent meanwhile is saved or waited for too.
 * With `account`, only the drafts written from it.
 */
export async function saveOpenDrafts(account?: AccountId): Promise<boolean> {
  takeTypedAddress();
  if (unfinished.size > 0) {
    await Promise.all(unfinished);
    return saveOpenDrafts(account);
  }
  const before = edits;
  const open = openDrafts(account).filter((e) => hasChanges(e.draft));
  const results = await Promise.all(open.map((e) => saveNow(e.draft.id)));
  if (results.includes("failed")) return false;
  takeTypedAddress();
  return edits === before && unfinished.size === 0 ? true : saveOpenDrafts(account);
}

function openDrafts(account?: AccountId): S.ComposeEntry[] {
  return [...state.cards, ...state.replies].filter(
    (e) => account === undefined || e.draft.accountId === account,
  );
}

/**
 * What's being written from an account and is in Gmail's Drafts, right after
 * `saveOpenDrafts`. One kept on this computer instead isn't.
 */
export function savedDrafts(account: AccountId): Draft[] {
  return openDrafts(account)
    .filter((e) => e.save !== "kept")
    .map((e) => e.draft);
}

/**
 * Closes those of an account just turned off: they show in Drafts again with
 * the account. One written in since it was saved stays open.
 */
export function closeSavedDrafts(drafts: Draft[]) {
  for (const draft of drafts) {
    const entry = S.entryById(state, draft.id);
    if (entry?.draft !== draft) continue;
    window.clearTimeout(slot(draft.id).timer);
    finish(entry);
    set(S.close(state, draft.id));
    forgetChat(draft.id);
    saves.delete(draft.id);
  }
}

/**
 * An address still being typed in To, Cc or Bcc isn't in the draft until
 * its box is left, so this leaves it and comes back (or the next keys would
 * be the app's shortcuts).
 */
function takeTypedAddress() {
  const box = document.activeElement;
  if (!(box instanceof HTMLInputElement) || !box.value.trim()) return;
  if (!box.closest("[data-address-line]")) return;
  box.blur();
  box.focus();
}

/**
 * Closes a new message at once, keeping it in Gmail's Drafts: it saves in
 * the background. If that fails the card comes back with the error, so
 * nothing written is lost.
 */
export function closeKeepingDraft(id: number) {
  const entry = S.entryById(state, id);
  if (!entry || !hasChanges(entry.draft)) {
    // Nothing new to save. Just close: a reopened draft stays in Drafts
    // as it was (only Discard deletes), and an empty new one never saved.
    finish(entry);
    stillInDrafts(entry);
    set(S.close(state, id));
    forgetChat(id);
    saves.delete(id);
    return;
  }
  const s = slot(id);
  s.closed = entry;
  finish(entry);
  set(S.close(state, id));
  forgetChat(id);
  const saving = saveNow(id).then((how) => {
    saves.delete(id);
    if (how === "gmail") {
      stillInDrafts(entry);
      showToast({ message: "Saved to Drafts" });
    } else {
      const savedId = s.savedId ?? entry.draft.savedId;
      set(
        S.reopen(
          state,
          { ...entry, draft: { ...entry.draft, savedId }, save: how },
          // Kept here, the note above the message says so.
          how === "kept" ? null : "Couldn’t save the draft. Try again, or send it.",
        ),
      );
    }
  });
  track(saving);
}

/**
 * How reopening a draft went: opened, gone (Gmail no longer had that copy
 * and the conversation was read again, or it's being sent; nothing to tell
 * the person), or
 * failed (an error was shown).
 */
export type ResumeOutcome = "opened" | "gone" | "failed";

/** Opens a saved draft (from its conversation) for editing. */
export async function resumeDraft(messageId: MessageId): Promise<ResumeOutcome> {
  const leavingBefore = [...leaving];
  try {
    const opened = await unwrap(commands.draftOpen(messageId));
    // Its own signature is told apart from one it only ends with; without
    // the list, none is (it stays in the text, under the image rule).
    const identities = await unwrap(commands.identitiesList()).catch(() => []);
    // Being sent, or sent while this was opening. A save still going on
    // says which draft it is.
    const sending = [...leavingBefore, ...leaving];
    await Promise.all(sending.map((l) => l.saving));
    if (sending.some((l) => !l.back && l.savedId() === opened.draft)) {
      finishedDrafts.add(messageId);
      return "gone";
    }
    // After the last wait, so opening it twice at once still opens one.
    const already = [...state.cards, ...state.replies].find(
      (e) => e.draft.savedId === opened.draft,
    );
    if (already) {
      set(
        state.cards.includes(already)
          ? S.expand(state, already.draft.id)
          : S.focus(state, already.draft.id),
      );
      return "opened";
    }
    // The message that opened: the current copy when Gmail had replaced
    // the one asked for.
    const draft = resumedDraft(opened, opened.message, identities);
    const { maybeSent } = opened;
    set(
      draft.kind === "new"
        ? S.openCard(state, draft, maybeSent)
        : S.openReply(state, draft, maybeSent),
    );
    return "opened";
  } catch (e) {
    // Not offered again this session (it may be gone from Gmail).
    finishedDrafts.add(messageId);
    // Gmail no longer had this copy and Rust couldn't tell which draft
    // replaced it (or the draft was deleted): the copy left the cache and
    // the conversation refreshes, offering the current copy if there is
    // one. Nothing failed that the person needs to hear about.
    if (e instanceof IpcError && e.kind === "not_found") return "gone";
    showToast({
      tone: "error",
      message: `Couldn’t open the draft: ${e instanceof Error ? e.message : String(e)}`,
    });
    return "failed";
  }
}

/** Opens a conversation that's only a draft straight into the composer. */
export async function resumeThreadDraft(threadId: ThreadId) {
  const newest = async () =>
    (await unwrap(commands.threadGet(threadId))).messages.findLast((m) => m.draft);
  let draft;
  try {
    draft = await newest();
  } catch (e) {
    showToast({
      tone: "error",
      message: `Couldn’t open the draft: ${e instanceof Error ? e.message : String(e)}`,
    });
    return;
  }
  // Only a copy Gmail had replaced is tried again (a failure was already
  // shown), once, with what the conversation holds now if that's a
  // different message: no reader is shown to offer it. The conversation
  // may be gone with the draft, which is no error.
  if (!draft || (await resumeDraft(draft.id)) !== "gone") return;
  const next = await newest().catch(() => undefined);
  if (next && next.id !== draft.id) await resumeDraft(next.id);
}

/** Moves an inline reply into the floating card. */
export function popOutReply(id: number) {
  set(S.popOut(state, id));
}

export function minimizeCard(id: number) {
  if (typeof document !== "undefined") shrinkToTab(id);
  set(S.minimize(state, id));
}

/** Minimises the floating card, if one is open (e.g. Settings opened). */
export function minimizeOpenCard() {
  const open = S.openCardEntry(state);
  if (open) minimizeCard(open.draft.id);
}

export function expandCard(id: number) {
  set(S.expand(state, id));
}

/** Discards a draft: closes it and deletes its saved copy from Gmail. */
export function closeDraft(id: number) {
  const entry = S.entryById(state, id);
  const s = slot(id);
  window.clearTimeout(s.timer);
  s.discarded = true;
  // After a save going on, which could still keep it.
  track(Promise.resolve(s.running).then(() => dropKept(id)));
  set(S.close(state, id));
  forgetChat(id);
  finish(entry);
  const savedId = entry?.draft.savedId;
  const from = entry?.draft.resumedFrom;
  // A reopened draft is discarded by its message, which also takes it out
  // of the conversation and the Drafts list at once.
  const deleting =
    savedId !== null && savedId !== undefined ? unwrap(commands.draftDelete(savedId)) : null;
  const discarding =
    from != null
      ? (deleting ?? Promise.resolve()).then(() => unwrap(commands.draftDiscard(from)))
      : deleting;
  discarding?.catch(couldNotDelete);
  if (!s.running) saves.delete(id);
}

function couldNotDelete(e: unknown) {
  showToast({
    tone: "error",
    message: `Couldn’t delete the draft from Gmail: ${e instanceof Error ? e.message : String(e)}`,
  });
}

/** What Send and archive does with the conversation as sending goes on. */
export type AfterSend = {
  /** Sent: archives it and says how that went, in place of the toast that
   *  said "Sending…". An update waits for this. */
  sent: (sending: number) => Promise<void>;
  /** Not sent after all: the conversation comes back. */
  undone: () => void;
  failed: () => void;
  /** Shows the conversation, where a reply that failed is open again. */
  open: () => void;
};

/** How long "Sending…" stays once the message is on its way, if nothing is heard. */
const SENDING_MS = 20_000;

/** Opens, replies and sends. Needs the accounts to know each one's address. */
export function useComposeActions(accounts: Account[]) {
  const qc = useQueryClient();
  const identities = useCallback(
    () =>
      qc.fetchQuery({
        queryKey: keys.identities,
        queryFn: () => unwrap(commands.identitiesList()),
      }),
    [qc],
  );
  const emailOf = useCallback(
    (id: AccountId) => accounts.find((a) => a.id === id)?.email ?? "",
    [accounts],
  );

  /**
   * A blank new message: from the address chosen in Settings → Composing,
   * if any, else from `accountId` (the one being viewed).
   */
  const blankDraft = useCallback(
    async (accountId: AccountId) => {
      const list = await identities();
      const chosen = preferredIdentity(list, composingPrefs.get().defaultFrom);
      if (!chosen) return newDraft(list, accountId, emailOf(accountId));
      const account = chosen.accountId;
      return withIdentity(newDraft(list, account, emailOf(account)), chosen);
    },
    [identities, emailOf],
  );

  /**
   * A new message, to `to` if given (a person's card in the reader), and
   * starting with `html` (Help → Email us).
   */
  const startNew = useCallback(
    async (accountId: AccountId, to: Address[] = [], html = "") => {
      const draft = await blankDraft(accountId);
      set(
        S.openCard(state, {
          ...draft,
          ...(to.length > 0 && { to }),
          ...(html && { html, text: htmlToText(html) }),
        }),
      );
    },
    [blankDraft],
  );

  /**
   * A new message from a template (⌘K). The message opens blank and the
   * template goes in once it's open: after Fill in, if it has fields, so
   * canceling that leaves a blank message (with nothing saved to Gmail).
   */
  const startFromTemplate = useCallback(
    async (accountId: AccountId, template: Template) => {
      const draft = await blankDraft(accountId);
      set(S.openCard(state, { ...draft, pendingTemplate: template.id }));
    },
    [blankDraft],
  );

  /** A new message filled in from a `mailto:` link. */
  const startFromMailto = useCallback(
    async (accountId: AccountId, link: Mailto) => {
      set(S.openCard(state, draftFromMailto(await blankDraft(accountId), link)));
    },
    [blankDraft],
  );

  /**
   * Replies to (or forwards) the newest message of a conversation the
   * reader shows (`inTrashView`: opened from the Trash), or the one given
   * (an email's own menu).
   */
  const startReply = useCallback(
    async (
      kind: Exclude<ComposeKind, "new">,
      threadId: ThreadId,
      { messageId, inTrashView = false }: { messageId?: MessageId; inTrashView?: boolean } = {},
    ) => {
      // As it was when asked: the wait for the conversation below can
      // outlast a change of selection.
      const selected = selectedInMessage();
      const asked = (replyAsked.get(threadId) ?? 0) + 1;
      replyAsked.set(threadId, asked);
      const superseded = () => replyAsked.get(threadId) !== asked;
      try {
        const detail = await qc.fetchQuery({
          queryKey: keys.thread(threadId),
          queryFn: () => unwrap(commands.threadGet(threadId)),
        });
        // Text selected in one of its messages: answer that message,
        // quoting just the selection. Otherwise the newest real message,
        // quoted whole; or the email chosen from its own menu.
        if (superseded()) return;
        const first = replyTarget(detail.messages, selected, messageId, inTrashView);
        if (!first) {
          if (messageId !== undefined)
            showToast({ message: "That email is no longer in this conversation." });
          return;
        }
        // A reply saved in this conversation is the one to go on with; the
        // reader may not have reopened it yet (a notification's Reply).
        const saved = detail.messages.findLast(
          (m) => m.draft && (!draftFinished(m.id) || keptDrafts.has(m.id)),
        );
        if (
          kind === "reply" &&
          messageId === undefined &&
          !selected &&
          saved &&
          !S.replyIn(state, threadId) &&
          !S.poppedReplyIn(state, threadId)
        ) {
          // One that couldn't be opened said so, and isn't offered again:
          // Reply pressed once more starts a new one.
          keptDrafts.delete(saved.id);
          if ((await resumeDraft(saved.id)) !== "gone" || superseded()) return;
        }
        // Fetching its text can show that the newest email is an emoji
        // reaction. Unless it was chosen, the reply answers the email that's
        // newest without it; when there's none, this one.
        const sourceOf = async (
          target: typeof first,
        ): Promise<{ target: typeof first; original: ReplySource }> => {
          const original = await unwrap(commands.replySource(target.message.id));
          if (!original.reaction || messageId !== undefined || target.selection)
            return { target, original };
          const { messages } = await unwrap(commands.threadGet(threadId));
          const next = replyTarget(messages, null, undefined, inTrashView);
          return next && next.message.id !== target.message.id
            ? sourceOf(next)
            : { target, original };
        };
        const [{ target, original }, list] = await Promise.all([sourceOf(first), identities()]);
        if (superseded()) return;
        const selection = target.selection;
        const source = selection ? withSelection(original, selection) : original;
        const draft = replyDraft(kind, source, list, emailOf(source.accountId));
        const next = S.openReply(state, { ...draft, quotedSelection: selection });
        set(next);
        // A reply with writing in it, or one in its own window, is kept
        // rather than replaced (as for r, a and f); asked for by an email's
        // own buttons, say why that email's reply didn't open.
        const opened = [...next.replies, ...next.cards].some((e) => e.draft.id === draft.id);
        if (!opened && messageId !== undefined)
          showToast({
            message: "A reply in this conversation is already open. Send or discard it first.",
          });
      } catch (e) {
        if (superseded()) return;
        showToast({
          tone: "error",
          message: `Couldn’t start the ${kind === "forward" ? "forward" : "reply"}: ${
            e instanceof Error ? e.message : String(e)
          }`,
        });
      }
    },
    [qc, identities, emailOf],
  );

  /**
   * The first email you sent in a conversation, as a new message: what
   * Send again opens and Save as template saves from.
   */
  const sentDraft = useCallback(
    async (threadId: ThreadId) => {
      // Rust picks the email: the first you sent (Gmail's SENT label).
      const [source, list] = await Promise.all([
        unwrap(commands.sendAgainSource(threadId)),
        identities(),
      ]);
      return sendAgainDraft(source, list, emailOf(source.accountId));
    },
    [identities, emailOf],
  );
  /**
   * Send again: the first email you sent in a conversation, as a new
   * message in the card (Apple Mail's Message → Send Again).
   */
  const startSendAgain = useCallback(
    async (threadId: ThreadId) => {
      try {
        const draft = await sentDraft(threadId);
        // The state as it is now, after the wait: a draft changed or opened
        // meanwhile stays (review).
        set(S.openCard(state, draft));
      } catch (e) {
        showToast({
          tone: "error",
          message: `Couldn’t send again: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
    },
    [sentDraft],
  );

  /** Turns a reply into reply all or a forward (or back), keeping the text. */
  const switchKind = useCallback(
    async (id: number, kind: Exclude<ComposeKind, "new">) => {
      const current = S.entryById(state, id)?.draft;
      const replyingTo = current?.replyingTo;
      if (replyingTo == null) return;
      try {
        const [original, list] = await Promise.all([
          unwrap(commands.replySource(replyingTo)),
          identities(),
        ]);
        const selection = current?.quotedSelection;
        const source = selection ? withSelection(original, selection) : original;
        const fresh = replyDraft(kind, source, list, emailOf(source.accountId));
        updateDraft(id, (d) => switchedKind(d, fresh));
      } catch (e) {
        showToast({
          tone: "error",
          message: `Couldn’t switch: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
    },
    [identities, emailOf],
  );

  /**
   * Undo send, as Gmail: the message closes at once and "Sending…" offers
   * Undo (or z / ⌘Z) for 5 seconds before anything goes to Google.
   * Undo puts it back as it was; if sending then fails, it reopens with
   * the error.
   */
  const send = useCallback((draft: Draft, then?: AfterSend) => {
    const entry = S.entryById(state, draft.id);
    if (!entry) return;
    // No more saving: the pending save is dropped, and one in flight is
    // waited for so the right draft is deleted once sent.
    const pending = slot(draft.id);
    window.clearTimeout(pending.timer);
    const inFlight = pending.running ?? Promise.resolve<Saved>("gmail");
    // The latest saved ID, if a save finished meanwhile.
    const latestId = () => pending.savedId ?? entry.draft.savedId;
    const gone: Leaving = { savedId: latestId, saving: inFlight, back: false };
    leaving.add(gone);
    /** Not sent after all: the entry to put back on screen. */
    const comeBack = (): S.ComposeEntry => {
      gone.back = true;
      leaving.delete(gone);
      return { ...entry, draft: { ...entry.draft, savedId: latestId() } };
    };
    finish(entry);
    set(S.close(state, draft.id));
    forgetChat(draft.id);
    // Settings → Composing: 5 seconds unless chosen otherwise.
    const holdMs = composingPrefs.get().undoSendSeconds * 1000;
    let undone = false;
    let started = false;
    let over = () => {};
    track(new Promise<void>((done) => (over = done)));
    const timer = window.setTimeout(() => {
      if (undone) return;
      started = true;
      // Still sending, with nothing left to undo.
      if (toastUp(sending))
        showToast({ message: "Sending…", timed: true, ms: SENDING_MS }, sending);
      saves.delete(draft.id);
      inFlight
        .then(() => {
          const outgoing = { ...draft, savedId: latestId() };
          return unwrap(commands.messageSend(toOutgoing(outgoing, composingPrefs.get().style)));
        })
        .then(async () => {
          leaving.delete(gone);
          await dropKept(draft.id);
          // Sent, so nothing past here may reopen it as a failed send.
          if (then) await then.sent(sending).catch(() => {});
          else showToast({ message: "Message sent" }, sending);
        })
        .catch((e: unknown) => {
          then?.failed();
          const back = comeBack();
          // Its conversation was left behind, so the toast leads back to it.
          const action = then && { label: "Open", run: then.open };
          // Only an update helps: said on the message, which is kept here.
          if (isRetired(e)) {
            set(S.reopen(state, back, S.sendFailure(e).error));
            void saveNow(draft.id);
            if (action)
              showToast({ tone: "error", message: S.sendFailure(e).toast, action }, sending);
            else dismissToast(sending);
            return;
          }
          const failed = S.sendFailure(e);
          set(S.reopen(state, back, failed.error, failed.maybeSent));
          // Its copy here must say that it may have been sent.
          if (kept.has(draft.id)) void saveNow(draft.id);
          showToast({ tone: "error", message: failed.toast, action }, sending);
        })
        .finally(over);
    }, holdMs);
    const sending = showToast({
      message: "Sending…",
      timed: true,
      // Up as long as Undo can still stop it (z / ⌘Z need it showing).
      ms: holdMs,
      action: {
        label: "Undo",
        undo: true,
        run: () => {
          // Past the wait it's on its way; say so rather than
          // reopening a message that was sent.
          if (started) {
            showToast({ message: "Too late to undo: the message was sent" });
            return;
          }
          undone = true;
          window.clearTimeout(timer);
          set(S.reopen(state, comeBack()));
          then?.undone();
          over();
        },
      },
    });
  }, []);

  return useMemo(
    () => ({
      startNew,
      startFromTemplate,
      startFromMailto,
      startReply,
      startSendAgain,
      sentDraft,
      switchKind,
      send,
    }),
    [
      startNew,
      startFromTemplate,
      startFromMailto,
      startReply,
      startSendAgain,
      sentDraft,
      switchKind,
      send,
    ],
  );
}
