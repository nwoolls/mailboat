import {
  keepPreviousData,
  onlineManager,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { refreshOpenedMessages } from "./refreshMessages";
import { commands, events } from "../../platform/tauri/bindings";
import { windowLabel } from "../../platform/tauri/thisWindow";
import type {
  Address,
  NotifyAbout,
  Account,
  AiProvider,
  AccountFilter,
  AccountId,
  AccountSyncState,
  Answer,
  ContactPhotoId,
  FillProgress,
  AppSettings,
  ImportProgress,
  MailView,
  MessageId,
  MessageMeta,
  Nudge,
  RuleActions,
  AccountVacation,
  RuleCriteria,
  SavedSearch,
  SavedSearchInput,
  SmtpIdentityInput,
  TemplateId,
  TemplateInput,
  ThreadDetail,
  ThreadId,
  VacationSettings,
} from "../../platform/tauri/bindings";
import { IpcError, IS_TAURI, isNotFound, unwrap } from "../../platform/tauri/ipc";
import { showToast } from "./toast";
import { photoLookup } from "./contactPhotos";
import { newRequestId } from "../../features/ai/ui/stream";
import type { Draft } from "../../features/compose/model/draft";
import { replyTarget } from "../../features/compose/model/replyTarget";
import { selectedInMessage } from "../../features/reader/ui/MessageFrame";
import { upsertSyncState } from "../../features/accounts/model/accounts";
import { setNudgeDismissed } from "./dismissedNudges";
import { mailChanges } from "../../features/mailbox/model/accountQueue";
import { signInReturns } from "../../features/mailbox/model/signInReturns";
import { type Selection, selectionKey, toListQuery } from "../../features/mailbox/model/views";
import { keepReadRows, type ListData, withKept } from "../../features/mailbox/model/unreadList";
import { withProgress } from "../../features/subscriptions/model/subscriptions";
import {
  forgetImport,
  importAnswerCurrent,
  importAsked,
  importWritten,
  isForgotten,
  notePace,
} from "../../features/import/ui/importStore";

/**
 * What a reply's quote and a reopened draft show hang on the image rule
 * (`["message", "quotePreview", …]`, `["message", "imageRule", …]`), and
 * the warnings above open emails, which a move to Spam takes away too.
 */
const IMAGE_RULE_KEYS = [
  ["message", "quotePreview"],
  ["message", "imageRule"],
  ["suspicion"],
] as const;

/**
 * Reads open emails again after a change to the image rule (a sender's
 * choice, the default in Settings, an email moved to Spam or Trash), and
 * the quotes, drafts and warnings that follow it. TanStack Query would
 * keep a first read still on its way (no answer yet to replace), and its
 * answer, made under the old rule, would then stand: so those are
 * canceled first and read afresh. `opened: false` leaves open emails
 * alone (the caller has seen to them).
 */
export async function refreshImageRules(qc: QueryClient, { opened = true } = {}) {
  if (opened) void refreshOpenedMessages(qc);
  await Promise.all(IMAGE_RULE_KEYS.map((queryKey) => qc.cancelQueries({ queryKey })));
  await Promise.all(IMAGE_RULE_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export const keys = {
  accounts: ["accounts"] as const,
  oauthSetup: ["oauthSetup"] as const,
  license: ["license"] as const,
  cacheResetNotice: ["cacheResetNotice"] as const,
  syncStates: ["syncStates"] as const,
  labels: (filter: AccountFilter) => ["labels", filter] as const,
  unreadCounts: ["unreadCounts"] as const,
  categoryCounts: ["unreadCounts", "categories"] as const,
  // The view rides along so optimistic updates know which lists a
  // conversation leaves (see `useThreadAction`).
  threads: (s: Selection) => ["threads", selectionKey(s), s.view] as const,
  thread: (id: ThreadId) => ["thread", id] as const,
  message: (id: MessageId) => ["message", id] as const,
  searchDocument: (id: MessageId) => ["searchDocument", id] as const,
  original: (id: MessageId) => ["original", id] as const,
  bcc: (id: MessageId) => ["bcc", id] as const,
  suspicion: (id: MessageId) => ["suspicion", id] as const,
  unsubscribe: (id: MessageId) => ["unsubscribe", id] as const,
  subscriptions: (filter: AccountFilter) => ["subscriptions", filter] as const,
  identities: ["identities"] as const,
  reactionEmojis: ["reactionEmojis"] as const,
  smtpIdentities: ["smtpIdentities"] as const,
  contacts: ["contacts"] as const,
  outsideRule: (account: AccountId) => ["contacts", "outside", account] as const,
  hiddenContacts: ["contacts", "hidden"] as const,
  // Under "contacts", so mail changing (photos downloaded) reads it again.
  contactPhotos: ["contacts", "photos"] as const,
  contactPhoto: (id: ContactPhotoId) => ["contactPhoto", id] as const,
  templates: ["templates"] as const,
  notifyPeople: ["notifyPeople"] as const,
  wroteTo: (email: string) => ["wroteTo", email.toLowerCase()] as const,
  savedSearches: ["savedSearches"] as const,
  // Under the unread counts' key, so whatever refreshes those (new mail,
  // an action) refreshes these too.
  savedSearchCounts: ["unreadCounts", "savedSearches"] as const,
  nudgeCounts: ["unreadCounts", "nudges"] as const,
  appInfo: ["appInfo"] as const,
  whatsNewPage: (version: string) => ["whatsNewPage", version] as const,
  thirdPartyNotices: ["thirdPartyNotices"] as const,
  defaultMailApp: ["defaultMailApp"] as const,
  openAtLogin: ["openAtLogin"] as const,
  appSettings: ["appSettings"] as const,
  imageCache: ["imageCache"] as const,
  cacheSize: ["cacheSize"] as const,
  invite: (id: MessageId) => ["invite", id] as const,
  emailTasks: (id: MessageId) => ["emailTasks", id] as const,
  emailEvents: (id: MessageId) => ["emailEvents", id] as const,
  rules: ["rules"] as const,
  vacations: ["vacations"] as const,
  ruleMatch: (account: AccountId, criteria: RuleCriteria) =>
    ["ruleMatch", account, criteria] as const,
  aiStatus: ["aiStatus"] as const,
  codexCheck: ["codexCheck"] as const,
  aiUsage: ["aiUsage"] as const,
  importStatus: ["importStatus"] as const,
  importSkipped: (id: number) => ["importSkipped", id] as const,
};

const inUse = (all: Account[]) => all.filter((a) => a.active);

/** The accounts in use: one turned off (Settings → Accounts) shows nowhere else. */
export function useAccounts() {
  return useQuery({
    queryKey: keys.accounts,
    queryFn: () => unwrap(commands.accountsList()),
    enabled: IS_TAURI,
    select: inUse,
  });
}

/** Every account, those turned off too: for Settings → Accounts and Privacy. */
export function useAllAccounts() {
  return useQuery({
    queryKey: keys.accounts,
    queryFn: () => unwrap(commands.accountsList()),
    enabled: IS_TAURI,
  });
}

/**
 * Whether this start began a new mail cache because its key was gone
 * (see `CacheResetNotice`); false until dismissed for this run.
 */
export function useCacheResetNotice() {
  return useQuery({
    queryKey: keys.cacheResetNotice,
    queryFn: () => commands.cacheResetNotice(),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

export function useDismissCacheResetNotice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => commands.cacheResetNoticeDismiss(),
    onSuccess: () => qc.setQueryData(keys.cacheResetNotice, false),
  });
}

export function useOAuthSetup() {
  return useQuery({
    queryKey: keys.oauthSetup,
    queryFn: () => commands.oauthSetup(),
    enabled: IS_TAURI,
  });
}

/**
 * Where this computer's license for the paid option stands
 * (docs/PAID.md), read again whenever Rust says it changed.
 */
export function useLicense() {
  const qc = useQueryClient();
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisten = events.licenseChangedEvent.listen(
      () => void qc.invalidateQueries({ queryKey: keys.license }),
    );
    return () => void unlisten.then((fn) => fn());
  }, [qc]);
  return useQuery({
    queryKey: keys.license,
    queryFn: () => unwrap(commands.licenseStatus()),
    enabled: IS_TAURI,
    // A local read, which Settings → Privacy waits for: it doesn't wait for
    // the network.
    networkMode: "always",
  });
}

/** Activates a license key on this computer; its answer is the license as it now stands. */
/** The key of a license activation, to tell elsewhere that one is running. */
export const ACTIVATE_LICENSE = ["licenseActivate"] as const;
/** A browser sign-in (`useSignIn`), so a screen can wait for it to end. */
export const SIGN_IN = ["accountAdd"] as const;

export function useActivateLicense() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ACTIVATE_LICENSE,
    mutationFn: (key: string) => unwrap(commands.licenseActivate(key)),
    onSuccess: (info) => {
      qc.setQueryData(keys.license, info);
      // Accounts paused without a license sync again now, not at their
      // next retry.
      void commands.syncNow(null);
    },
  });
}

/** Frees this computer's place on the license with the store, then forgets it here. */
export function useDeactivateLicense() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(commands.licenseDeactivate()),
    onSuccess: (info) => qc.setQueryData(keys.license, info),
  });
}

export function useSyncStates() {
  return useQuery({
    queryKey: keys.syncStates,
    queryFn: () => unwrap(commands.syncStatusList()),
    enabled: IS_TAURI,
  });
}

export function useLabels(filter: AccountFilter) {
  return useQuery({
    queryKey: keys.labels(filter),
    queryFn: () => unwrap(commands.labelsList(filter)),
    enabled: IS_TAURI,
  });
}

/** Unread conversations per label, every account, for the sidebar's counts. */
export function useUnreadCounts() {
  return useQuery({
    queryKey: keys.unreadCounts,
    queryFn: () => unwrap(commands.unreadCounts({ kind: "all" })),
    enabled: IS_TAURI,
  });
}

/**
 * Inbox conversations per account and category (Settings → Viewing → Inbox
 * categories). Under the unread counts' key, so whatever refreshes those
 * refreshes these too.
 */
export function useCategoryCounts(enabled: boolean) {
  return useQuery({
    queryKey: keys.categoryCounts,
    queryFn: () => unwrap(commands.categoryCounts({ kind: "all" })),
    // Only asked while an account has categories on: otherwise the
    // unread counts already have the Inbox's.
    enabled: IS_TAURI && enabled,
  });
}

/**
 * Conversations in To Reply and Waiting, per account, for the sidebar.
 * Under the unread counts' key, so whatever refreshes those refreshes these.
 */
export function useNudgeCounts() {
  return useQuery({
    queryKey: keys.nudgeCounts,
    queryFn: () => unwrap(commands.nudgeCounts()),
    enabled: IS_TAURI,
  });
}

/**
 * Takes an email's conversation out of To Reply or Waiting, or puts it
 * back: at once on screen (`dismissedNudges`), and in the lists when
 * they're next read.
 */
export function useDismissNudge() {
  const qc = useQueryClient();
  return async (nudge: Nudge, dismissed: boolean) => {
    await unwrap(commands.nudgeDismiss(nudge.messageId, dismissed));
    setNudgeDismissed(nudge, dismissed);
    void qc.invalidateQueries({ queryKey: keys.nudgeCounts });
    readAgainWhenIdle(qc);
  };
}

/**
 * `ready`: false holds the list back (the Inbox, until the settings say
 * whether it's split). `keepRead`: a saved search that asks for unread mail
 * keeps the rows read during the visit, as Unread does (`keepReadRows`).
 */
export function useThreads(selection: Selection, ready = true, keepRead = false) {
  const qc = useQueryClient();
  const keeps = keepRead || (selection.view.kind === "system" && selection.view.label === "unread");
  return useInfiniteQuery({
    queryKey: keys.threads(selection),
    queryFn: async ({ pageParam, queryKey }) => {
      const page = await unwrap(commands.threadsList(toListQuery(selection, pageParam)));
      // A list that keeps rows after they're read reads its rows again
      // with its first page, as listing it leaves those out (`withKept`).
      if (!keeps || pageParam !== null) return page;
      return withKept(page, qc.getQueryData<ListData>(queryKey), (ids) =>
        unwrap(commands.threadsKept(selection.view, ids)),
      );
    },
    initialPageParam: null as Parameters<typeof toListQuery>[1],
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: IS_TAURI && ready,
    // Keep showing the previous view's list until the next one arrives (a
    // local query, so a few milliseconds). Without this the list blanked
    // in between, and an empty state was removed and re-added on every
    // first visit to an empty label, replaying its entrance.
    placeholderData: keepPreviousData,
    // Every page loaded stays until the app quits (not 5 minutes after
    // leaving), so a view comes back scrolled as far down as it was left
    // (`ThreadList`). Not searches, or a saved search's text being edited:
    // each typed letter is a new one.
    gcTime:
      selection.view.kind === "search" || selection.view.kind === "savedSearchDraft"
        ? undefined
        : Infinity,
    // Unread keeps what was read during a visit (unreadList.ts), and so
    // does a saved search for unread mail, only rows read meanwhile.
    structuralSharing:
      selection.view.kind === "system" && selection.view.label === "unread"
        ? (prev: unknown, next: unknown) =>
            keepReadRows(prev as ListData | undefined, next as ListData)
        : keepRead
          ? (prev: unknown, next: unknown) =>
              keepReadRows(prev as ListData | undefined, next as ListData, true)
          : true,
  });
}

export function useThread(id: ThreadId | null) {
  return useQuery({
    queryKey: keys.thread(id ?? -1),
    queryFn: () => unwrap(commands.threadGet(id!)),
    enabled: IS_TAURI && id !== null,
    // A conversation gone from the cache stays gone: no retry, which
    // offline would wait for the connection and keep it open (Shell
    // closes it on this error). Other failures retry as every query does.
    retry: (failures, error) => !isNotFound(error) && failures < 1,
    // Keep showing the previous conversation (dimmed) until the next one
    // arrives, rather than blanking the reader in between.
    placeholderData: keepPreviousData,
  });
}

/**
 * An email's document for Find in this conversation, which may never have
 * been opened: reading it fetches no image and doesn't mark it as opened, as
 * `messageOpen` does. Offline, one not downloaded fails at once: a retry
 * would wait for the connection, and Find for it (`useFind` asks again then).
 */
export function searchDocumentQuery(id: MessageId) {
  return queryOptions({
    queryKey: keys.searchDocument(id),
    queryFn: () => unwrap(commands.messageSearchDocument(id)),
    retry: (failures) => failures < 1 && onlineManager.isOnline(),
    staleTime: Infinity,
  });
}

/**
 * A message ready to show, with its sender's choices applied (images,
 * original colors). A changed choice refetches it; the current one stays
 * up until the new one arrives.
 */
/** The label colors Gmail offers (`labels::PALETTE`), which never change. */
export function useLabelPalette() {
  return useQuery({
    queryKey: ["labelPalette"],
    queryFn: () => commands.labelPalette(),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

export function useOpenedMessage(id: MessageId) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.message(id),
    queryFn: async () => {
      const opened = await unwrap(commands.messageOpen(id));
      // Its text may have been downloaded just now. If the conversation is
      // in To Reply or Waiting because of this email, that was judged by
      // Gmail's snippet, so it's judged again (code review).
      const nudged = qc
        .getQueriesData<ThreadDetail>({ queryKey: ["thread"] })
        .some(([, detail]) => detail?.thread.nudge?.messageId === id);
      if (nudged) readAgainWhenIdle(qc);
      return opened;
    },
    enabled: IS_TAURI,
    // An email with a shipment card is read again each time it's shown,
    // since the account's other emails about the package (`join`) may
    // have arrived or been downloaded since; the card shown stays until
    // the new one comes.
    staleTime: (query) => (query.state.data?.shipment ? 0 : Infinity),
    placeholderData: keepPreviousData,
  });
}

/**
 * What to warn about above an open email, if anything. Asked once its text
 * is here, and again when mail changes (`refreshImageRules`), as the person
 * may have written to the sender since. `headersKnown`: whether its mailing-list headers
 * have been read (`useUnsubscribeFill`); it's asked again once they are.
 */
export function useSuspicion(id: MessageId, headersKnown: boolean) {
  return useQuery({
    queryKey: [...keys.suspicion(id), headersKnown],
    queryFn: () => unwrap(commands.messageSuspicion(id)),
    enabled: IS_TAURI,
    staleTime: 0,
    // The line shown stays up while it's asked again.
    placeholderData: keepPreviousData,
  });
}

/** Dismisses an email's warning, or brings it back. */
export function useDismissSuspicion(id: MessageId) {
  const qc = useQueryClient();
  return async (dismissed: boolean) => {
    await unwrap(commands.messageSuspicionDismiss(id, dismissed));
    const queryKey = keys.suspicion(id);
    // One asked before the change would bring the old answer back.
    await qc.cancelQueries({ queryKey });
    if (dismissed) qc.setQueriesData({ queryKey }, null);
    // Asked again rather than put back: it may have moved to Spam meanwhile.
    else await qc.invalidateQueries({ queryKey });
  };
}

/**
 * An email as it arrived ("Show original"). Not kept once the dialog
 * closes: it can be megabytes, and is only looked at now and then.
 */
export function useOriginal(id: MessageId | null) {
  return useQuery({
    queryKey: keys.original(id ?? -1),
    queryFn: () => unwrap(commands.messageOriginal(id!)),
    enabled: IS_TAURI && id !== null,
    staleTime: Infinity,
    gcTime: 0,
  });
}

/**
 * The Bcc of an email you sent that was cached before the app kept Bcc
 * (`MessageMeta.bcc` is `null`): asked of Gmail once, when its Details
 * open, and kept in the cache from then on.
 */
export function useMessageBcc(id: MessageId, enabled: boolean) {
  return useQuery({
    queryKey: keys.bcc(id),
    queryFn: () => unwrap(commands.messageBcc(id)),
    enabled: IS_TAURI && enabled,
    staleTime: Infinity,
    // No retry: a paused one (offline) would ask Gmail once the connection
    // is back, even after Details had closed (review). A failure leaves the
    // Bcc out; opening Details again asks again.
    retry: false,
  });
}

/**
 * Whether an email cached before sync kept mailing-list headers offers
 * Unsubscribe (`MessageMeta.unsubscribe` is "unknown"): asked of Gmail
 * once, when it opens, and written into its conversation as cached, so its
 * menu and ⌘K know too.
 */
export function useUnsubscribeFill(threadId: ThreadId, message: MessageMeta, enabled: boolean) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.unsubscribe(message.id),
    queryFn: async () => {
      const unsubscribe = await unwrap(commands.messageUnsubscribeFill(message.id));
      // Read the conversation again rather than patching it: a late answer
      // would undo a newer read (an email moved to Spam meanwhile), and a
      // read already under way would bring back "unknown". Refetching
      // cancels that read.
      await qc.invalidateQueries({ queryKey: keys.thread(threadId) });
      return unsubscribe;
    },
    enabled: IS_TAURI && enabled && message.unsubscribe.state === "unknown",
    staleTime: Infinity,
    // As for Bcc: no retry while offline; opening the email again asks.
    retry: false,
  });
}

/** The Subscriptions view's mailing lists in these accounts. */
export function useSubscriptions(accounts: AccountFilter) {
  return useQuery({
    queryKey: keys.subscriptions(accounts),
    queryFn: () => unwrap(commands.subscriptionsList(accounts)),
    enabled: IS_TAURI,
  });
}

/**
 * Starts asking Gmail for the list headers the Subscriptions view needs
 * (mail cached before sync kept them), and follows it: the fill-ins under
 * way in these accounts. `useMailEvents` reads the lists again as each
 * batch comes in, so they show up as they're found. It goes on after the view closes.
 */
export function useSubscriptionsFill(accounts: AccountFilter): {
  fills: FillProgress[];
  /** `subscriptions_fill` has answered: until then, "no lists" isn't known. */
  ready: boolean;
  /** Starting failed: the view can't tell whether it checked. */
  failed: boolean;
} {
  const filterKey = JSON.stringify(accounts);
  // Kept with the accounts they're for, so another filter starts afresh.
  const [state, setState] = useState<{
    key: string;
    fills: FillProgress[];
    ready: boolean;
    failed: boolean;
  }>({ key: filterKey, fills: [], ready: false, failed: false });
  const mine = state.key === filterKey ? state : { fills: [], ready: false, failed: false };
  useEffect(() => {
    if (!IS_TAURI) return;
    const filter = JSON.parse(filterKey) as AccountFilter;
    const covers = (id: AccountId) => filter.kind === "all" || filter.ids.includes(id);
    const fresh = { key: filterKey, fills: [], ready: false, failed: false };
    let live = true;
    // The lists themselves are read again by `useMailEvents`, view open or not.
    const unlisten = events.subscriptionsFillEvent.listen(({ payload }) => {
      if (live && covers(payload.accountId))
        setState((s) => {
          const at = s.key === filterKey ? s : fresh;
          return { ...at, fills: withProgress(at.fills, payload) };
        });
    });
    void unlisten.then(() =>
      commands.subscriptionsFill(filter).then((r) => {
        if (!live) return;
        setState((s) => {
          const at = s.key === filterKey ? s : fresh;
          if (r.status !== "ok") return { ...at, ready: true, failed: true };
          // Reports that came in meanwhile are newer than this answer.
          const added = r.data.filter((p) => !at.fills.some((x) => x.accountId === p.accountId));
          return { ...at, ready: true, fills: [...at.fills, ...added] };
        });
      }),
    );
    return () => {
      live = false;
      void unlisten.then((fn) => fn());
    };
  }, [filterKey]);
  return { fills: mine.fills, ready: mine.ready, failed: mine.failed };
}

/**
 * The import kept now (under way, paused, or finished with its report
 * open), or null. `useMailEvents` keeps it current from the import's
 * progress events.
 */
export function useImportStatus() {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.importStatus,
    queryFn: async () => {
      const at = importAsked();
      const status = await unwrap(commands.importStatus());
      // Something newer came while it was asked: keep that.
      if (!importAnswerCurrent(at))
        return qc.getQueryData<ImportProgress | null>(keys.importStatus) ?? null;
      importWritten();
      return status;
    },
    enabled: IS_TAURI,
  });
}

/** Writes the import's status: an event, an answer still current, Done. */
export function setImportStatus(qc: QueryClient, status: ImportProgress | null) {
  importWritten();
  qc.setQueryData(keys.importStatus, status);
}

/**
 * Closes a finished import's report. A late event about it is ignored
 * from then on, and the status is cleared only if it's still this import.
 */
export async function dismissImport(qc: QueryClient, id: number) {
  await unwrap(commands.importDismiss(id));
  forgetImport(id);
  if (qc.getQueryData<ImportProgress | null>(keys.importStatus)?.id === id)
    setImportStatus(qc, null);
}

/**
 * After an import was stopped while paused: no run is left to send the
 * event, so its state, the labels and the skipped list are read again.
 */
export async function importEnded(qc: QueryClient, id: number) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: keys.importStatus }),
    qc.invalidateQueries({ queryKey: ["labels"] }),
    qc.invalidateQueries({ queryKey: keys.importSkipped(id) }),
  ]);
}

/** The emails an import didn't import, for its report. */
export function useImportSkipped(id: number | null) {
  return useQuery({
    queryKey: keys.importSkipped(id ?? 0),
    queryFn: () => unwrap(commands.importSkipped(id!)),
    enabled: IS_TAURI && id !== null,
  });
}

/** Every address mail can be sent from (accounts and their Gmail aliases). */
/** Every emoji you can react with. It never changes while the app runs. */
export function useReactionEmojis() {
  return useQuery({
    queryKey: keys.reactionEmojis,
    queryFn: () => unwrap(commands.reactionEmojis()),
    staleTime: Infinity,
  });
}

export function useIdentities() {
  return useQuery({
    queryKey: keys.identities,
    queryFn: () => unwrap(commands.identitiesList()),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/** Every account's addresses sent through their own mail server. */
export function useSmtpIdentities() {
  return useQuery({
    queryKey: keys.smtpIdentities,
    queryFn: () => unwrap(commands.smtpIdentitiesList()),
    enabled: IS_TAURI,
    staleTime: Infinity,
    // A local read: offline it still runs and retries, so Settings →
    // Privacy, which waits for it, never waits on the network.
    networkMode: "always",
  });
}

/** Adds or changes an address with its own mail server; compose's From list follows. */
export function useSaveSmtpIdentity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SmtpIdentityInput) => unwrap(commands.smtpIdentitySave(input)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.smtpIdentities });
      void qc.invalidateQueries({ queryKey: keys.identities });
    },
  });
}

/** Removes an address with its own mail server, and its password. */
export function useRemoveSmtpIdentity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, id }: { account: AccountId; id: number }) =>
      unwrap(commands.smtpIdentityRemove(account, id)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.smtpIdentities });
      void qc.invalidateQueries({ queryKey: keys.identities });
    },
  });
}

/**
 * Everyone compose can suggest, best first, loaded once and filtered as
 * you type (a query per keystroke lagged). Refreshed when mail changes.
 */
export function useContacts() {
  return useQuery({
    queryKey: keys.contacts,
    queryFn: () => unwrap(commands.contactsList()),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/**
 * Which people have a contact photo, per account: a lookup from
 * `photoKey(account, address)` to the photo's ID. A new photo comes under
 * a new ID, so pictures already read are kept (`useContactPhoto`).
 */
export function useContactPhotos() {
  return useQuery({
    queryKey: keys.contactPhotos,
    queryFn: async () => photoLookup((await unwrap(commands.contactPhotos())) ?? []),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/** One contact photo as a `data:` URL, read once per ID. */
export function useContactPhoto(id: ContactPhotoId | undefined) {
  return useQuery({
    queryKey: keys.contactPhoto(id ?? 0),
    queryFn: () => unwrap(commands.contactPhoto(id ?? 0)),
    enabled: IS_TAURI && id !== undefined,
    staleTime: Infinity,
  });
}

/**
 * Who is outside an account's organization while writing from it: its
 * domains and Google contacts (`compose::outside`). Under "contacts", so
 * mail changing (contacts refreshed) reads it again.
 */
export function useOutsideRule(account: AccountId | null | undefined) {
  return useQuery({
    queryKey: keys.outsideRule(account ?? 0),
    queryFn: () => unwrap(commands.composeOutsideRule(account!)),
    enabled: IS_TAURI && account != null,
    staleTime: Infinity,
  });
}

/** The addresses taken out of the suggestions (Settings → Composing). */
export function useHiddenContacts() {
  return useQuery({
    queryKey: keys.hiddenContacts,
    queryFn: () => unwrap(commands.contactsHidden()),
    enabled: IS_TAURI,
  });
}

/**
 * Takes an address out of the suggestions (`hidden: true`) or puts it
 * back. Only the app's own list changes, never Google's contacts. The
 * suggestions and the list are read again after. A failure says so here,
 * so it shows even when the composer that asked has closed (Undo).
 */
export function useHideContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ email, hidden }: { email: string; hidden: boolean }) =>
      unwrap(hidden ? commands.contactsHide(email) : commands.contactsUnhide(email)),
    onError: (error, { email, hidden }) =>
      showToast({
        tone: "error",
        message: `Couldn't ${hidden ? "remove" : "restore"} ${email}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.contacts }),
  });
}

/**
 * The What's new page for `version`, if the website has it (null when it
 * says there's none). Asked again each time the sheet opens, and at once
 * even offline, where it fails and the sheet says it couldn't load.
 */
export function useWhatsNewPage(version: string | undefined) {
  return useQuery({
    queryKey: keys.whatsNewPage(version ?? ""),
    queryFn: () => unwrap(commands.whatsNewPage(version!)),
    enabled: IS_TAURI && version !== undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    networkMode: "always",
  });
}

/** The app's version and the colours an account can have. */
export function useAppInfo() {
  return useQuery({
    queryKey: keys.appInfo,
    queryFn: () => commands.appInfo(),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/**
 * The licenses of the open-source packages built into the app (Settings →
 * General → Open-source licenses), or null in a build without them. Read
 * when the sheet opens; the file doesn't change while the app runs.
 */
export function useThirdPartyNotices() {
  return useQuery({
    queryKey: keys.thirdPartyNotices,
    queryFn: () => unwrap(commands.thirdPartyNotices()),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/**
 * Which app opens `mailto:` links (Settings → General). Read fresh each
 * time Settings shows it: it can change in another app.
 */
export function useDefaultMailApp() {
  return useQuery({
    queryKey: keys.defaultMailApp,
    queryFn: () => commands.mailAppDefault(),
    enabled: IS_TAURI,
    staleTime: 0,
  });
}

/**
 * Asks macOS to make the app the default email reader (macOS confirms); on
 * Windows, opens Windows' Default apps page instead.
 */
export function useMakeDefaultMailApp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(commands.mailAppMakeDefault()),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.defaultMailApp }),
  });
}

/**
 * Whether the app opens at login (Settings → General). Read fresh each
 * time Settings shows it, and again whenever the window comes back to the
 * front: it can change in the system's settings (approving it in System
 * Settings, or Task Manager), and focus refetches are off app-wide.
 */
export function useOpenAtLogin() {
  const query = useQuery({
    queryKey: keys.openAtLogin,
    queryFn: () => commands.openAtLogin(),
    enabled: IS_TAURI,
    staleTime: 0,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!IS_TAURI) return;
    const again = () => void refetch();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [refetch]);
  return query;
}

/** Turns opening at login on or off. */
export function useSetOpenAtLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => unwrap(commands.openAtLoginSet(on)),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.openAtLogin }),
  });
}

/** Settings Rust acts on (Settings page). */
/** How much the images downloaded ahead of time take (Settings → Viewing). */
export function useImageCacheSize() {
  return useQuery({
    queryKey: keys.imageCache,
    queryFn: () => unwrap(commands.imageCacheSize()),
    enabled: IS_TAURI,
  });
}

export function useClearImageCache() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(commands.imageCacheClear()),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.imageCache }),
  });
}

/** The cached mail and files (Settings → Advanced). */
export function useCacheSize() {
  return useQuery({
    queryKey: keys.cacheSize,
    queryFn: () => unwrap(commands.cacheSize()),
    enabled: IS_TAURI,
  });
}

class OfflineRefusal extends Error {
  constructor() {
    super("You’re offline. Nothing was cleared, since the mail couldn’t be downloaded again.");
  }
}

/** Forgets the cache and syncs every account again; every query refetches. */
export function useClearCache() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => {
      // Offline, the mail couldn't be downloaded again, and an action on
      // mail still waiting for the connection would lose the conversations
      // it needs (code review). Mutations run offline (createQueryClient),
      // so this one refuses, with a message in its dialog.
      if (!onlineManager.isOnline()) return Promise.reject(new OfflineRefusal());
      return unwrap(commands.cacheClear());
    },
    // Refused offline, nothing changed, so nothing is read again. Otherwise
    // every query reads again, not waited for: a read that fails offline
    // (the connection lost while clearing) would hold the dialog until
    // it's back.
    onSettled: (_data, error) => {
      if (!(error instanceof OfflineRefusal)) void qc.invalidateQueries();
    },
  });
}

export function useAppSettings() {
  return useQuery({
    queryKey: keys.appSettings,
    queryFn: () => unwrap(commands.settingsGet()),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
}

/** Saves settings, showing the change at once and undoing it if saving fails. */
export function useSaveAppSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (next: AppSettings) => unwrap(commands.settingsSet(next)),
    onMutate: (next) => {
      const previous = qc.getQueryData<AppSettings>(keys.appSettings);
      qc.setQueryData(keys.appSettings, next);
      return { previous };
    },
    onError: (_error, _next, context) => {
      if (context?.previous) qc.setQueryData(keys.appSettings, context.previous);
    },
    // Open emails follow a new remote-image default at once.
    onSuccess: (_saved, next, context) => {
      if (context?.previous?.remoteImages !== next.remoteImages) void refreshImageRules(qc);
      // Open emails follow a new color default at once too.
      if (context?.previous?.emailColors !== next.emailColors) void refreshOpenedMessages(qc);
      // A smaller limit trims the cache at once.
      if (context?.previous?.imageCacheMb !== next.imageCacheMb)
        void qc.invalidateQueries({ queryKey: keys.imageCache });
      // To Reply, Waiting and the marks on rows are worked out in Rust.
      if (JSON.stringify(context?.previous?.nudges) !== JSON.stringify(next.nudges)) {
        void qc.invalidateQueries({ queryKey: keys.nudgeCounts });
        readAgainWhenIdle(qc);
      }
      // Inbox categories sort the Inbox's lists and counts in Rust.
      if (
        JSON.stringify(context?.previous?.inboxCategories) !== JSON.stringify(next.inboxCategories)
      ) {
        void qc.invalidateQueries({ queryKey: keys.categoryCounts });
        void qc.invalidateQueries({
          queryKey: ["threads"],
          predicate: ({ queryKey }) =>
            (queryKey[2] as MailView | undefined)?.kind === "inboxCategory",
        });
      }
    },
  });
}

/** Whether Apple Intelligence, Claude and ChatGPT can be used now. */
export function useAiStatus() {
  return useQuery({
    queryKey: keys.aiStatus,
    queryFn: () => unwrap(commands.aiStatus()),
    enabled: IS_TAURI,
    staleTime: 60_000,
  });
}

/**
 * Whether Codex is as reviewed (ChatGPT pauses if not). Checked each time
 * Settings → AI is shown; every ChatGPT request checks again itself.
 */
export function useCodexCheck(enabled: boolean) {
  return useQuery({
    queryKey: keys.codexCheck,
    queryFn: () => unwrap(commands.aiCodexCheck()),
    enabled: IS_TAURI && enabled,
    staleTime: 0,
  });
}

/** "Use anyway" for these unreviewed Codex switches, until the app quits. */
export function useCodexAccept() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (switches: string[]) => commands.aiCodexAccept(switches),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.codexCheck }),
  });
}

/**
 * Connects Claude or ChatGPT, signing in through its own tool (the
 * browser opens) if needed. Settings come back with it added.
 */
export function useAiConnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider: AiProvider) => unwrap(commands.aiConnect(provider)),
    onSuccess: (saved) => qc.setQueryData(keys.appSettings, saved),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.aiStatus }),
  });
}

export function useAiDisconnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider: AiProvider) => unwrap(commands.aiDisconnect(provider)),
    onSuccess: (saved) => qc.setQueryData(keys.appSettings, saved),
  });
}

/** Marks the sign-in to Todoist, so every place that offers it knows it's on. */
const TODOIST_CONNECT = ["todoistConnect"];

/**
 * Connects Todoist through the browser (Settings → Integrations, and a task
 * whose sign-in had ended). `waiting` is for the browser, wherever it was
 * started. `onFailed`: for a failure said somewhere else than in a toast.
 */
export function useTodoistConnect(onFailed?: (message: string) => void) {
  const qc = useQueryClient();
  const waiting = useIsMutating({ mutationKey: TODOIST_CONNECT }) > 0;
  const { mutate } = useMutation({
    mutationKey: TODOIST_CONNECT,
    mutationFn: () => unwrap(commands.todoistConnect()),
    onSuccess: (saved) => {
      qc.setQueryData(keys.appSettings, saved);
      showToast({ message: "Todoist connected" });
    },
    onError: (e) => {
      if (e instanceof IpcError && e.kind === "cancelled") return;
      if (onFailed) onFailed(e.message);
      else showToast({ tone: "error", message: e.message });
    },
  });
  return { waiting, connect: () => mutate(), cancel: () => void commands.todoistConnectCancel() };
}

export function useTodoistDisconnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(commands.todoistDisconnect()),
    onSuccess: (saved) => qc.setQueryData(keys.appSettings, saved),
    onError: (e) => showToast({ tone: "error", message: e.message }),
  });
}

/** The tasks made from an email, for the line above it. */
export function useEmailTasks(id: MessageId) {
  return useQuery({
    queryKey: keys.emailTasks(id),
    queryFn: () => unwrap(commands.emailTasks(id)),
    enabled: IS_TAURI,
  });
}

/** The calendar events made from an email, for the line above it. */
export function useEmailEvents(id: MessageId) {
  return useQuery({
    queryKey: keys.emailEvents(id),
    queryFn: () => unwrap(commands.emailEvents(id)),
    enabled: IS_TAURI,
  });
}

/**
 * The writing assistant's suggestion chips for a conversation being
 * answered or forwarded, written from it up to the email answered
 * (`answered`: a reply from the middle of the conversation answers that
 * email, not a later one). Saved in Rust, so asking again is instant until
 * new mail arrives. Leaving stops it. Shared with `prefetchAiReplyIdeas`,
 * so Reply with AI can start them before the reply has loaded.
 */
function aiReplyIdeasQuery(
  thread: ThreadId | null,
  answered: MessageId | null,
  forward: boolean,
  provider: AiProvider,
) {
  return {
    queryKey: ["aiReplyIdeas", thread, answered, forward, provider] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const id = newRequestId();
      signal.addEventListener("abort", () => void commands.aiCancel(id));
      return unwrap(commands.aiReplyIdeas(thread!, answered, forward, id));
    },
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
    // Offline, Rust would answer from the emails' snippets where a body
    // isn't downloaded yet, and keep that answer; this waits instead.
    networkMode: "online" as const,
  };
}

/** `null` skips asking (new mail). */
export function useAiReplyIdeas(
  thread: ThreadId | null,
  answered: MessageId | null,
  forward: boolean,
  provider: AiProvider,
) {
  return useQuery({
    ...aiReplyIdeasQuery(thread, answered, forward, provider),
    enabled: IS_TAURI && thread !== null,
  });
}

/**
 * Starts writing a reply's chips now (Reply with AI, while the reply
 * loads), for the email the reply will answer, so the reply finds them
 * under the same key: `kept`, a reply already open there that opening
 * keeps (`replyKeptIn`), or else the email `startReply` picks
 * (`replyTarget`).
 */
export function usePrefetchAiReplyIdeas() {
  const qc = useQueryClient();
  return (
    thread: ThreadId,
    provider: AiProvider,
    {
      inTrashView = false,
      kept,
    }: { inTrashView?: boolean; kept?: Pick<Draft, "kind" | "replyingTo"> } = {},
  ) => {
    if (!IS_TAURI) return;
    if (kept) {
      if (kept.replyingTo !== null)
        void qc.prefetchQuery(
          aiReplyIdeasQuery(thread, kept.replyingTo, kept.kind === "forward", provider),
        );
      return;
    }
    // As `startReply` reads it: the selection when asked.
    const selected = selectedInMessage();
    void qc
      .fetchQuery({
        queryKey: keys.thread(thread),
        queryFn: () => unwrap(commands.threadGet(thread)),
      })
      .then((detail) => {
        const target = replyTarget(detail.messages, selected, undefined, inTrashView);
        if (!target) return;
        return qc.prefetchQuery(aiReplyIdeasQuery(thread, target.message.id, false, provider));
      })
      .catch(() => {});
  };
}

/** The language a conversation is in ("fr"), told on the Mac; null if unknown. */
export function useConversationLanguage(thread: ThreadId | null) {
  return useQuery({
    queryKey: ["conversationLanguage", thread],
    queryFn: () => unwrap(commands.aiConversationLanguage(thread!)),
    enabled: IS_TAURI && thread !== null,
    staleTime: Infinity,
  });
}

/**
 * The translation saved for an email (`translations.ts`), read once when
 * its card first shows in this run; what's asked for after that is kept
 * in `translations.ts`, not here. `cleared` changes when the saved ones
 * are cleared, so they're read again.
 */
export function useSavedTranslation(message: MessageId, cleared: number, enabled: boolean) {
  return useQuery({
    queryKey: ["savedTranslation", message, cleared],
    queryFn: () => unwrap(commands.aiTranslation(message)),
    enabled: IS_TAURI && enabled,
    staleTime: Infinity,
  });
}

/** The languages Apple's translation offers on this Mac. */
export function useTranslationLanguages(enabled: boolean) {
  return useQuery({
    queryKey: ["translationLanguages"],
    queryFn: () => unwrap(commands.aiTranslationLanguages()),
    enabled: IS_TAURI && enabled,
    staleTime: Infinity,
  });
}

/** How AI apps connect to the app, and whether Claude's are (Settings → AI). */
export function useMcpSetup() {
  return useQuery({
    queryKey: ["mcpSetup"],
    queryFn: () => unwrap(commands.mcpSetup()),
    enabled: IS_TAURI,
  });
}

/**
 * What AI apps asked for lately, a page at a time, kept fresh while
 * Settings shows it. Each answer says which page it is, since the page
 * shown stays while the next one loads.
 */
export function useMcpLog(page: number, pageSize: number) {
  return useQuery({
    queryKey: ["mcpLog", page, pageSize],
    queryFn: async () => ({ ...(await unwrap(commands.mcpLog(page * pageSize, pageSize))), page }),
    enabled: IS_TAURI,
    refetchInterval: 5_000,
    // The page shown stays while the next one loads, so the list doesn't blink.
    placeholderData: keepPreviousData,
    // A page left isn't kept: one cached while the log was shorter could
    // look empty when opened again and send the list back a page.
    gcTime: 0,
  });
}

/** Connects Claude Code or Claude Desktop to the app. */
export function useMcpConnect() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (app: "code" | "desktop") =>
      unwrap(app === "code" ? commands.mcpConnectClaudeCode() : commands.mcpConnectClaudeDesktop()),
    onSettled: () => qc.invalidateQueries({ queryKey: ["mcpSetup"] }),
  });
}

/** The ChatGPT models Codex offers (Settings → AI). */
export function useChatgptModels(enabled: boolean) {
  return useQuery({
    queryKey: ["chatgptModels"],
    queryFn: () => unwrap(commands.aiChatgptModels()),
    enabled: IS_TAURI && enabled,
    staleTime: Infinity,
    // Codex refreshes its list online; waits, rather than keeping a list
    // read offline.
    networkMode: "online",
  });
}

/** Requests, tokens and cost per provider, today and over 30 days. */
export function useAiUsage(todayStart: number) {
  return useQuery({
    queryKey: [...keys.aiUsage, todayStart],
    queryFn: () => unwrap(commands.aiUsage(todayStart)),
    enabled: IS_TAURI,
  });
}

/** Marks an account with another colour; every view showing it refreshes. */
export function useSetAccountColor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, color }: { account: AccountId; color: string }) =>
      unwrap(commands.accountSetColor(account, color)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.accounts }),
  });
}

/** Turns an account's notifications on or off (Settings → Accounts). */
export function useSetAccountNotifications() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, on }: { account: AccountId; on: boolean }) =>
      unwrap(commands.accountSetNotifications(account, on)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.accounts }),
  });
}

/**
 * Chooses which of an account's new mail notifies (Settings →
 * Notifications), or with no account, of every account's.
 */
export function useSetNotifyAbout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, about }: { account?: AccountId; about: NotifyAbout }) =>
      account === undefined
        ? unwrap(commands.accountsSetNotifyAbout(about))
        : unwrap(commands.accountSetNotifyAbout(account, about)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.accounts }),
  });
}

/** Back to what notifies by default; the list of people stays. */
export function useRestoreNotifyAbout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(commands.notifyAboutDefaults()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.accounts });
      void qc.invalidateQueries({ queryKey: keys.notifyPeople });
    },
  });
}

/** The people whose mail notifies, for accounts set to People. */
export function useNotifyPeople(enabled = true) {
  return useQuery({
    queryKey: keys.notifyPeople,
    queryFn: () => unwrap(commands.notifyPeopleGet()),
    enabled: IS_TAURI && enabled,
  });
}

/** Adds or removes someone, or turns "People you've written to" on or off. */
export type NotifyPeopleChange = { add: Address } | { remove: string } | { writtenTo: boolean };

export function useChangeNotifyPeople() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: NotifyPeopleChange) => {
      if ("add" in change) return unwrap(commands.notifyPeopleAdd(change.add));
      if ("remove" in change) return unwrap(commands.notifyPeopleRemove(change.remove));
      return unwrap(commands.notifyPeopleSetWrittenTo(change.writtenTo));
    },
    // In order, so the last answer is the last change's.
    scope: { id: "notifyPeople" },
    onSuccess: (people) => qc.setQueryData(keys.notifyPeople, people),
  });
}

/** Whether you've written to this address, from any account. */
export function useWroteTo(email: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.wroteTo(email),
    queryFn: () => unwrap(commands.wroteTo(email)),
    enabled: IS_TAURI && enabled,
    // Asked each time a card opens: you may have written since.
    staleTime: 0,
  });
}

/** Shows an account's mail in All accounts, or leaves it out (Settings → Accounts). */
export function useSetAccountInAll() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, on }: { account: AccountId; on: boolean }) =>
      unwrap(commands.accountSetInAll(account, on)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.accounts });
      // From the start: Unread keeps rows read during a visit (`keepReadRows`).
      void qc.resetQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["subscriptions"] });
    },
  });
}

/** Saves how the AI writing assistant writes for an account. */
export function useSetWritingStyle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, style }: { account: AccountId; style: string }) =>
      unwrap(commands.accountSetWritingStyle(account, style)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.accounts }),
  });
}

/**
 * The meeting invitation in an opened message, if any, with what Google
 * Calendar says. Asked once the message is open (its body, which holds
 * the invitation, is stored by then).
 */
export function useInviteCard(id: MessageId, enabled: boolean) {
  return useQuery({
    queryKey: keys.invite(id),
    queryFn: () => unwrap(commands.inviteCard(id)),
    enabled: IS_TAURI && enabled,
    staleTime: 60_000,
  });
}

/** Yes / No / Maybe, or removing a cancelled event; the card updates. */
export function useInviteAction(id: MessageId) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: Answer | "remove") =>
      unwrap(action === "remove" ? commands.inviteRemove(id) : commands.inviteAnswer(id, action)),
    onSuccess: (card) => qc.setQueryData(keys.invite(id), card),
  });
}

/** Every account's rules (Gmail filters), read from Gmail each time Settings shows them. */
export function useRules() {
  return useQuery({
    queryKey: keys.rules,
    queryFn: () => unwrap(commands.rulesList()),
    enabled: IS_TAURI,
  });
}

/**
 * How many conversations match a rule's criteria now, for the editor.
 * Pass the criteria once typing has paused; null asks nothing.
 */
export function useRuleMatchCount(account: AccountId, criteria: RuleCriteria | null) {
  return useQuery({
    queryKey: keys.ruleMatch(account, criteria!),
    queryFn: () => unwrap(commands.ruleMatchCount(account, criteria!)),
    enabled: IS_TAURI && criteria !== null,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export type RuleSave = {
  accountId: AccountId;
  /** The rule being edited, or null for a new one. */
  filterId: string | null;
  criteria: RuleCriteria;
  actions: RuleActions;
  applyToExisting: boolean;
};

/** Creates or replaces a rule; the rules list refreshes. */
export function useSaveRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (r: RuleSave) =>
      unwrap(
        r.filterId === null
          ? commands.ruleCreate(r.accountId, r.criteria, r.actions, r.applyToExisting)
          : commands.ruleUpdate(r.accountId, r.filterId, r.criteria, r.actions, r.applyToExisting),
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.rules }),
  });
}

export function useDeleteRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, filterId }: { accountId: AccountId; filterId: string }) =>
      unwrap(commands.ruleDelete(accountId, filterId)),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.rules }),
  });
}

/**
 * Every account's vacation responder. Settings shows and edits it; the
 * mail view shows a banner while one is replying. Asked again every few
 * minutes at most (1 quota unit per account).
 */
export function useVacations() {
  return useQuery({
    queryKey: keys.vacations,
    queryFn: () => unwrap(commands.vacationList()),
    enabled: IS_TAURI,
    staleTime: 5 * 60_000,
  });
}

/** Saves an account's vacation responder; the banner follows. */
export function useSaveVacation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, settings }: { account: AccountId; settings: VacationSettings }) =>
      unwrap(commands.vacationSet(account, settings)),
    onSuccess: (saved) =>
      qc.setQueryData<AccountVacation[]>(keys.vacations, (list) =>
        list?.map((v) => (v.accountId === saved.accountId ? saved : v)),
      ),
  });
}

/** Changes one address's signature in Gmail; compose uses it straight away. */
export function useSetSignature() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ account, email, html }: { account: AccountId; email: string; html: string }) =>
      unwrap(commands.signatureSet(account, email, html)),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.identities }),
  });
}

/** Every template, by name (kept on this computer, for all accounts). */
export function useTemplates() {
  return useQuery({
    queryKey: keys.templates,
    queryFn: () => unwrap(commands.templatesList()),
    enabled: IS_TAURI,
  });
}

/** Saved searches, in the sidebar's order. */
export function useSavedSearches() {
  return useQuery({
    queryKey: keys.savedSearches,
    queryFn: () => unwrap(commands.savedSearchesList()),
    enabled: IS_TAURI,
  });
}

/** The number each saved search shows (those the cache can count). */
export function useSavedSearchCounts() {
  return useQuery({
    queryKey: keys.savedSearchCounts,
    queryFn: () => unwrap(commands.savedSearchCounts()),
    enabled: IS_TAURI,
  });
}

/**
 * Runs a change to the saved searches, then reads them and their counts
 * again (whether it worked or not). It resolves once the list has been read
 * again, so what follows sees the change: the window opens a new saved
 * search only when the list has it (one missing from the list counts as
 * deleted).
 */
export function useSavedSearchChange() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.savedSearchCounts });
    // A saved search's list reads its text by its ID: a changed text shows
    // on the next read.
    void qc.invalidateQueries({
      queryKey: ["threads"],
      predicate: ({ queryKey }) => (queryKey[2] as MailView | undefined)?.kind === "savedSearch",
    });
    return qc.invalidateQueries({ queryKey: keys.savedSearches });
  };
  return async <T>(work: Promise<T>): Promise<T> => {
    let result: T;
    try {
      result = await work;
    } catch (e) {
      void refresh();
      throw e;
    }
    await refresh();
    return result;
  };
}

/**
 * Saves a new saved search and puts it in the list held here at once, then
 * reads the list again: if that read fails, the new one is still there, so
 * the window doesn't take it for deleted when it opens it.
 */
export function useCreateSavedSearch() {
  const qc = useQueryClient();
  const change = useSavedSearchChange();
  return (input: SavedSearchInput) =>
    change(
      unwrap(commands.savedSearchCreate(input)).then((created) => {
        qc.setQueryData<SavedSearch[]>(keys.savedSearches, (list) =>
          list && !list.some((s) => s.id === created.id) ? [...list, created] : list,
        );
        return created;
      }),
    );
}

/**
 * Saves a change to one saved search (its name, or its search and
 * accounts) and puts the row Rust gave back in the list held here at once,
 * so the heading, its marks and what Gmail is asked follow what's stored
 * even if reading the list again fails.
 */
export function useUpdateSavedSearch() {
  const qc = useQueryClient();
  const change = useSavedSearchChange();
  return (work: Promise<SavedSearch>) =>
    change(
      work.then((saved) => {
        const before = qc
          .getQueryData<SavedSearch[]>(keys.savedSearches)
          ?.find((s) => s.id === saved.id);
        // A new search or accounts: its list starts again, so rows kept from
        // the old one (a search for unread mail keeps those read) don't stay.
        if (before?.query !== saved.query || before?.account !== saved.account)
          forgetSavedSearchList(qc, saved.id);
        qc.setQueryData<SavedSearch[]>(keys.savedSearches, (list) =>
          list?.map((s) => (s.id === saved.id ? saved : s)),
        );
        return saved;
      }),
    );
}

/**
 * Drops a saved search's list from the cache: its next read starts fresh,
 * with nothing kept from before (deleted, or its search changed).
 */
export function forgetSavedSearchList(qc: QueryClient, id: SavedSearch["id"]) {
  qc.removeQueries({
    queryKey: ["threads"],
    predicate: ({ queryKey }) => {
      const view = queryKey[2] as MailView | undefined;
      return view?.kind === "savedSearch" && view.id === id;
    },
  });
}

/** Saves a template: a new one without `id`. The list is read again after. */
export function useSaveTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: TemplateId | null; input: TemplateInput }) =>
      unwrap(id === null ? commands.templateCreate(input) : commands.templateUpdate(id, input)),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.templates }),
  });
}

/** Deletes, duplicates or marks a template used, then reads the list again. */
export function useTemplateAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
    }: {
      id: TemplateId;
      action: "delete" | "duplicate" | "used";
    }) => {
      if (action === "delete") await unwrap(commands.templateDelete(id));
      else if (action === "duplicate") await unwrap(commands.templateDuplicate(id));
      else await unwrap(commands.templateUsed(id));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.templates }),
  });
}

/**
 * Reads the conversations, the lists and the unread counts again, once no
 * change to mail is waiting for Gmail (`mailChanges`). Before that, Rust
 * doesn't have the later changes yet, and reading would show them undone
 * for a moment; the last change to settle reads them.
 */
export function readAgainWhenIdle(qc: QueryClient) {
  if (mailChanges.busy()) return;
  const cache = qc.getQueryCache();
  for (const queryKey of [["threads"], ["thread"], keys.unreadCounts]) {
    // A first read still on its way may have started before the last
    // change reached Rust, and TanStack answers the refresh with it rather
    // than ask again (it only restarts a read for a query that has data).
    // Cancelling it would fail whoever awaits it (Reply's read of the
    // conversation), so it's asked again once it lands.
    for (const query of cache.findAll({ queryKey }))
      if (query.state.fetchStatus === "fetching" && query.state.data === undefined) {
        const stop = cache.subscribe((event) => {
          if (event.query !== query || event.type !== "updated") return;
          if (event.action.type !== "success" && event.action.type !== "error") return;
          stop();
          if (!mailChanges.busy())
            void qc.invalidateQueries({ queryKey: query.queryKey, exact: true });
        });
      }
    void qc.invalidateQueries({ queryKey });
  }
}

/** Keeps the cache in step with Rust: sync status updates and mail changes. */
export function useMailEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisteners = [
      events.syncStatusEvent.listen((e) => {
        // Every event as it arrives, so a return isn't missed when the
        // next status replaces it before the screen is drawn.
        const before = qc
          .getQueryData<AccountSyncState[]>(keys.syncStates)
          ?.find((s) => s.accountId === e.payload.accountId)?.status;
        signInReturns.see(before, e.payload);
        qc.setQueryData<AccountSyncState[]>(keys.syncStates, (list) =>
          upsertSyncState(list ?? [], e.payload),
        );
      }),
      events.mailChangedEvent.listen((e) => {
        // Lists are cheap local queries, so refresh all of them; while a
        // change to mail waits, the last one to settle does.
        readAgainWhenIdle(qc);
        void qc.invalidateQueries({ queryKey: ["labels"] });
        void qc.invalidateQueries({ queryKey: ["contacts"] });
        void qc.invalidateQueries({ queryKey: ["subscriptions"] });
        // An email moved to Spam or Trash elsewhere loses its shipment
        // card: opened emails are read again the next time they're shown,
        // not now (re-reading the one on screen on every change is wasted).
        void qc.invalidateQueries({ queryKey: ["message"], refetchType: "none" });
        // An open conversation's AI summary and reply ideas are asked
        // again: Rust answers from its cache unless the conversation
        // changed (an email arrived or left; code review R9-02). A request
        // still being written isn't interrupted. Not when only drafts
        // changed (a reply saving as it's typed): both leave drafts out.
        if (e.payload.draftsOnly) return;
        // What a quote or a reopened draft shows depends on where the email
        // it comes from is (moved to Spam or Trash elsewhere, say), and a
        // warning on whether you've written to its sender: cheap local
        // reads, so the ones on screen are read again now.
        void refreshImageRules(qc, { opened: false });
        for (const queryKey of [["aiSummary"], ["aiReplyIdeas"]])
          void qc.invalidateQueries({ queryKey }, { cancelRefetch: false });
      }),
      // Lists found by the Subscriptions fill-in, whether the view is open
      // or not, so it never reopens on an old answer.
      events.subscriptionsFillEvent.listen(() => {
        void qc.invalidateQueries({ queryKey: ["subscriptions"] });
      }),
      // The import's progress, after each email and each piece of a large
      // one. Once it ends, the labels it made are read again, and its report
      // reads the emails it didn't import.
      events.importProgressEvent.listen(({ payload }) => {
        if (isForgotten(payload.id)) return;
        notePace(payload);
        setImportStatus(qc, payload);
        if (payload.state === "done" || payload.state === "stopped") {
          void qc.invalidateQueries({ queryKey: ["labels"] });
          void qc.invalidateQueries({ queryKey: keys.importSkipped(payload.id) });
        }
      }),
      events.accountsChangedEvent.listen(() => {
        void qc.invalidateQueries({ queryKey: keys.accounts });
        // A removed account's saved searches go with it.
        void qc.invalidateQueries({ queryKey: keys.savedSearches });
        // A new sign-in may have added the permission rules need.
        void qc.invalidateQueries({ queryKey: keys.rules });
        // A removed account's From addresses go with it (also when another
        // copy of the app removed it).
        void qc.invalidateQueries({ queryKey: keys.identities });
        void qc.invalidateQueries({ queryKey: keys.smtpIdentities });
        void qc.invalidateQueries({ queryKey: keys.vacations });
      }),
      // A setting or a sender's choice changed in another window (the one it
      // changed in has seen to itself).
      events.settingsChangedEvent.listen(({ payload }) => {
        if (payload.window === windowLabel()) return;
        void qc.invalidateQueries({ queryKey: keys.appSettings });
        void qc.invalidateQueries({ queryKey: keys.notifyPeople });
        void refreshImageRules(qc);
        // Nudges and categories are worked out in Rust from the settings.
        void qc.invalidateQueries({ queryKey: keys.nudgeCounts });
        readAgainWhenIdle(qc);
      }),
      events.identitiesChangedEvent.listen(() => {
        void qc.invalidateQueries({ queryKey: keys.identities });
        void qc.invalidateQueries({ queryKey: keys.smtpIdentities });
        // A new alias can bring a domain inside.
        void qc.invalidateQueries({ queryKey: ["contacts", "outside"] });
      }),
    ];
    return () => {
      for (const u of unlisteners) void u.then((fn) => fn());
    };
  }, [qc]);
}
