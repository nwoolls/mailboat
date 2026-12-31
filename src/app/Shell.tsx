import {
  isLicensed,
  showsSignOutTip,
  showsSubscription,
  SIGN_OUT_TIP,
  SIGN_OUT_TIP_STORAGE_KEY,
} from "../features/license/model/license";
import { SUPPORT, supportBody } from "../features/license/model/support";
import { ISSUES_PAGE } from "../shared/lib/brand";
import { nextOpened, type Opened } from "../features/mailbox/model/readButton";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { commands, events } from "../platform/tauri/bindings";
import type {
  AccountFilter,
  AccountId,
  Category,
  LabelChanged,
  MailView,
  MessageId,
  MessageMeta,
  Template,
  ThreadDetail,
  ThreadId,
  ThreadSummary,
} from "../platform/tauri/bindings";
import {
  CATEGORY_TITLES,
  categoryUnread,
  emptyCategoryNote,
  inboxEmpty,
  anyCategoriesOn,
  inboxTabs,
  stepCategory,
} from "../features/mailbox/model/categories";
import {
  CategoryTabs,
  categoryTabId,
  INBOX_TABPANEL_ID,
} from "../features/mailbox/ui/CategoryTabs";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { IS_TAURI, isNotFound, unwrap } from "../platform/tauri/ipc";
import { indexAccounts, syncAttention } from "../features/accounts/model/accounts";
import { Sidebar } from "../features/accounts/ui/Sidebar";
import {
  clampWidth,
  LAYOUT_STORAGE_KEY,
  LIST_SHARE,
  LIST_WIDTH,
  listShareFor,
  paneMode,
  panelToggleFor,
  parseLayout,
  READER_MIN_WIDTH,
  type SavedLayout,
  SIDEBAR_WIDTH,
  SPLITTER_WIDTH,
} from "../features/layout/model/panes";
import { Splitter } from "../features/layout/ui/Splitter";
import { useElementWidth } from "../features/layout/ui/useElementWidth";
import { useWindowWidth } from "../features/layout/ui/useWindowWidth";
import { OVERFLOW_ORDER } from "../features/layout/model/titleSearch";
import {
  forgetFold,
  panels,
  setSavedReaderOpen,
  setSidebarOpen,
} from "../features/layout/ui/panels";
import { Onboarding } from "../features/onboarding/ui/Onboarding";
import { onboarding, updateProgress } from "../features/onboarding/ui/progress";
import {
  finishedForExistingAccounts,
  showOnboarding,
} from "../features/onboarding/model/onboarding";
import {
  moveKeyboard,
  moveSelection,
  navKeyFor,
  rangeKeyFor,
} from "../features/mailbox/model/listNavigation";
import {
  focusReader,
  inConversation,
  leaveReader,
  pageReader,
  stepEmail,
} from "../features/reader/ui/readerKeys";
import { stepFind } from "../features/reader/ui/useFind";
import { isEditable } from "../shared/lib/editable";
import { listenThenDrain } from "../shared/lib/listenThenDrain";
import { watchPageSelection } from "../shared/lib/pageSelection";
import {
  actionTargets,
  type Checked,
  NONE,
  prune,
  menuTargets,
  rangeBetween,
  rangeChecked,
  toggleChecked,
  unpick,
} from "../features/mailbox/model/multiSelect";
import {
  actionMessage,
  inverse,
  actionVerb,
  partlyRefusedMessage,
  undoActions,
  labelState,
  undoMessage,
  undoneByEmail,
  undoVerb,
  leavingAfterUndo,
  moveTo,
  labelToggle,
  leavesView,
  rowLeavesView,
  moveAfterRemoval,
  nextAfterRemoval,
  selectionAfterUndo,
  type ThreadAction,
  withoutLeaving,
  deleteKeyAction,
  markPartlyTrashed,
  toggleFor,
} from "../features/mailbox/model/threadActions";
import { LabelPicker } from "../features/mailbox/ui/LabelPicker";
import { MoveMenu } from "../features/mailbox/ui/MoveMenu";
import { ShortcutsHelp } from "../features/mailbox/ui/ShortcutsHelp";
import { GO_TO_MS, goToView } from "../features/mailbox/model/shortcuts";
import { useOlderMail, useRetryWhenSignedBackIn } from "../features/mailbox/ui/useOlderMail";
import { type ActionDone, useThreadAction } from "../features/mailbox/ui/useThreadAction";
import { anchorBelow, Menu, type MenuAnchor, MenuItem, MenuSeparator } from "../shared/ui/Menu";
import { MoreIcon } from "../shared/ui/icons";
import { commandIcon } from "./commandIcons";
import { newestUndo, runToast, showToast } from "../shared/lib/toast";
import { Toasts } from "../shared/ui/Toasts";
import {
  ALL_INBOXES,
  inAllAccounts,
  type Selection,
  selectionKey,
  selectionNeedsAccount,
  selectionTitle,
  spansAccounts,
  staysOnFolderClick,
  systemSelection,
  requestedSelection,
} from "../features/mailbox/model/views";
import { emptyStateFor, emptyStateKey, isFirstSync } from "../features/mailbox/model/emptyState";
import { EmptyState } from "../features/mailbox/ui/EmptyState";
import { EmptySpamButton } from "../features/mailbox/ui/EmptySpamButton";
import { SCREENSAVER_EVENT, SCREENSAVERS } from "../features/screensaver/model/catalog";
import { viewingPrefs } from "../features/mailbox/ui/viewingPrefs";
import { ThreadList } from "../features/mailbox/ui/ThreadList";
import type { PersonActions } from "../features/reader/ui/PersonCard";
import {
  type EmailRef,
  emailAnchor,
  shownEmailAnchor,
  keepUnread,
  openEmail,
  refoldEmail,
  openReactions,
  outlinedEmail,
  ThreadReader,
} from "../features/reader/ui/ThreadReader";
import { destinations } from "../features/palette/model/destinations";
import { CommandPalette } from "../features/palette/ui/CommandPalette";
import { paletteItems } from "./paletteItems";
import {
  appCommands,
  type CommandId,
  conversationCommands,
  labelableRows,
  isCommandId,
  MENU_BAR,
  menuBarSpecs,
  type MenuState,
  menuStates,
  moreMenu,
} from "../features/commands/model/commands";
import { criteriaLikeThreads, senderToBlock } from "../features/rules/model/likeThis";
import { BlockSenderDialog } from "../features/rules/ui/BlockSenderDialog";
import { RuleEditor, type RuleEditorTarget } from "../features/rules/ui/RuleEditor";
import { PrintView } from "../features/reader/ui/PrintView";
import { ShowOriginalDialog } from "../features/reader/ui/ShowOriginalDialog";
import { UnsubscribeDialog } from "../features/reader/ui/Unsubscribe";
import { VacationBanner } from "../features/vacation/ui/VacationBanner";
import { EndedBanner } from "../features/license/ui/EndedBanner";
import type { SettingsSectionId } from "../features/settings/model/sections";
import { SettingsNav } from "../features/settings/ui/SettingsNav";
import { SettingsPage } from "../features/settings/ui/SettingsPage";
import { senderSearch } from "../features/subscriptions/model/subscriptions";
import { SubscriptionsPage } from "../features/subscriptions/ui/SubscriptionsPage";
import { SettingsTitleBar } from "../features/settings/ui/SettingsTitleBar";
import { accountForNew, type Draft } from "../features/compose/model/draft";
import { type ComposeEntry, openCardEntry } from "../features/compose/model/composeState";
import { ComposeCard } from "../features/compose/ui/ComposeCard";
import { useSignIn } from "../features/accounts/ui/useSignIn";
import { SignedOutNotices, useSignedOutNotices } from "../features/accounts/ui/SignedOutNotices";
import { CodeNotices } from "../features/codes/ui/CodeNotices";
import { RequiredUpdateNotice, UpdateNotice } from "../features/updates/ui/UpdateNotice";
import { WhatsNewSheet } from "../features/updates/ui/WhatsNewSheet";
import { openWhatsNew } from "../features/updates/ui/whatsNewStore";
import { CacheResetNotice } from "../features/cache/ui/CacheResetNotice";
import { useUpdateEvents } from "../features/updates/ui/updateStore";
import { MinimizedTabs } from "../features/compose/ui/MinimizedTabs";
import { ImportSheet } from "../features/import/ui/ImportSheet";
import { ImportTab } from "../features/import/ui/ImportTab";
import { openImport } from "../features/import/ui/importStore";
import { ReplyArea } from "../features/compose/ui/ReplyArea";
import { asEditorHtml } from "../features/compose/ui/RichEditor";
import { SaveAsTemplateDialog } from "../features/templates/ui/ComposerTemplates";
import {
  restoreKeptDrafts,
  resumeThreadDraft,
  useCardSpot,
  useComposeActions,
  useComposeState,
  minimizeOpenCard,
  replyKeptIn,
} from "../features/compose/ui/useCompose";
import { useDismissedNudges } from "../shared/lib/dismissedNudges";
import { withoutDismissed } from "../features/mailbox/model/nudges";
import { useFeatureFlags } from "../shared/lib/featureFlags";
import { accelMatches, imeKey, IS_MAC, primaryKey } from "../shared/lib/platform";
import { focusSearch, SEARCH_INPUT_ID } from "./TitleSearch";
import { hasAccountTerm } from "../features/search/model/builder";
import { rememberSearch } from "../features/search/ui/history";
import {
  LABEL_BUTTON_ID,
  MORE_BUTTON_ID,
  MOVE_BUTTON_ID,
  Toolbar,
  type ToolbarActions,
} from "./Toolbar";

import {
  keys,
  useAccounts,
  useAiStatus,
  useAppSettings,
  useCategoryCounts,
  useIdentities,
  useLabels,
  useMailEvents,
  useNudgeCounts,
  useOAuthSetup,
  usePrefetchAiReplyIdeas,
  useCreateSavedSearch,
  useUpdateSavedSearch,
  useSavedSearches,
  useSyncStates,
  useTemplates,
  useThread,
  useThreads,
  useAppInfo,
  useLicense,
} from "../shared/lib/queries";
import type {
  NewEmailEvent,
  NewEmailTask,
  RefusedEmailEvent,
  RefusedEmailTask,
  SavedSearch,
} from "../platform/tauri/bindings";
import { type EmailForm, newestEmail } from "../features/emailForms/model/emailForm";
import { useSendLater, type Waiting } from "../features/emailForms/ui/useSendLater";
import { EventDialog } from "../features/events/ui/EventDialog";
import { EVENTS } from "../features/events/ui/sending";
import { TASKS } from "../features/tasks/ui/sending";
import { TaskDialog } from "../features/tasks/ui/TaskDialog";
import {
  draftSelection,
  keepsRead,
  keepsReadRowsOf,
  savedTitle,
  defaultAccount,
  savedSearchFor,
  SAVED_SEARCHES_FOLD,
  savedSelection,
  suggestedName,
} from "../features/savedSearches/model/savedSearches";
import {
  type SavedSearchDialogMode,
  SavedSearchDialog,
} from "../features/savedSearches/ui/SavedSearchDialog";
import { BookmarkIcon, SavedSearchIcon } from "../shared/ui/icons";
import {
  TEMPLATE_SETTINGS_EVENT,
  type TemplateSettingsTarget,
} from "../features/templates/ui/TemplatePicker";
import { aiChoices, canSummarize, canWrite, fillsIn } from "../features/ai/model/providers";
import { openAssistantForNextReply } from "../features/ai/ui/assistantOpen";
import { requestSummary } from "../features/ai/ui/summaryRequests";
import { translateInMessage, translateMessage } from "../features/ai/ui/translations";
import {
  EMAIL_ACTIONS,
  type EmailAction,
  emailActionApplies,
  emailStillOpen,
} from "../features/reader/model/emailActions";
import {
  type EmailChange,
  deleteTakesConversation,
  emailChangeMessage,
  emailChangeVerb,
  undoEmailChange,
  unreadFromHere,
} from "../features/reader/model/emailChanges";
import { useEmailChange } from "../features/reader/ui/useEmailChange";
import { EMAIL_ACTION_ICONS } from "../features/reader/ui/EmailActions";
import { selectedInMessage } from "../features/reader/ui/MessageFrame";

/**
 * What the label picker opens under: the Labels button, or the More button
 * once Labels has moved into its menu for want of room.
 */
function labelPickerButton(): HTMLElement | null {
  return document.getElementById(LABEL_BUTTON_ID) ?? document.getElementById(MORE_BUTTON_ID);
}

/** What Move to opens under, as `labelPickerButton`. */
function moveMenuButton(): HTMLElement | null {
  return document.getElementById(MOVE_BUTTON_ID) ?? document.getElementById(MORE_BUTTON_ID);
}

/**
 * Whether Return opens the chosen conversation from where the key was
 * pressed: nothing focused, or the conversation list itself (focused on
 * going back from a conversation that filled the window). A focused button
 * or link keeps Return for itself.
 */
/** The conversation list, which takes the keyboard. */
const CONVERSATION_LIST = '[role="listbox"][aria-label="Conversations"]';

function enterOpens(target: EventTarget | null): boolean {
  return (
    target === document.body || (target instanceof HTMLElement && target.matches(CONVERSATION_LIST))
  );
}

/**
 * A file dropped outside a composer does nothing. (With Tauri's own file
 * drop turned off so composers can take files, the web view would
 * otherwise open the file in place of the app.)
 *
 * While files are dragged over the window, the frames mail is shown in (an
 * email; a composer's signature and quoted message) let the pointer through
 * (`:root[data-file-drag]`), so the drag reaches what's under them: the
 * composer, which takes the files, or the page, which ignores them. A frame
 * runs no scripts, so nothing in it could see the drop, and the web view
 * opened the file in place of the whole app (owner, 2026-11-19: a PDF
 * dropped on a reply's signature). The drag sends `dragover` every few
 * dozen milliseconds, so a pause means it has left the window.
 */
function useIgnoreStrayDrops() {
  useEffect(() => {
    const root = document.documentElement;
    let timer = 0;
    const done = () => {
      window.clearTimeout(timer);
      delete root.dataset.fileDrag;
    };
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      root.dataset.fileDrag = "";
      window.clearTimeout(timer);
      timer = window.setTimeout(done, FILE_DRAG_PAUSE_MS);
    };
    const drop = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
      done();
    };
    window.addEventListener("dragenter", over, true);
    window.addEventListener("dragover", over, true);
    window.addEventListener("drop", drop, true);
    window.addEventListener("dragend", done, true);
    return () => {
      done();
      window.removeEventListener("dragenter", over, true);
      window.removeEventListener("dragover", over, true);
      window.removeEventListener("drop", drop, true);
      window.removeEventListener("dragend", done, true);
    };
  }, []);
}

/** How long without a `dragover` before a file drag counts as gone. */
const FILE_DRAG_PAUSE_MS = 400;

/** Send and archive: how long "Message sent" waits for the archive, to say both. */
const ARCHIVE_WAIT_MS = 3000;
/** How long the search text must stay the same before Gmail is asked. */
const SEARCH_SETTLE_MS = 700;

/** `value` once it has stayed the same for `ms` (until then, the previous one). */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** PageDown / PageUp: how many rows a screenful of the list is (less one, to keep context). */
function listPageRows(): number {
  const list = document.querySelector<HTMLElement>('[role=listbox][aria-label="Conversations"]');
  const row = list?.querySelector<HTMLElement>("[role=option]");
  // Rows are 4px apart.
  if (!list || !row) return 10;
  return Math.max(1, Math.floor(list.clientHeight / (row.offsetHeight + 4)) - 1);
}

/** The text of an inline reply (`ReplyArea`), not its other fields. */
function inReplyText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.isContentEditable &&
    target.closest("[data-inline-reply]") !== null
  );
}

/**
 * The sidebar peek's timing: how long the pointer rests on the sidebar
 * button before it opens (so passing over the button doesn't open it),
 * how long after the pointer leaves that it closes (time to cross the gap
 * between the button and the panel), and how long it takes to slide out
 * (`peek-out` in index.css; sliding in is `peek-in`).
 */
const PEEK_OPEN_MS = 300;
const PEEK_CLOSE_MS = 280;
const PEEK_SLIDE_OUT_MS = 120;
/** Docking (the button clicked while peeking): as long as the panel slide
 * (`--motion-panel-duration`), so the two finish together. */
const PEEK_DOCK_MS = 220;

/** "docking": the button was clicked while peeking; the peek glides into
 * the sidebar's place as the sidebar opens under it, then goes. */
type Peek = "closed" | "open" | "leaving" | "docking";

/**
 * Save as template from an email you sent: how many have been asked for.
 * Only the latest one opens the dialog, and each opens a fresh one (review:
 * two on their way mixed one email's name with another's text).
 */
let templateRuns = 0;

const undoFailed = ({ verb, error }: { verb: string; error: Error }) =>
  showToast({ tone: "error", message: `Couldn’t ${verb}: ${error.message}` });

export function Shell() {
  useMailEvents();
  useUpdateEvents();
  useEffect(() => void restoreKeptDrafts(), []);
  useIgnoreStrayDrops();
  const accountsQuery = useAccounts();
  const setup = useOAuthSetup();
  const onboardingProgress = onboarding.use();
  const syncStates = useSyncStates().data ?? [];
  // One browser sign-in at a time, for the sidebar and the signed-out notice.
  const signIn = useSignIn();
  const firstSyncing = syncStates.some(isFirstSync);
  const labels = useLabels({ kind: "all" }).data ?? [];
  const flags = useFeatureFlags();
  const accountList = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  // Someone who had accounts before onboarding existed is recorded as past
  // it as soon as they are seen with accounts, so removing every account
  // later (however it happens) doesn't start it.
  const pastOnboarding = finishedForExistingAccounts(accountList.length, onboardingProgress);
  useEffect(() => {
    if (pastOnboarding) updateProgress(pastOnboarding);
  }, [pastOnboarding]);
  const signedOutNotices = useSignedOutNotices(accountList, syncStates);
  const accounts = useMemo(() => indexAccounts(accountList), [accountList]);
  const identities = useIdentities().data ?? [];
  const compose = useComposeActions(accountList);
  const composeState = useComposeState();
  const openCard = openCardEntry(composeState);
  const cardSpot = useCardSpot();

  // Until the user picks a view: every account's Inbox, or the inbox itself when
  // there is only one account.
  const [chosen, setChosen] = useState<Selection | null>(null);
  const savedSearchList = useSavedSearches().data;
  const nudgeCounts = useNudgeCounts().data;
  const dismissedNudges = useDismissedNudges();
  const savedGone = (id: number) =>
    savedSearchList !== undefined && !savedSearchList.some((s) => s.id === id);
  // A saved search deleted (from its menu, or with its account) while it's
  // shown: back to the Inbox. Adjusted during render, from what the list
  // says now, so a deletion that answers late can't move a window that has
  // gone elsewhere meanwhile.
  const shownSavedGone = chosen?.view.kind === "savedSearch" && savedGone(chosen.view.id);
  if (shownSavedGone) setChosen(null);
  // So does a folder of an account that's no longer in use (turned off in
  // Settings → Accounts).
  const shownAccounts = chosen?.accounts;
  if (
    shownAccounts?.kind === "only" &&
    accountsQuery.data &&
    !shownAccounts.ids.some((id) => accountList.some((a) => a.id === id))
  )
    setChosen(null);
  const onlyAccount = accountList.length === 1 ? accountList[0] : undefined;
  const baseSelection =
    chosen ?? (onlyAccount ? systemSelection("inbox", onlyAccount.id) : ALL_INBOXES);
  const [search, setSearch] = useState("");
  // A saved search whose search is being changed in the search box
  // (its menu's Edit search): the list shows what it will show.
  const [editingSearch, setEditingSearch] = useState<SavedSearch | null>(null);
  // The accounts it will cover once saved: its own, or as the edit bar's
  // picker changes them (null: every account).
  const [editAccount, setEditAccount] = useState<AccountId | null>(null);
  // The saved search being edited was deleted, or the account picked for it
  // removed: the edit ends, or goes back to every account (as above).
  if (editingSearch && savedGone(editingSearch.id)) {
    setEditingSearch(null);
    setSearch("");
  }
  if (editAccount !== null && accountsQuery.data && !accountList.some((a) => a.id === editAccount))
    setEditAccount(null);

  const savedSearches = savedSearchList ?? [];
  const createSaved = useCreateSavedSearch();
  const updateSaved = useUpdateSavedSearch();
  // Saving a search as a saved search (or Save as new while editing one).
  const [savedDialog, setSavedDialog] = useState<SavedSearchDialogMode | null>(null);
  const [searchOptionsOpen, setSearchOptionsOpen] = useState(false);
  const [savedBusy, setSavedBusy] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const { searchSpamTrash, markRead } = viewingPrefs.use();
  // Inbox categories (Settings → Viewing). As soon as the settings say an
  // account the Inbox shows has them on, the list is a category (Primary
  // first), so the whole Inbox never shows in its place. The tabs show
  // once the counts are known, so they don't show and go at once, and not
  // at Inbox zero (every category empty), which is the Inbox's own "All
  // caught up".
  // The Inbox waits for the settings, which say whether it's split (an
  // error reading them counts as known: not split).
  const appSettingsQuery = useAppSettings();
  const inboxCategorySettings = appSettingsQuery.data?.inboxCategories;
  const settingsKnown = !appSettingsQuery.isPending;
  const accountIds = accountList.map((a) => a.id);
  const categoryCountsQuery = useCategoryCounts(
    anyCategoriesOn(inboxCategorySettings ?? [], accountIds),
  );
  const categoryCounts = categoryCountsQuery.data;
  // The accounts its folder covers, for its category tabs and their counts.
  const allCounted = useMemo(() => inAllAccounts(accountList, { kind: "all" }), [accountList]);
  const countedAccounts =
    baseSelection.accounts.kind === "all" ? allCounted : baseSelection.accounts;
  const allTabs = search.trim()
    ? null
    : inboxTabs(baseSelection.view, countedAccounts, inboxCategorySettings ?? [], accountIds);
  // Kept as the same array while its tabs are the same, for the listeners.
  const tabsKey =
    allTabs && categoryCounts && !inboxEmpty(categoryCounts, countedAccounts)
      ? allTabs.join(",")
      : "";
  const tabs = useMemo(() => (tabsKey ? (tabsKey.split(",") as Category[]) : null), [tabsKey]);
  // The open tab, for the folder it was picked in: another folder, or the
  // tab going away, opens Primary again.
  const [categoryPick, setCategoryPick] = useState<{ key: string; category: Category } | null>(
    null,
  );
  // At Inbox zero the tabs go, and so does the pick: the next email opens
  // on Primary, not on the tab last open. Adjusted during render.
  if (categoryPick && allTabs && categoryCounts && !tabs) setCategoryPick(null);
  const openCategory: Category =
    categoryPick &&
    categoryPick.key === selectionKey(baseSelection) &&
    tabs?.includes(categoryPick.category)
      ? categoryPick.category
      : "primary";
  // The counts are asked for, not in yet: an empty tab isn't "All caught
  // up" until they say the whole Inbox is empty.
  const countsPending = !!allTabs && !categoryCounts && !categoryCountsQuery.isError;
  // A saved search being edited covers the account picked for it, unless
  // its text names its own (`account:`): then it covers those, and is
  // stored for every account, as one saved from the search box is.
  const editQuery = editingSearch ? search.trim() || editingSearch.query : "";
  const editScope = hasAccountTerm(editQuery) ? null : editAccount;
  const selection: Selection = editingSearch
    ? // What it will show: the search as typed (or as it was, while the
      // box is empty), over the accounts picked.
      draftSelection(editQuery, editScope)
    : search.trim()
      ? {
          // A search that names its accounts (`account:`) covers those,
          // whichever the sidebar picks.
          accounts: hasAccountTerm(search) ? { kind: "all" } : baseSelection.accounts,
          view: { kind: "search", text: search.trim(), withSpamTrash: searchSpamTrash },
        }
      : allTabs
        ? {
            accounts: baseSelection.accounts,
            view: { kind: "inboxCategory", category: openCategory },
          }
        : baseSelection;

  const showAccount = spansAccounts(selection, accountList.length);
  // The reader folds a conversation's emails outside the Trash here, and
  // a reply answers one it shows.
  const inTrashView = selection.view.kind === "system" && selection.view.label === "trash";

  const inboxShown =
    !search.trim() && baseSelection.view.kind === "system" && baseSelection.view.label === "inbox";
  // A saved search for unread mail keeps what's read during a visit, as
  // Unread does (the text being edited too).
  const keepsReadHere = keepsReadRowsOf(selection.view, savedSearches);
  // The conversations of a Send and archive still on its way.
  const [sentAway, setSentAway] = useState<readonly { thread: ThreadId }[]>([]);
  const threadsQuery = useThreads(selection, settingsKnown || !inboxShown, keepsReadHere);
  // In the Trash, a conversation only partly there gets no Trash action
  // (`markPartlyTrashed`). While the list still shows the previous view's
  // rows, that view isn't known (it may be the Trash), so none of them
  // that isn't wholly in the Trash gets one until the view's own rows come.
  const standingIn = threadsQuery.isPlaceholderData;
  const threads = useMemo(
    () =>
      withoutLeaving(
        withoutDismissed(
          markPartlyTrashed(
            threadsQuery.data?.pages.flatMap((p) => p.threads) ?? [],
            inTrashView || standingIn,
          ),
          dismissedNudges,
          selection.view,
        ),
        new Set(sentAway.map((a) => a.thread)),
        selection.view,
      ),
    [threadsQuery.data, inTrashView, standingIn, dismissedNudges, sentAway, selection.view],
  );
  // Past the last cached page, ask Gmail for older mail. Not while the
  // list is refreshing or standing in for the previous view.
  // A saved search pages as its text and accounts as the window has them,
  // so what's asked and what's remembered of the answer are the same.
  const pagedSaved = savedSearchFor(selection, savedSearches);
  const older = useOlderMail(
    selection,
    pagedSaved ? draftSelection(pagedSaved.query, pagedSaved.account) : selection,
  );
  // A view's saved list can be from before mail moved into it: opening it
  // showed that list, empty, for a moment, so the empty state (the sky, say)
  // flashed before the mail (owner, 2026-11-19). While the view is being
  // read again after it was opened, an empty list isn't trusted. If the list
  // showed an empty state just before, that one stays (its words too) until
  // the read is done; rows shown since forget it, and so does Gmail's
  // footer, which an empty list shows instead of its empty state
  // (`ThreadList`). Otherwise the list waits, blank for a moment. Only while
  // that read is in progress: a view still fresh isn't read again (the app
  // keeps data fresh 30 s), and waiting for a read that never came left the
  // list blank (owner, the same day). A refresh while the view stays open
  // doesn't count, so an empty view doesn't blink.
  const readHere =
    !threadsQuery.isPending && (threadsQuery.isFetchedAfterMount || !threadsQuery.isFetching);
  // A search typed in the box (or a saved search's text being edited).
  const typed = selection.view.kind === "search" || editingSearch !== null;
  // Not while a saved search's text is being edited with the box emptied:
  // there's no text to ask Gmail for yet.
  const emptyDraft = editingSearch !== null && !search.trim();
  // A typed search the cache can't answer on its own (`subject:`, say)
  // often finds nothing here, and Gmail is asked only once the text stops
  // changing. Until Gmail has answered, an empty list says Gmail is being
  // searched, not "No matches": that flashed for about a second each time
  // the search changed (2026-12-14). Offline, Gmail can't be asked, so the
  // list says what the cache found. While the next search's own answer is
  // on its way, the last one's empty page stands in, and the line stays
  // rather than blinking off with each letter typed.
  const online = useSyncExternalStore(
    (changed) => onlineManager.subscribe(changed),
    () => onlineManager.isOnline(),
  );
  const gmailToCome =
    online &&
    typed &&
    !emptyDraft &&
    threads.length === 0 &&
    !threadsQuery.isPending &&
    !threadsQuery.hasNextPage &&
    older.available;
  const shownOlder = emptyDraft
    ? { ...older, status: "idle" as const, retry: () => {} }
    : gmailToCome
      ? { ...older, status: "loading" as const }
      : older;
  useRetryWhenSignedBackIn(shownOlder);
  const footer = shownOlder.status !== "idle";
  const settledEmpty = readHere && threads.length === 0 && !footer ? selection.view : null;
  const [lastEmpty, setLastEmpty] = useState<MailView | null>(null);
  const nextEmpty = readHere ? settledEmpty : threads.length > 0 || footer ? null : lastEmpty;
  if (JSON.stringify(lastEmpty) !== JSON.stringify(nextEmpty)) setLastEmpty(nextEmpty);
  const notReadYet = !readHere && threads.length === 0;
  const waitForRead = notReadYet && lastEmpty === null;
  const emptyView = notReadYet && lastEmpty ? lastEmpty : selection.view;
  // An empty category, while other tabs still have mail: where the rest is,
  // and a button to the first tab with unread mail (no nod: the Inbox
  // isn't empty).
  const categoryNote =
    emptyView.kind === "inboxCategory" && tabs
      ? emptyCategoryNote(categoryCounts ?? [], countedAccounts, tabs, emptyView.category)
      : null;
  // Without tabs (Inbox zero, or the counts not in yet), an empty category
  // is the empty Inbox: "All caught up".
  const baseEmpty = emptyStateFor(
    emptyView.kind === "inboxCategory" && !tabs ? { kind: "system", label: "inbox" } : emptyView,
    firstSyncing,
    accountList.length === 0,
  );
  const emptyState =
    categoryNote && baseEmpty.icon === "inbox" && !firstSyncing
      ? { ...baseEmpty, title: categoryNote.title, detail: categoryNote.detail }
      : baseEmpty;
  const goToTab = categoryNote?.goTo;
  const emptyAction =
    goToTab && emptyState !== baseEmpty
      ? { label: `Show ${CATEGORY_TITLES[goToTab]}`, run: () => showCategory(goToTab) }
      : undefined;
  // In Unread, and in a saved search for unread mail, conversations read
  // during a visit stay, shown as read, until the view changes
  // (unreadList.ts keeps them in the list's data). Leaving the view forgets
  // its list, so the next visit lists only what is unread.
  const inUnread = selection.view.kind === "system" && selection.view.label === "unread";
  const keptKey = inUnread || keepsReadHere ? selectionKey(selection) : null;
  const queryClient = useQueryClient();
  useEffect(() => {
    queryClient.removeQueries({
      queryKey: ["threads"],
      predicate: ({ queryKey }) => {
        if (queryKey[1] === keptKey) return false;
        const view = queryKey[2] as MailView | undefined;
        return view !== undefined && keepsRead(view, savedSearchList ?? []);
      },
    });
  }, [keptKey, queryClient, savedSearchList]);
  const [selectedId, setSelectedId] = useState<ThreadId | null>(null);
  // The row selected without being previewed: closed with Esc, or moved
  // to with j/k while no preview shows. It stays highlighted, the buttons
  // and keys act on it, and Enter or `o` previews it. Previewing any
  // conversation (or leaving the view) drops it.
  const [cursorState, setCursorId] = useState<ThreadId | null>(null);
  if (selectedId !== null && cursorState !== null) setCursorId(null);
  // Leaving a deleted saved search closes its conversation, as going to
  // another folder does.
  if (shownSavedGone && (selectedId !== null || cursorState !== null)) {
    setSelectedId(null);
    setCursorId(null);
  }
  // The open conversation gone from the cache (Settings → Advanced → Clear
  // the cache, or a sync that removed it) closes, rather than leaving the
  // reader saying it wasn't found. Its ID never comes back as another
  // conversation (`store::NEXT_THREAD_ID`).
  const selectedThread = useThread(selectedId);
  if (selectedId !== null && isNotFound(selectedThread.error)) setSelectedId(null);
  const cursorId = threads.some((t) => t.id === cursorState) ? cursorState : null;
  // The conversation the buttons and keys act on: previewed or not.
  const chosenId = selectedId ?? cursorId;

  // The open conversation as of the last render, for actions to remember
  // what was open when they ran (Undo goes back to it).
  const openNow = useRef<ThreadId | null>(null);
  useEffect(() => {
    openNow.current = selectedId;
  });
  // The last conversation opened, kept while the reader slides closed so it
  // doesn't empty out mid-animation. Updated during render, not in an effect.
  const [shownId, setShownId] = useState<ThreadId | null>(null);
  // Conversations picked with ⌘/⇧-click or `x`, on top of the open one.
  // Picks that left the list (archived, trashed, …) are dropped here,
  // during render, rather than in an effect.
  const [checkedState, setChecked] = useState<Checked>(NONE);
  const checked = prune(checkedState, threads);
  const [rangeEndState, setRangeEnd] = useState<ThreadId | null>(null);
  const rangeEnd = rangeEndState !== null && checked.has(rangeEndState) ? rangeEndState : null;
  const targets = actionTargets(threads, checked, chosenId);
  const [labelAnchor, setLabelAnchor] = useState<MenuAnchor | null>(null);
  // A conversation's right-click menu, at the pointer.
  // A conversation's right-click menu: where, and which row was clicked.
  // It never opens the row (see `menuTargets`).
  const [rowMenu, setRowMenu] = useState<{ at: MenuAnchor; clicked: ThreadId } | null>(null);
  // The label picker opened from that menu acts on the menu's rows.
  const [labelFor, setLabelFor] = useState<ThreadId[] | null>(null);
  // Move to, and the right-clicked rows it acts on (null: the chosen ones,
  // with the menu following its button).
  const [moveMenu, setMoveMenu] = useState<{ anchor: MenuAnchor; ids: ThreadId[] | null } | null>(
    null,
  );
  // The toolbar's More menu, under its button.
  const [moreAnchor, setMoreAnchor] = useState<MenuAnchor | null>(null);
  // A rule being made from mail ("Filter messages like these").
  const [ruleEditor, setRuleEditor] = useState<RuleEditorTarget | null>(null);
  // Save as template from an email you sent: its copy, as Send again has
  // it, with its request's number (`templateRuns`).
  const [templateFrom, setTemplateFrom] = useState<{ run: number; draft: Draft } | null>(null);
  // The conversation whose original is shown, and the email to start on
  // (an email's own menu; else its newest).
  const [originalFor, setOriginalFor] = useState<{
    threadId: ThreadId;
    messageId?: MessageId;
  } | null>(null);
  // The email whose mailing list is being left, while its dialog asks.
  const [unsubscribeFor, setUnsubscribeFor] = useState<EmailRef | null>(null);
  // The task and event forms to show, one at a time: one the person opened,
  // then any whose task or event couldn't be added.
  const [emailForms, setEmailForms] = useState<OpenForm[]>([]);
  // The conversation being printed (`run` tells two prints of it apart).
  const [printFor, setPrintFor] = useState<{
    threadId: ThreadId;
    messageId?: MessageId;
    run: number;
  } | null>(null);
  // A sender about to be blocked (a rule sending their mail to the Trash).
  const [blocking, setBlocking] = useState<{ accountId: AccountId; email: string } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // The email outlined when ⌘K opened, for its "This email" actions. Kept
  // until the palette closes: ⌘K is also the menu bar's key, and a second
  // call once the palette has focus finds no outline.
  const [paletteEmail, setPaletteEmail] = useState<EmailRef | null>(null);
  // The email whose labels are being chosen ("Label this email…"), and
  // where its picker opens.
  const [emailLabels, setEmailLabels] = useState<{ email: EmailRef; anchor: MenuAnchor } | null>(
    null,
  );
  const openPalette = useCallback(() => {
    const outlined = outlinedEmail();
    setPaletteEmail((kept) => outlined ?? kept);
    setPaletteOpen(true);
  }, [setPaletteOpen, setPaletteEmail]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // The Settings page's section while it's open. The mail stays mounted
  // underneath (hidden), so closing returns to it exactly as it was.
  const [settings, setSettings] = useState<SettingsSectionId | null>(null);
  // The Subscriptions view, over these accounts, in the list and reader's
  // place (owner, 2026-12-17: mockup A). Going to any folder, a search or
  // Settings closes it.
  const [subscriptions, setSubscriptions] = useState<AccountFilter | null>(null);
  const openSettings = useCallback(() => {
    setSubscriptions(null);
    setSettings((open) => open ?? "general");
  }, []);
  const license = useLicense().data;
  const appVersion = useAppInfo().data?.version;
  const subscription = showsSubscription(license);
  // A section not listed in this build (a saved Subscription, in a build
  // without the paid option) shows General instead.
  const shownSection = settings === "subscription" && !subscription ? "general" : settings;
  // Settings → Templates, asked for by the composer or ⌘K: the template to
  // open in its editor ("new" for a new one), once.
  const [templateTarget, setTemplateTarget] = useState<TemplateSettingsTarget>({ edit: null });
  const openTemplates = useCallback((target: TemplateSettingsTarget) => {
    setTemplateTarget(target);
    setSubscriptions(null);
    setSettings("templates");
  }, []);
  useEffect(() => {
    const open = (e: Event) => openTemplates((e as CustomEvent<TemplateSettingsTarget>).detail);
    window.addEventListener(TEMPLATE_SETTINGS_EVENT, open);
    return () => window.removeEventListener(TEMPLATE_SETTINGS_EVENT, open);
  }, [openTemplates]);
  const templates = useTemplates().data;
  // Settings → Subscription with its key field open, asked for by the
  // banner shown once the paid route has stopped; once.
  const [keyWanted, setKeyWanted] = useState(false);
  // Leaving Subscription (another section, or Settings closed) drops it, so
  // coming back later never opens the field unasked. Adjusting state while
  // rendering is React's way to follow other state (as in
  // `useSignedOutNotices`); it settles at once.
  if (keyWanted && settings !== "subscription") setKeyWanted(false);
  // The tip under the signed-out notice, on the free route, until "Don't
  // show this again" (kept in this window's storage, as the layout is).
  const [tipHidden, setTipHidden] = useState(
    () => localStorage.getItem(SIGN_OUT_TIP_STORAGE_KEY) !== null,
  );
  const hideTip = useCallback(() => {
    localStorage.setItem(SIGN_OUT_TIP_STORAGE_KEY, "1");
    setTipHidden(true);
  }, []);
  const compareRoutes = useCallback(() => {
    setSubscriptions(null);
    setSettings("subscription");
  }, []);
  const enterKey = useCallback(() => {
    setKeyWanted(true);
    setSubscriptions(null);
    setSettings("subscription");
  }, []);
  // The app → Settings… (⌘,) in the menu bar.
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisten = events.openSettingsEvent.listen(openSettings);
    return () => void unlisten.then((fn) => fn());
  }, [openSettings]);
  // Settings covers the mail, so a message being written folds into its
  // tab at the bottom rather than floating over the Settings page.
  // Subscriptions covers it the same way.
  const settingsOpen = settings !== null;
  const subscriptionsOpen = subscriptions !== null;
  useEffect(() => {
    if (settingsOpen || subscriptionsOpen) minimizeOpenCard();
  }, [settingsOpen, subscriptionsOpen]);
  // When `g` was pressed, for Gmail's "go to" keys (0: not waiting).
  const goPending = useRef(0);
  // A string, stable from render to render (the one-account default is a new
  // object each time), so `goTo` and the listeners using it stay put.
  const shownKey = selectionKey(baseSelection);
  // Opens a category of the Inbox shown. Like another folder, it's a new
  // list: nothing stays open, selected or picked from the last one (picks
  // kept would come back with that tab, and act from this one).
  const showCategory = useCallback(
    (category: Category) => {
      setCategoryPick({ key: shownKey, category });
      setSelectedId(null);
      setCursorId(null);
      setChecked(NONE);
      setRangeEnd(null);
    },
    [shownKey],
  );
  const goTo = useCallback(
    (s: Selection) => {
      setSubscriptions(null);
      // The folder already shown: only a search is cleared, as its clear
      // button does; the preview and selection stay. The Inbox goes back
      // to Primary, as Gmail's does, and that's another list: as a tab.
      if (staysOnFolderClick(shownKey, s)) {
        if (categoryPick?.key === shownKey && categoryPick.category !== "primary") {
          setCategoryPick(null);
          setSelectedId(null);
          setCursorId(null);
          setChecked(NONE);
          setRangeEnd(null);
        }
        setEditingSearch(null);
        return setSearch("");
      }
      setCategoryPick(null);
      setChosen(s);
      setSearch("");
      setEditingSearch(null);
      setSelectedId(null);
      setCursorId(null);
      // A ⇧ range ends with its folder (the list's keyboard row follows it).
      setRangeEnd(null);
    },
    [shownKey, setSearch, setEditingSearch, categoryPick],
  );
  // Subscriptions leaves the mail as going to a folder does: nothing open,
  // selected or searched, and no menu or picker left over, so nothing it
  // covers can be acted on (Settings replaces it).
  const openSubscriptions = useCallback(
    (filter: AccountFilter) => {
      setSettings(null);
      setSearch("");
      setEditingSearch(null);
      setSelectedId(null);
      setCursorId(null);
      setChecked(NONE);
      setRangeEnd(null);
      setLabelAnchor(null);
      setLabelFor(null);
      setMoveMenu(null);
      setMoreAnchor(null);
      setRowMenu(null);
      setSubscriptions(filter);
    },
    [setSearch, setEditingSearch],
  );
  // The saved search the list shows (or whose search is being changed).
  const shownSaved = editingSearch ?? savedSearchFor(selection, savedSearches);
  // Edit search: the folder's search goes into the search box, and the
  // list shows what the folder will show as it changes.
  const startEditing = useCallback(
    (folder: SavedSearch) => {
      goTo(savedSelection(folder));
      setEditingSearch(folder);
      setEditAccount(folder.account);
      setSearch(folder.query);
      requestAnimationFrame(() => document.getElementById(SEARCH_INPUT_ID)?.focus());
    },
    [goTo, setEditingSearch, setEditAccount, setSearch],
  );
  const saveSearch = () => {
    const query = search.trim();
    if (!query) return;
    setSavedError(null);
    setSavedDialog({
      kind: "new",
      input: {
        name: suggestedName(query, labels),
        query,
        account: editingSearch
          ? editScope
          : hasAccountTerm(query)
            ? null
            : defaultAccount(baseSelection.accounts),
      },
      queryEditable: false,
    });
  };
  // Save ends the edit and stays on the saved search as it's stored (its
  // old text and accounts until the save is in). Once saved, its list is
  // read again, and if its accounts changed, the window follows them, but
  // only while that saved search is still the one shown. If saving fails,
  // a toast says why and nothing has changed.
  const saveEdit = () => {
    const query = search.trim();
    if (!editingSearch || !query) return;
    const { id } = editingSearch;
    setEditingSearch(null);
    setSearch("");
    updateSaved(
      unwrap(commands.savedSearchSetSearch(id, query, hasAccountTerm(query) ? null : editAccount)),
    )
      .then((saved) =>
        setChosen((current) =>
          current?.view.kind === "savedSearch" && current.view.id === id
            ? savedSelection(saved)
            : current,
        ),
      )
      .catch(savedFailed);
  };
  const cancelEdit = () => {
    setEditingSearch(null);
    setSearch("");
  };
  const { mutateAsync: mutateThreads } = useThreadAction();
  const { mutateAsync: mutateEmails } = useEmailChange();
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = threadsQuery;
  const settled = !threadsQuery.isPlaceholderData && !threadsQuery.isFetching;
  // A search asks Gmail only once its text has stopped changing, not for
  // every half-typed word (local results still show as you type).
  const settledSearch = useSettled(search.trim(), SEARCH_SETTLE_MS);
  const searchReady = !typed || settledSearch === search.trim();
  const fromGmail = !hasNextPage && settled && older.available && searchReady && !emptyDraft;
  const { load: loadOlder } = older;
  const loadMore = useCallback(
    () => void (hasNextPage ? fetchNextPage() : loadOlder()),
    [hasNextPage, fetchNextPage, loadOlder],
  );

  // Splitter positions, remembered between launches. The sidebar keeps its
  // pixel width; the list is a share of the space beside it, so the list
  // and reader resize together with the window.
  const [layout, setLayout] = useState(() => parseLayout(localStorage.getItem(LAYOUT_STORAGE_KEY)));
  const saveLayout = (next: SavedLayout) => {
    setLayout(next);
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(next));
  };
  const sidebarWidth = layout.sidebarWidth;
  // Either side panel can be hidden, down to just the list; remembered
  // between launches.
  // The reader's own state: whether it shows is remembered however it
  // changed (its button, Esc, Return, or a click bringing it back; owner,
  // 2026-10-24), so the next launch starts the way it was left.
  const sidebarOpen = panels.use().sidebarOpen;
  // In a narrower window the sidebar folds away, then the list and the
  // reader take turns (`paneMode`). The sidebar's own setting is kept, so
  // it comes back as it was when the window widens.
  const mode = paneMode(useWindowWidth(), sidebarWidth);
  const sidebarDocked = sidebarOpen && mode === "full";
  const single = mode === "single";
  // Whether the sidebar is docked, for the hover timers made once.
  const docked = useRef({ now: sidebarDocked });
  useLayoutEffect(() => {
    docked.current = { now: sidebarDocked };
  });
  // Toolbar buttons moved into the More menu for want of room (`Toolbar`).
  const [overflow, setOverflow] = useState(0);
  const [readerOpen, setReaderOpen] = useState(() => panels.get().readerOpen);
  // The conversation Find is open in, and how often it was asked for.
  const [finding, setFinding] = useState<{ threadId: ThreadId; run: number } | null>(null);
  // When the list and the reader take turns, focus follows the pane that
  // shows: the way back once a conversation fills the window, the list on
  // going back. Left alone when it's somewhere still shown (a reply).
  const listShowing = !single || !(readerOpen && selectedId !== null);
  const listShowed = useRef(listShowing);
  useEffect(() => {
    const was = listShowed.current;
    listShowed.current = listShowing;
    if (!single || was === listShowing) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest("[inert]")) return;
      const target = listShowing
        ? document.querySelector<HTMLElement>('[role="listbox"][aria-label="Conversations"]')
        : document.querySelector<HTMLElement>("[data-reader-back]");
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [single, listShowing]);
  useEffect(() => setSavedReaderOpen(readerOpen), [readerOpen]);
  // Return in the search box: once the results for that text are in, the
  // first is selected (unless one is open) and the list takes the keyboard,
  // as Enter does in Mail's and Outlook's search; where the reader fills the
  // window, the list comes back to show them. No results: the focus stays
  // in the box, but only once Gmail has nothing more either. While the list
  // is empty and Gmail is still to answer (its footer says "Searching
  // Gmail…"), Return waits for Gmail's rows, its empty answer or its
  // failure. Not offline: Gmail's request then waits for the connection,
  // and its rows could take the keyboard long after Return. Editing the text or leaving the box meanwhile calls it off
  // (the box says so), and so does any other change to the search.
  const [toResults, setToResults] = useState<string | null>(null);
  const [focusList, setFocusList] = useState(0);
  if (toResults !== null && toResults !== search.trim()) setToResults(null);
  else if (
    toResults !== null &&
    !threadsQuery.isPending &&
    !threadsQuery.isPlaceholderData &&
    !threadsQuery.isFetching &&
    !(online && threads.length === 0 && shownOlder.status === "loading")
  ) {
    setToResults(null);
    const first = threads[0];
    if (first) {
      // Where the list and the reader take turns, the reader goes, and a
      // conversation that isn't among the results goes with it, so the
      // list's keys act on a result. (Wider, the open one stays in view.)
      const keepOpen = selectedId !== null && (!single || threads.some((t) => t.id === selectedId));
      if (single && readerOpen && selectedId !== null) setReaderOpen(false);
      if (!keepOpen) {
        if (selectedId !== null) setSelectedId(null);
        setCursorId(first.id);
        // The list follows the new selection, not the end of an old ⇧ range
        // (its picks stay picked), as ↓ does.
        setRangeEnd(null);
      }
      setFocusList((n) => n + 1);
    }
  }
  useEffect(() => {
    if (focusList === 0 || document.activeElement?.id !== SEARCH_INPUT_ID) return;
    document.querySelector<HTMLElement>(CONVERSATION_LIST)?.focus();
  }, [focusList]);
  // Opening a different conversation (a click, or j/k while it shows)
  // brings a hidden reader back. Adjusted during render, not in an effect.
  // The conversation opened while unread, which opening is about to mark
  // read (Settings → Viewing), until the read button or `u` is used on it:
  // the read button shows Mark as unread for it from the start.
  const [opened, setOpened] = useState<Opened<ThreadId>>(null);
  const openedNow = selectedId !== null && selectedId !== shownId ? selectedId : null;
  if (openedNow !== null) {
    setShownId(openedNow);
    setReaderOpen(true);
  }
  // Each time a conversation is opened is a visit, which marks it read
  // (Settings → Viewing), though `u` kept it unread on the last one: a
  // different conversation, or the same one shown again after the reader
  // was hidden (it stays drawn meanwhile). Counted here, as the reader
  // keeps one conversation drawn across visits: while hidden, and as the
  // last one, dimmed, while the next loads. Opening one while the reader is
  // hidden shows it in this same render.
  const visibleNow = selectedId !== null && (readerOpen || openedNow !== null);
  const [wasVisible, setWasVisible] = useState(visibleNow);
  const [visit, setVisit] = useState(0);
  if (visibleNow !== wasVisible) setWasVisible(visibleNow);
  if (openedNow !== null || (visibleNow && !wasVisible)) setVisit(visit + 1);
  const openedNext = nextOpened(opened, openedNow, threads);
  if (openedNext !== opened) setOpened(openedNext);
  const openedUnread = opened?.unread ? opened.id : null;
  // While the sidebar is hidden, hovering its toolbar button floats it over
  // the list (as Notion Calendar does); it stays while the pointer is on
  // it and goes a moment after the pointer leaves both.
  const [peek, setPeek] = useState<Peek>("closed");
  const peekTimer = useRef(0);
  // Slides out, then goes (unless the pointer came back meanwhile).
  const closePeek = useCallback(() => {
    window.clearTimeout(peekTimer.current);
    // (A docking peek finishes docking.)
    setPeek((p) => (p === "closed" || p === "docking" ? p : "leaving"));
  }, []);
  // A peek put away (the pointer leaving, Esc, or the shortcut) slides
  // out, then goes; coming back onto it meanwhile keeps it.
  useEffect(() => {
    if (peek !== "leaving") return;
    // However it was put away (the shortcut too), a hover still waiting to
    // float it is dropped, or it would bring it back a moment after.
    window.clearTimeout(peekTimer.current);
    const done = window.setTimeout(
      () => setPeek((p) => (p === "leaving" ? "closed" : p)),
      PEEK_SLIDE_OUT_MS,
    );
    return () => window.clearTimeout(done);
  }, [peek]);
  const peekShown = peek === "open";
  // Where the pointer last moved to (in the window). A floating sidebar
  // sliding out from under a pointer that hasn't moved gets a "pointer
  // entered" from WebKit all the same, which counted as coming back onto
  // it and kept it open after Esc. A real move brings a new position.
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const moved = (e: PointerEvent) => {
      lastPointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", moved, { passive: true });
    return () => window.removeEventListener("pointermove", moved);
  }, []);
  const hoverSidebar = useCallback(
    (inside: boolean) => {
      window.clearTimeout(peekTimer.current);
      if (inside && !docked.current.now) {
        // Back onto it while it slides out: it stays. Otherwise it opens
        // after a moment, unless the sidebar was pinned open meanwhile.
        setPeek((p) => (p === "leaving" ? "open" : p));
        peekTimer.current = window.setTimeout(
          () => setPeek((p) => (docked.current.now ? "closed" : p === "closed" ? "open" : p)),
          PEEK_OPEN_MS,
        );
      } else if (!inside) {
        peekTimer.current = window.setTimeout(closePeek, PEEK_CLOSE_MS);
      }
    },
    [closePeek],
  );
  const sidebarFits = mode === "full";
  const toggleSidebar = useCallback(() => {
    if (!sidebarFits) {
      // Folded: the button floats the sidebar over the list, or puts it
      // away, leaving its own setting for when the window widens.
      setPeek((p) => (p === "open" ? "leaving" : "open"));
      return;
    }
    const opening = !panels.get().sidebarOpen;
    // Pinning it open while peeking: the peek becomes the sidebar instead
    // of the sidebar sliding in a second time behind it.
    setPeek((p) => (opening && (p === "open" || p === "leaving") ? "docking" : "closed"));
    window.setTimeout(() => setPeek((p) => (p === "docking" ? "closed" : p)), PEEK_DOCK_MS);
    setSidebarOpen(opening);
  }, [sidebarFits]);
  // The sidebar's button. Folded, hovering it already floats the sidebar,
  // so a click only floats it (never puts it away, which fought the hover:
  // owner, 2026-11-14); it goes when the pointer leaves, or with Esc. The
  // keyboard shortcut still toggles it.
  const clickSidebar = useCallback(() => {
    if (sidebarFits) toggleSidebar();
    else setPeek((p) => (p === "docking" ? p : "open"));
  }, [sidebarFits, toggleSidebar]);
  const toggleReader = useCallback(() => {
    setReaderOpen(!readerOpen);
  }, [readerOpen]);
  /**
   * Undo of a label change on conversations: only the emails it changed
   * get the label back or lose it again (`labelUndo`), so an email that
   * had it before keeps it.
   */
  const undoLabels = useCallback(
    (
      changed: LabelChanged[],
      action: Extract<ThreadAction, { kind: "labels" }>,
      count: number,
      said: boolean,
    ) => {
      const undo = inverse(action);
      const ids = [...new Set(changed.map((c) => c.thread))];
      // The change found nothing to change (the list was behind): nothing
      // to put back, and nothing to say.
      if (ids.length === 0) return;
      mutateThreads({ ids, action: undo, exact: changed }).catch((error: Error) =>
        showToast({
          tone: "error",
          message: `Couldn’t ${actionVerb(undo)}: ${error.message}`,
        }),
      );
      const message = actionMessage(undo, count);
      if (message && !said) showToast({ message });
    },
    [mutateThreads],
  );
  /** Moves on from conversations leaving the view, as Settings → Viewing says. */
  const moveOn = useCallback(
    (leaving: readonly ThreadId[]) => {
      const removed = new Set(leaving);
      const moved = moveAfterRemoval(
        threads,
        removed,
        { previewed: selectedId, selected: cursorId, previewing: readerOpen },
        viewingPrefs.get().afterRemoval,
      );
      setSelectedId(moved.previewed);
      setCursorId(moved.selected);
      // Picks on rows that stay are kept (code review).
      setChecked((current) => unpick(current, removed));
    },
    [threads, selectedId, cursorId, readerOpen],
  );
  /**
   * Runs an action on the chosen conversations (or `ids`). If they leave
   * the current view, the next conversation is chosen as Settings → Viewing
   * says: previewed when the preview shows, only selected when it was
   * collapsed. Archive, trash and labels say what happened, with Undo;
   * errors always show.
   */
  const act = useCallback(
    // Named, so Undo can call it again.
    function run(
      action: ThreadAction,
      ids: ThreadId[],
      fromUndo = false,
      // What Undo runs in place of the action's inverse.
      undoWith?: () => void,
      // Its line was shown already, as Undo was pressed.
      said = false,
      // Something else done with it, said in the same toast: what the toast
      // says instead, and what its Undo also takes back.
      also?: { message: string; refused: string } & Waiting,
    ) {
      if (ids.length === 0) return;
      // Marked read or unread by hand: the button follows that from now on,
      // and a mark-read the opening scheduled doesn't come after it.
      if (action.kind === "read") setOpened(null);
      if (action.kind === "read" && !action.read) for (const id of ids) keepUnread(id);
      const openBefore = openNow.current;
      // The ones the action takes out of this view (not all of them: Move
      // to Inbox leaves a conversation only partly in the Trash there).
      const leaves = (change: ThreadAction, id: ThreadId) => {
        const row = threads.find((t) => t.id === id);
        return row
          ? rowLeavesView(change, selection.view, row)
          : leavesView(change, selection.view);
      };
      const leaving = ids.filter((id) => leaves(action, id));
      // An Undo moves on once, for all its steps (`moveOnAfterUndo`).
      if (leaving.length > 0 && !fromUndo) moveOn(leaving);
      // Undo, from a toast made in an earlier render: what this render
      // knew is chosen may have changed since (code review), so each moves
      // on from what it is now, as before the collapsed preview was kept.
      const moveOnAfterUndo = (removed: ReadonlySet<ThreadId>) => {
        if (removed.size === 0) return;
        const { afterRemoval } = viewingPrefs.get();
        setSelectedId((current) => nextAfterRemoval(threads, removed, current, afterRemoval));
        setCursorId((current) => nextAfterRemoval(threads, removed, current, afterRemoval));
        setChecked((current) => unpick(current, removed));
      };
      // Each conversation's row now, only for what the toast says as Undo is
      // pressed. What Undo does goes by what Rust had (`ActionDone.before`):
      // a row can show a change Gmail then refuses, or miss one (review).
      const shown = new Map(threads.filter((t) => ids.includes(t.id)).map((t) => [t.id, t]));
      // What went through. Undo waits for it, so Gmail never gets the undo
      // first, does nothing to an action that failed (code review), and
      // puts back only the conversations that changed when Gmail refused
      // some of them.
      const message = also?.message ?? actionMessage(action, ids.length);
      // Undo runs once, from whichever toast it's pressed on; pressed
      // before Gmail answers, the error toast that follows offers none.
      let undone = false;
      let undoPressed = false;
      // The Undo's line was shown as it was pressed, before Gmail answered:
      // not again once it's done, over a later action's toast (code review).
      let undoSaid = false;
      const undoOf = (done: ActionDone) => {
        if (undone) return;
        undone = true;
        if (undoWith) {
          undoWith();
          return;
        }
        // Pressed before Gmail answered, an account's part has undone
        // itself; one that had answered already is undone here.
        const itself = new Set(done.undone);
        const left = done.changed.filter((id) => !itself.has(id));
        if (action.kind === "labels")
          undoLabels(
            done.labels.filter((c) => !itself.has(c.thread)),
            action,
            left.length,
            undoSaid,
          );
        else if (undoneByEmail(action)) {
          const moved = done.moved.filter((m) => !itself.has(m.thread));
          if (moved.length > 0)
            mutateThreads({ ids: left, action, undoMove: moved }).catch((error: Error) =>
              undoFailed({ verb: undoVerb(action), error }),
            );
        } else {
          moveOnAfterUndo(leavingAfterUndo(undoActions(action, done.changed, done.before), leaves));
          for (const undo of undoActions(action, left, done.before))
            run(undo.action, undo.ids, true, undefined, undoSaid);
        }
        if (done.undoFailed) undoFailed(done.undoFailed);
      };
      // Back to the conversation that was open, if this moved on from it
      // and Undo brings it back; one that wasn't open (a swipe) stays
      // closed.
      const reopen = (restored: readonly ThreadId[]) => {
        if (restored.length > 0)
          setSelectedId((current) => selectionAfterUndo(openBefore, restored, current));
      };
      // Said as Undo is pressed, not once Gmail answers.
      const say = (line: string | null) => {
        if (line) showToast({ message: line });
      };
      let answered = false;
      // The action's toast, whose place a refusal takes.
      let shownAs: number | undefined;
      const done = mutateThreads({
        ids,
        action,
        // An Undo of its own (`undoWith`) runs once this is done.
        undoPressed: undoWith ? undefined : () => undoPressed,
      }).then(
        (result) => {
          answered = true;
          // Undo pressed while Gmail was answering goes first, so the
          // refusal is the last thing said.
          if (undoPressed) undoOf(result);
          // An Undo that failed says so instead: what was refused stayed
          // where Undo would have left it.
          if (result.error && !result.undoFailed) {
            // What Undo also takes back waits for this toast's too, or has
            // gone by now; with it goes all there is to undo here.
            const held = !undoPressed && (also?.hold() ?? true);
            showToast(
              {
                tone: "error",
                message: partlyRefusedMessage(
                  action,
                  result.refused.length,
                  result.changed.length + result.refused.length,
                  result.error.message,
                ),
                // Undo here puts back what went through, as the toast it
                // replaces would have.
                timed: also !== undefined && held,
                action:
                  message && !fromUndo && !undoPressed && held
                    ? {
                        label: "Undo",
                        undo: true,
                        run: () => {
                          also?.undo();
                          undoOf(result);
                          if (undoneByEmail(action)) say(undoMessage(action, result.changed));
                          // Only a conversation that went through comes back.
                          reopen(leaving.filter((id) => result.changed.includes(id)));
                        },
                      }
                    : undefined,
              },
              shownAs,
            );
          }
          return result;
        },
        (error: Error) => {
          // It waits for this toast's Undo, unless it has gone by now.
          const made = !undoPressed && also?.hold() ? also : null;
          showToast(
            {
              tone: "error",
              message: `${also?.refused ?? `Couldn’t ${actionVerb(action)}`}: ${error.message}`,
              timed: made !== null,
              action: made ? { label: "Undo", undo: true, run: made.undo } : undefined,
            },
            shownAs,
          );
          return null;
        },
      );
      if (message && !said)
        shownAs = showToast({
          message,
          // What was added with it is sent once its Undo is over.
          timed: also !== undefined,
          action: !fromUndo
            ? {
                label: "Undo",
                undo: true,
                run: () => {
                  undoPressed = true;
                  also?.undo();
                  // Once Gmail has answered, the Undo's own action says it.
                  if (undoneByEmail(action) || (!answered && !undoWith)) {
                    say(undoMessage(action, ids, shown));
                    undoSaid = true;
                  }
                  void done.then((result) => {
                    if (result) undoOf(result);
                  });
                  reopen(leaving);
                },
              }
            : undefined,
        });
    },
    [mutateThreads, undoLabels, selection.view, threads, moveOn],
  );
  // For work that acts once Gmail has answered (Move to a new label): by
  // then the open conversation, or the view, may have changed.
  const actNow = useRef(act);
  useEffect(() => {
    actNow.current = act;
  });
  const { startNew: openNew, startFromTemplate: openFromTemplate } = compose;
  const startNew = useCallback(() => {
    const account = accountForNew(
      baseSelection.accounts,
      accountList.map((a) => a.id),
    );
    if (account !== undefined) void openNew(account);
  }, [openNew, baseSelection.accounts, accountList]);
  const startFromTemplate = useCallback(
    (t: Template) => {
      const account = accountForNew(
        baseSelection.accounts,
        accountList.map((a) => a.id),
      );
      if (account !== undefined) void openFromTemplate(account, t);
    },
    [openFromTemplate, baseSelection.accounts, accountList],
  );
  // A person's card in the reader: a new message to them from the
  // conversation's account, or their emails in the search box (ending an
  // edit of a saved search, and back to the list when the reader fills the
  // window, so the results show).
  const people: PersonActions = {
    write: (account, to) => void openNew(account, [to]),
    search: (text) => {
      if (editingSearch) setEditingSearch(null);
      setSearch(text);
      if (single) setReaderOpen(false);
    },
  };
  /**
   * Changes some emails of a conversation, each alone, saying what
   * happened with Undo as `act` does for conversations. `before` is the
   * conversation's emails as they were, for what Undo puts back.
   */
  const changeEmails = (
    threadId: ThreadId,
    change: EmailChange,
    before: MessageMeta[],
    fromUndo = false,
  ) => {
    if (change.ids.length === 0) return;
    let shownAs: number | undefined;
    // Undo goes to Gmail only once this has finished, so the two can't
    // arrive in the wrong order (code review).
    const done = mutateEmails({ threadId, change }).then(
      () => true,
      (error: Error) => {
        showToast(
          {
            tone: "error",
            message: `Couldn’t ${emailChangeVerb(change)}: ${error.message}`,
          },
          shownAs,
        );
        return false;
      },
    );
    const message = emailChangeMessage(change);
    if (message)
      shownAs = showToast({
        message,
        action: !fromUndo
          ? {
              label: "Undo",
              undo: true,
              run: () =>
                void done.then((ok) => {
                  if (ok) changeEmails(threadId, undoEmailChange(change, before), before, true);
                }),
            }
          : undefined,
      });
  };
  // "Create a task…" and "Create an event…": the form for one email, or for
  // a conversation's newest (`newestEmail`).
  const taskApp = useAppSettings().data?.taskApp ?? null;
  // Ones that weren't added: a form each, once. Two refused close together
  // both list the first, whose form may be sent again by the second look.
  const reopened = useRef(new Set<string>());
  const reopenForm = (
    threadId: ThreadId,
    messageId: MessageId,
    refused:
      | { kind: "task"; refused: RefusedEmailTask }
      | { kind: "event"; refused: RefusedEmailEvent },
  ) => {
    const key = `${refused.kind}:${refused.refused.id}`;
    if (reopened.current.has(key)) return;
    reopened.current.add(key);
    void unwrap(commands.threadGet(threadId)).then(
      ({ thread, messages }) => {
        const run = ++emailFormRuns;
        setEmailForms((forms) => [
          ...forms,
          {
            run,
            threadId,
            messageId,
            accountId: thread.accountId,
            subject: "",
            inInbox: thread.inInbox,
            more: messages.length > 1,
            ...refused,
          },
        ]);
      },
      () => {
        // Kept in Rust, which asks about it again.
        reopened.current.delete(key);
      },
    );
  };
  const addTask = useSendLater(
    TASKS,
    (list) => {
      for (const refused of list)
        reopenForm(refused.threadId, refused.task.messageId, { kind: "task", refused });
    },
    accountsQuery.isSuccess,
  );
  const addEvent = useSendLater(
    EVENTS,
    (list) => {
      for (const refused of list)
        reopenForm(refused.threadId, refused.event.messageId, { kind: "event", refused });
    },
    accountsQuery.isSuccess,
  );
  const openEmailForm = async (
    kind: OpenForm["kind"],
    threadId: ThreadId,
    messageId?: MessageId,
  ) => {
    try {
      const { thread, messages } = await unwrap(commands.threadGet(threadId));
      const email =
        messageId === undefined ? newestEmail(messages) : messages.find((m) => m.id === messageId);
      if (!email) return;
      const run = ++emailFormRuns;
      // Pressed twice, it's one form.
      setEmailForms((forms) =>
        forms.length > 0
          ? forms
          : [
              {
                kind,
                run,
                threadId,
                messageId: email.id,
                accountId: thread.accountId,
                subject: email.subject,
                inInbox: thread.inInbox,
                more: messages.length > 1,
                refused: null,
              },
            ],
      );
    } catch (e) {
      showToast({
        tone: "error",
        message: `Couldn’t open the email: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  };
  // Without a task app yet, where to connect one.
  const createTask = async (threadId: ThreadId, messageId?: MessageId) => {
    if (taskApp === null) {
      setSubscriptions(null);
      setSettings("integrations");
      return;
    }
    await openEmailForm("task", threadId, messageId);
  };
  /** Its form was sent: closed, with one toast for it and the archive. */
  const formAdded = (form: OpenForm, waiting: Waiting, archive: boolean) => {
    setEmailForms((forms) => forms.filter((f) => f.run !== form.run));
    const added = form.kind === "task" ? "Task added" : "Event added";
    if (archive) {
      // One toast for both, whose Undo takes back both.
      const what = form.more ? "conversation" : "email";
      const also = {
        ...waiting,
        message: `${added} and ${what} archived`,
        refused: `${added}, but couldn’t archive the ${what}`,
      };
      actNow.current(
        { kind: "archive", archived: true },
        [form.threadId],
        false,
        undefined,
        false,
        also,
      );
    } else
      showToast({
        message: added,
        timed: true,
        action: { label: "Undo", undo: true, run: waiting.undo },
      });
  };
  const submitTask = async (form: OpenForm, task: NewEmailTask, archive: boolean) =>
    formAdded(form, await addTask(task, form.refused?.id ?? null), archive);
  const submitEvent = async (form: OpenForm, event: NewEmailEvent, archive: boolean) =>
    formAdded(form, await addEvent(event, form.refused?.id ?? null), archive);
  const closeEmailForm = (form: OpenForm) => {
    setEmailForms((forms) => forms.filter((f) => f.run !== form.run));
    if (!form.refused) return;
    if (form.kind === "task") void commands.emailTaskForget(form.refused.id);
    else void commands.emailEventForget(form.refused.id);
  };
  const emailForm = emailForms[0];
  // One email's own actions (its buttons and menu in the reader, and ⌘K's
  // "This email"), each as the conversation's command does it, for that
  // email alone.
  const onEmailAction = (action: EmailAction, email: EmailRef) => {
    const { threadId, messageId } = email;
    // The open conversation as loaded (the previous one, still shown
    // dimmed while it loads, isn't stored under its key), and only while
    // it's still chosen and showing it (a failed refresh shows an error).
    const query =
      shownId !== null && selectedId === shownId
        ? queryClient.getQueryState<ThreadDetail>(keys.thread(shownId))
        : undefined;
    const open = query?.status === "success" ? query.data : undefined;
    if (!emailStillOpen(open, email)) {
      showToast({ message: "That email is no longer in this conversation." });
      return;
    }
    switch (action) {
      case "react":
        // From ⌘K. The email's own button and menu open it in the reader.
        setReaderOpen(true);
        openReactions(messageId);
        return;
      case "task":
        void createTask(threadId, messageId);
        return;
      case "event":
        void openEmailForm("event", threadId, messageId);
        return;
      case "reply":
      case "replyAll":
      case "forward":
        // Written in the conversation, so it's shown (as r, a and f).
        setReaderOpen(true);
        void compose.startReply(action, threadId, { messageId, inTrashView });
        return;
      case "print":
        setPrintFor((p) => ({ threadId, messageId, run: (p?.run ?? 0) + 1 }));
        return;
      case "translate":
        // It shows inside the email, so a closed one opens for it.
        setReaderOpen(true);
        openEmail(messageId);
        void translateMessage(messageId);
        return;
      case "original":
        setOriginalFor({ threadId, messageId });
        return;
      case "unsubscribe":
        setUnsubscribeFor(email);
        return;
      case "unreadFromHere":
        // Marked unread by hand: the read button follows that from now
        // on, and the conversation stays open (owner, 2026-12-05).
        setOpened(null);
        keepUnread(threadId);
        changeEmails(
          threadId,
          { kind: "read", ids: unreadFromHere(open.messages, messageId), read: false },
          open.messages,
        );
        return;
      case "toInbox":
        // Opened from the Trash, emails outside it fold.
        if (inTrashView) refoldEmail(messageId);
        changeEmails(
          threadId,
          { kind: "trash", ids: [messageId], trashed: false, toInbox: true },
          open.messages,
        );
        return;
      case "label":
        setReaderOpen(true);
        setEmailLabels({ email, anchor: emailAnchor(email) });
        return;
      case "delete":
        if (!inTrashView) refoldEmail(messageId);
        // The last email outside the Trash takes its conversation with it,
        // which moves on to the next as Move to Trash does.
        if (deleteTakesConversation(open.messages, messageId)) {
          // Undo puts back only what this moved: the email (into the Inbox
          // if it was there) and the drafts, not emails already in the
          // Trash (code review).
          const back = open.messages.filter((m) => !m.trashed);
          act({ kind: "trash", trashed: true }, [threadId], false, () => {
            for (const inbox of [true, false])
              changeEmails(
                threadId,
                {
                  kind: "trash",
                  ids: back.filter((m) => m.inInbox === inbox).map((m) => m.id),
                  trashed: false,
                  toInbox: inbox,
                },
                open.messages,
                true,
              );
          });
        } else
          changeEmails(
            threadId,
            { kind: "trash", ids: [messageId], trashed: true, toInbox: false },
            open.messages,
          );
        return;
    }
  };
  // The email's labels, for its picker: as the open conversation has them
  // now, and only while that email is still in it.
  const shownThread = useThread(emailLabels ? shownId : null);
  const emailLabelsThread =
    emailLabels &&
    selectedId === shownId &&
    !shownThread.isPlaceholderData &&
    emailStillOpen(shownThread.data, emailLabels.email)
      ? shownThread.data
      : undefined;
  const emailLabelsOf = emailLabelsThread?.messages.find(
    (m) => m.id === emailLabels?.email.messageId,
  );
  // `mailto:` links (another app's, with the app the default email reader,
  // or one clicked in an email) open a new message, from the open
  // conversation's account if there is one. Links wait in Rust until the
  // accounts have loaded, so one that launched the app isn't lost. The
  // app listens first and then takes, so a link queued in between isn't
  // left waiting for the next one.
  const { startFromMailto } = compose;
  const mailtoAccount =
    threads.find((t) => t.id === chosenId)?.accountId ??
    accountForNew(
      baseSelection.accounts,
      accountList.map((a) => a.id),
    );
  useEffect(() => {
    if (!IS_TAURI || mailtoAccount === undefined) return;
    return listenThenDrain(
      (handler) => events.mailtoEvent.listen(handler),
      () =>
        void commands.mailtoTake().then((links) => {
          for (const link of links) void startFromMailto(mailtoAccount, link);
        }),
    );
  }, [mailtoAccount, startFromMailto]);
  // The right-click menu's "Translate selection" (macOS) is offered only
  // over text selected in an email: Rust can't tell which frame WebKit's
  // selection is in, so the page says whether it has one of its own.
  useEffect(() => {
    if (!IS_TAURI || !IS_MAC) return;
    return watchPageSelection(document, (selected) => void commands.pageSelectionSet(selected));
  }, []);
  // A clicked new-mail notification opens its conversation, as in Mail:
  // in the list if it's there, otherwise from the Inbox (Settings, if
  // open, makes way): All Inboxes, or its account's own if All accounts
  // leaves that out. Read through a ref so the listener stays put.
  // Its Reply button starts a reply there too.
  const openNotified = useRef<(id: ThreadId, reply?: boolean, account?: AccountId) => void>(
    () => {},
  );
  // Only the latest one asked for opens, two about one conversation too
  // (its Reply, then a click).
  const notifiedLast = useRef(0);
  useEffect(() => {
    openNotified.current = (id, reply = false, account) => {
      const asked = ++notifiedLast.current;
      const listed = threads.some((t) => t.id === id);
      if (!listed && account === undefined) {
        void unwrap(commands.threadGet(id)).then(
          (detail) => {
            // Opened by what the window shows by then.
            if (notifiedLast.current === asked)
              openNotified.current(id, reply, detail.thread.accountId);
          },
          // Gone, or its account is off: the window stays as it is.
          () => {},
        );
        return;
      }
      setSettings(null);
      setSubscriptions(null);
      if (!listed) {
        const out = accountList.some((a) => a.id === account && !a.inAll);
        const own = out ? account : onlyAccount?.id;
        goTo(own === undefined ? ALL_INBOXES : systemSelection("inbox", own));
      }
      setChecked(NONE);
      setSelectedId(id);
      setCursorId(id);
      setReaderOpen(true);
      if (reply) void compose.startReply("reply", id);
    };
  });
  // A folder chosen in the taskbar icon's menu (Windows) opens over all
  // accounts, or the only one's (Settings, if open, makes way). Requests
  // wait in Rust until the accounts have loaded; without accounts
  // (onboarding) one is dropped. Read through a ref so the listener stays put.
  const openRequested = useRef<(view: MailView) => void>(() => {});
  useEffect(() => {
    openRequested.current = (view) => {
      const s = requestedSelection(
        view,
        accountList.map((a) => a.id),
      );
      if (!s) return;
      setSettings(null);
      goTo(s);
    };
  });
  const accountsLoaded = accountsQuery.isSuccess;
  // One pressed before the accounts have loaded waits in Rust: on the Mac it
  // can start the app.
  useEffect(() => {
    if (!IS_TAURI || !accountsLoaded) return;
    // Two presses' answers can come back in the other order.
    let newest = 0;
    return listenThenDrain(
      (handler) => events.notificationOpenedEvent.listen(handler),
      () =>
        void unwrap(commands.notificationOpenedTake()).then(
          (asked) => {
            if (!asked || asked.order < newest) return;
            newest = asked.order;
            openNotified.current(asked.threadId, asked.reply);
          },
          () => {},
        ),
    );
  }, [accountsLoaded]);
  useEffect(() => {
    if (!IS_TAURI || !accountsLoaded) return;
    return listenThenDrain(
      (handler) => events.viewRequestEvent.listen(handler),
      () =>
        void commands.viewRequestTake().then((view) => {
          if (view) openRequested.current(view);
        }),
    );
  }, [accountsLoaded]);
  /**
   * Send and archive: the conversation leaves the list at once, but Gmail is
   * told to archive it only once the reply is sent. Until then nothing has
   * changed there or in the cache, so Undo, a failed send or quitting leaves
   * it in the Inbox.
   */
  const sendAndArchive = ({ draft, popped }: ComposeEntry) => {
    const id = draft.threadId;
    if (id === null) return compose.send(draft);
    const archive: ThreadAction = { kind: "archive", archived: true };
    const wasOpen = selectedId === id && readerOpen;
    // One per send: a second one from the same conversation keeps it hidden.
    const away = { thread: id };
    const back = () => setSentAway((all) => all.filter((a) => a !== away));
    const emails = () =>
      unwrap(commands.threadGet(id)).then(
        (d) => d.messages,
        () => null,
      );
    // What the reader shows now, if it's loaded: anything newer is unseen.
    const seen = queryClient.getQueryData<ThreadDetail>(keys.thread(id))?.messages;
    const before = seen ? Promise.resolve(seen) : emails();
    setSentAway((all) => [...all, away]);
    if (leavesView(archive, selection.view)) moveOn([id]);
    const notArchived = (why: string, sending: number) => {
      back();
      showToast(
        {
          tone: "error",
          message: `Message sent, but couldn’t archive the conversation: ${why}`,
        },
        sending,
      );
    };
    let cameIn = false;
    // One that arrived while it was being sent hasn't been seen. Checked
    // when the archive's turn comes, which offline can be much later.
    const nothingNew = async () => {
      const [had, has] = await Promise.all([before, emails()]);
      if (!had || !has) throw new Error("it couldn’t be read");
      cameIn = has.some((m) => m.unread && !had.some((h) => h.id === m.id));
      if (cameIn) throw new Error("a new email came in");
    };
    const archiveSent = async (sending: number) => {
      let waiting = true;
      const archived = mutateThreads({ ids: [id], action: archive, check: nothingNew }).then(
        () => {
          back();
          if (waiting) showToast({ message: "Message sent and conversation archived" }, sending);
        },
        (error: Error) => {
          if (!cameIn) return notArchived(error.message, sending);
          back();
          showToast(
            {
              message: "Message sent. A new email came in, so the conversation stays in the Inbox.",
            },
            sending,
          );
        },
      );
      // Offline, the archive waits for the connection. The reply has gone,
      // so that's said, and an update waiting to restart the app goes on.
      const late = new Promise<void>((done) => {
        window.setTimeout(done, ARCHIVE_WAIT_MS);
      }).then(() => "late" as const);
      if ((await Promise.race([archived, late])) === "late") {
        waiting = false;
        showToast({ message: "Message sent" }, sending);
      }
    };
    compose.send(draft, {
      sent: archiveSent,
      undone: () => {
        back();
        // A popped-out reply is back in its own card.
        if (popped && !wasOpen) return;
        setSettings(null);
        setSubscriptions(null);
        setSelectedId(id);
        setReaderOpen(true);
      },
      failed: back,
      open: () => openNotified.current(id),
    });
  };
  const [panesRef, panesWidth] = useElementWidth<HTMLDivElement>();
  const resizeSidebar = (w: number) =>
    saveLayout({ ...layout, sidebarWidth: clampWidth(w, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max) });
  const resizeList = (w: number) =>
    saveLayout({ ...layout, listShare: listShareFor(w, panesWidth) });

  // Whether the focus is in a text field: the Message actions are off
  // then, so a menu shortcut can't archive anything mid-sentence.
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    // After the focus has settled (focusout fires before the next focusin).
    const check = () => window.setTimeout(() => setEditing(isEditable(document.activeElement)));
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", check);
    };
  }, []);

  // The app's commands, named once for the menu bar, the right-click menu,
  // ⌘K and the toolbar (`features/commands`).
  const selfEmailsOf = (account: AccountId) =>
    identities.filter((i) => i.accountId === account).map((i) => i.email);
  const ai = aiChoices(useAppSettings().data);
  const aiStatus = useAiStatus().data;
  const prefetchIdeas = usePrefetchAiReplyIdeas();
  const commandsFor = (rows: ThreadSummary[]) =>
    conversationCommands(rows, {
      // The palette's own search box doesn't count as typing.
      editing: (editing && !paletteOpen) || settings !== null || subscriptions !== null,
      canFilter: criteriaLikeThreads(rows, selfEmailsOf) !== null,
      blockEmail: senderToBlock(rows, selfEmailsOf)?.email ?? null,
      ai: { summarize: canSummarize(ai, aiStatus), write: canWrite(ai, aiStatus) },
      tasks: taskApp !== null,
    });
  const conversationList = commandsFor(targets);
  const appList = appCommands({
    sidebarOpen,
    readerOpen,
    hasConversation: chosenId !== null,
    hasAccounts: accountList.length > 0,
    licensed: isLicensed(license),
  });
  const allCommands = [...conversationList, ...appList];

  /** Find in this conversation (⌘F), which has to be showing. */
  const openFind = (threadId: ThreadId) => {
    if (threadId !== selectedId) {
      setChecked(NONE);
      setSelectedId(threadId);
    }
    setReaderOpen(true);
    setFinding((f) => ({ threadId, run: (f?.run ?? 0) + 1 }));
  };

  /**
   * Runs a command on `rows` (the open or picked conversations, or the
   * right-clicked ones). Labels and Move to open at `labelsAt`, or under
   * their button in the toolbar.
   */
  const runCommand = (id: CommandId, rows = targets, labelsAt?: MenuAnchor) => {
    const command = commandsFor(rows).find((c) => c.id === id) ?? appList.find((c) => c.id === id);
    if (!command?.enabled) return;
    const ids = rows.map((t) => t.id);
    switch (id) {
      case "reply":
      case "replyAll":
      case "forward":
      case "replyAi":
      case "summarize": {
        const row = rows[0];
        if (!row) return;
        // Writing a reply happens in the conversation, so that one opens;
        // so does a summary, which shows above it.
        if (row.id !== selectedId) {
          setChecked(NONE);
          setSelectedId(row.id);
        }
        setReaderOpen(true);
        if (id === "summarize") {
          requestSummary(row.id);
          return;
        }
        if (id === "replyAi") {
          // As the reader's Reply with AI button: a plain Reply with the
          // writing assistant open, its chips started while it loads.
          openAssistantForNextReply(row.id);
          prefetchIdeas(row.id, ai.writingProvider, {
            inTrashView,
            kept: replyKeptIn(row.id)?.draft,
          });
        }
        void compose.startReply(id === "replyAi" ? "reply" : id, row.id, { inTrashView });
        return;
      }
      case "sendAgain":
        // A new message in the card; the conversation stays as it is.
        if (ids[0] !== undefined) void compose.startSendAgain(ids[0]);
        return;
      case "archive":
      case "trash":
      case "read":
      case "star":
      case "spam":
        if (command.action) act(command.action, ids);
        return;
      case "important":
      case "mute":
        if (command.action)
          act(
            command.action,
            labelableRows(rows).map((t) => t.id),
          );
        return;
      case "move": {
        const button = moveMenuButton();
        const at = labelsAt ?? (button ? anchorBelow(button) : null);
        if (at) setMoveMenu({ anchor: at, ids: labelsAt ? ids : null });
        return;
      }
      case "labels": {
        const button = labelPickerButton();
        const at = labelsAt ?? (button ? anchorBelow(button) : null);
        if (!at) return;
        setLabelFor(labelsAt ? ids : null);
        setLabelAnchor(at);
        return;
      }
      case "filterLike": {
        const like = criteriaLikeThreads(rows, selfEmailsOf);
        if (like)
          setRuleEditor({
            kind: "new",
            accountId: like.accountId,
            criteria: like.criteria,
            fromMail: true,
          });
        return;
      }
      case "saveAsTemplate": {
        const threadId = ids[0];
        if (threadId === undefined) return;
        const run = ++templateRuns;
        compose.sentDraft(threadId).then(
          (draft) => {
            if (run !== templateRuns) return;
            // As the editor would have it, as if written there.
            setTemplateFrom({ run, draft: { ...draft, html: asEditorHtml(draft.html) } });
          },
          (e: unknown) => {
            if (run !== templateRuns) return;
            showToast({
              tone: "error",
              message: `Couldn’t save as a template: ${e instanceof Error ? e.message : String(e)}`,
            });
          },
        );
        return;
      }
      case "createTask":
        if (ids[0] !== undefined) void createTask(ids[0]);
        return;
      case "createEvent":
        if (ids[0] !== undefined) void openEmailForm("event", ids[0]);
        return;
      case "find":
        if (ids[0] !== undefined) openFind(ids[0]);
        return;
      case "original":
        setOriginalFor(ids[0] === undefined ? null : { threadId: ids[0] });
        return;
      case "print":
        if (ids[0] !== undefined) {
          const threadId = ids[0];
          setPrintFor((p) => ({ threadId, run: (p?.run ?? 0) + 1 }));
        }
        return;
      case "translate": {
        // What's selected in an email; the translation shows under it.
        const selected = selectedInMessage();
        if (selected) void translateInMessage(selected.messageId, selected.text);
        else showToast({ message: "Select text in an email to translate it." });
        return;
      }
      case "block": {
        const who = senderToBlock(rows, selfEmailsOf);
        if (who) setBlocking(who);
        return;
      }
      case "new":
        startNew();
        return;
      case "search":
        focusSearch();
        return;
      case "searchOptions":
        setSearchOptionsOpen(true);
        return;
      case "sync":
        void commands.syncNow(null);
        return;
      case "sidebar":
        toggleSidebar();
        return;
      case "reader":
        toggleReader();
        return;
      case "palette":
        openPalette();
        return;
      case "shortcuts":
        setShortcutsOpen(true);
        return;
      case "subscriptions":
        openSubscriptions(baseSelection.accounts);
        return;
      case "whatsNew":
        openWhatsNew({ from: "app" });
        return;
      case "feedback":
        void unwrap(commands.linkOpen(ISSUES_PAGE)).catch((e: unknown) =>
          showToast({
            tone: "error",
            message: `Couldn’t open GitHub: ${e instanceof Error ? e.message : String(e)}`,
          }),
        );
        return;
      case "emailUs": {
        const from = accountForNew(
          baseSelection.accounts,
          accountList.map((a) => a.id),
        );
        if (from === undefined) return;
        // Settings would be behind the message (the menu bar works there).
        setSettings(null);
        setSubscriptions(null);
        void openNew(from, [SUPPORT], supportBody(appVersion));
        return;
      }
      case "import":
        openImport();
        return;
      default: {
        const view = goToView(id.slice(3));
        if (view) goTo({ accounts: baseSelection.accounts, view });
      }
    }
  };

  // The menu bar: built once with the commands, then kept up to date with
  // their names and on/off states. Its clicks come back as events.
  const runRef = useRef(runCommand);
  const findShownRef = useRef(() => {});
  const commandsRef = useRef(allCommands);
  useEffect(() => {
    runRef.current = runCommand;
    findShownRef.current = () => {
      // In the conversation showing, also with others picked in the list.
      if (selectedId !== null && readerOpen) openFind(selectedId);
      else runCommand("find");
    };
    commandsRef.current = allCommands;
  });
  const menuStatesKey = JSON.stringify(menuStates(allCommands));
  // The commands it was built with: one that comes or goes (Create a task,
  // with its task app) builds it again.
  const menuBuilt = useRef<string | null>(null);
  useEffect(() => {
    if (!IS_TAURI) return;
    const states: MenuState[] = JSON.parse(menuStatesKey);
    const listed = states.map((s) => s.id).join();
    if (menuBuilt.current === listed) {
      void commands.menuBarUpdate(states.map(({ id, title, enabled }) => ({ id, title, enabled })));
      return;
    }
    menuBuilt.current = listed;
    void commands.menuBarSet(menuBarSpecs(MENU_BAR, states));
  }, [menuStatesKey]);
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisten = events.menuCommandEvent.listen((e) => {
      // The menu bar stays on while a dialog asks something, and its
      // shortcuts don't pass through the page: they'd act on the mail behind.
      if (document.querySelector("dialog[open]")) return;
      if (isCommandId(e.payload)) runRef.current(e.payload);
    });
    return () => void unlisten.then((fn) => fn());
  }, [runRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An input method's keys are its own: Esc mustn't blur the field
      // (which commits a half-typed address) or Return act (#381).
      if (imeKey(e)) return;
      // Settings handles its own keys (Esc closes it), as does Subscriptions.
      if (settings || subscriptions) return;
      // A menu or dialog handles its own keys.
      if (e.target instanceof Element && e.target.closest("[role=menu], [role=dialog], dialog"))
        return;
      // One that lost the focus still does: a clicked button takes it on
      // Windows and Linux, and the button can go away or turn off. The key
      // then comes from the page, and would act on the mail behind.
      if (document.querySelector("dialog[open]")) return;
      // Windows has no menu bar: its shortcuts are matched here instead
      // (Ctrl for ⌘). The panels and the palette have their own below.
      if (!IS_MAC) {
        if (accelMatches(e, "Cmd+,")) {
          e.preventDefault();
          openSettings();
          return;
        }
        const command = commandsRef.current.find(
          (c) =>
            c.accel &&
            c.id !== "sidebar" &&
            c.id !== "reader" &&
            c.id !== "palette" &&
            c.id !== "find" &&
            accelMatches(e, c.accel),
        );
        if (command) {
          e.preventDefault();
          if (command.enabled) runRef.current(command.id);
          return;
        }
      }
      const panel = panelToggleFor(e);
      if (panel) {
        e.preventDefault();
        if (panel === "sidebar") toggleSidebar();
        else toggleReader();
        return;
      }
      // ⌘K (Ctrl+K): the command palette (inside the editor, ⌘K adds a link).
      if (accelMatches(e, "Cmd+K") && !isEditable(e.target)) {
        e.preventDefault();
        openPalette();
        return;
      }
      // ⌘/ (Ctrl+/): the search options. Matched here too, as ⌘K is: the
      // menu bar only sees it once the page lets the key go.
      if (accelMatches(e, "Cmd+/")) {
        e.preventDefault();
        setSearchOptionsOpen(true);
        return;
      }
      // ⌘F (Ctrl+F): likewise, before the web view's own.
      if (accelMatches(e, "Cmd+F")) {
        e.preventDefault();
        findShownRef.current();
        return;
      }
      // ⌘G and ⇧⌘G: the next and previous match, as in a browser.
      if (finding && (accelMatches(e, "Cmd+G") || accelMatches(e, "Shift+Cmd+G"))) {
        e.preventDefault();
        stepFind(e.shiftKey ? -1 : 1);
        return;
      }
      // `/` alone: with a modifier it's another shortcut (⌘/ above).
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable(e.target)) {
        e.preventDefault();
        focusSearch();
        return;
      }
      // Ctrl+Tab / Ctrl+Shift+Tab: the next or previous Inbox category, as
      // tabs go in a browser. Ctrl on both systems: Windows' Alt+Tab is its
      // own, so this isn't an accelerator `accelLabel` would turn into Alt.
      if (
        tabs &&
        e.key === "Tab" &&
        e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditable(e.target)
      ) {
        e.preventDefault();
        showCategory(stepCategory(tabs, openCategory, e.shiftKey ? -1 : 1));
        return;
      }
      if (e.key === "Escape" && isEditable(e.target)) {
        const reply = inReplyText(e.target);
        (e.target as HTMLElement).blur();
        // Out of the (empty) search box: back to the list, which takes the
        // keyboard (without one on screen, nothing does, as before).
        if ((e.target as HTMLElement).id === SEARCH_INPUT_ID)
          document.querySelector<HTMLElement>(CONVERSATION_LIST)?.focus();
        // In a reply's text, Esc hands the keyboard to the conversation,
        // with the reply outlined (owner, 2026-11-23), so ↑ / ↓ read on;
        // the next Esc goes back to the list and the one after hides the
        // reader. (From 2026-11-22 one Esc went straight on to the list,
        // since the first seemed to do nothing.) The reply stays with its
        // conversation, as a new message's card stays a draft.
        if (reply && focusReader("reply")) e.preventDefault();
        return;
      }
      // A floating sidebar goes first, wherever the focus is, and nothing
      // under it (the reader) goes with the same press.
      if (e.key === "Escape" && peekShown) {
        e.preventDefault();
        closePeek();
        return;
      }
      // Then Find, which floats over the conversation (from its own text,
      // `FindBar` closes it).
      if (e.key === "Escape" && finding) {
        e.preventDefault();
        setFinding(null);
        return;
      }
      // Escape first drops picked conversations, then closes the open one
      // (and with it the reader).
      if (e.key === "Escape" && checked.size > 0) {
        e.preventDefault();
        setChecked(NONE);
        return;
      }
      // With the conversation holding the keyboard (useReaderKeyboard),
      // after the floating sidebar and picked conversations: back to the
      // list, which takes the keyboard again (and shows, while the list
      // and reader take turns). The next Esc hides the reader.
      if (e.key === "Escape" && !e.defaultPrevented && inConversation(e.target)) {
        e.preventDefault();
        leaveReader();
        if (single) setReaderOpen(false);
        return;
      }
      // ⌘[ (Mail's Back) goes back to the list while the reader fills the
      // window, as Esc does.
      if (
        single &&
        readerOpen &&
        selectedId !== null &&
        !isEditable(e.target) &&
        accelMatches(e, "Cmd+[")
      ) {
        e.preventDefault();
        setReaderOpen(false);
        return;
      }
      // Then hides the reader, exactly as its toolbar button does; the
      // conversation stays selected.
      if (e.key === "Escape" && selectedId !== null && readerOpen) {
        e.preventDefault();
        setReaderOpen(false);
        return;
      }
      // Undo the last archive, trash or label change: z (as in Gmail) or ⌘Z.
      const undo = isEditable(e.target) ? undefined : newestUndo();
      if (
        undo &&
        ((e.key === "z" && !e.metaKey && !e.ctrlKey && !e.altKey) ||
          (e.key === "z" && primaryKey(e) && !e.shiftKey))
      ) {
        e.preventDefault();
        runToast(undo);
        return;
      }
      const plain = !isEditable(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey;
      const toggles: Record<string, "read" | "archive" | "star" | "trash" | "spam" | "mute"> = {
        u: "read",
        e: "archive",
        s: "star",
        "#": "trash",
        // Gmail's key for Report spam.
        "!": "spam",
        // Gmail's key for Mute.
        m: "mute",
      };
      // `g` then a letter: go to a view (Gmail's keys), keeping the
      // accounts being viewed. The letter after `g` isn't its usual key.
      if (plain && e.key === "g") {
        e.preventDefault();
        goPending.current = performance.now();
        return;
      }
      if (plain && goPending.current && performance.now() - goPending.current < GO_TO_MS) {
        goPending.current = 0;
        const view = goToView(e.key);
        if (view) {
          e.preventDefault();
          goTo({ accounts: baseSelection.accounts, view });
          return;
        }
      }
      if (plain && e.key === "?") {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      const kind = plain ? toggles[e.key] : undefined;
      if (kind) {
        // Mute leaves out conversations that are only a draft, as its menu does.
        const rows = kind === "mute" ? labelableRows(targets) : targets;
        const action = rows.length > 0 ? toggleFor(kind, rows) : null;
        if (action) {
          e.preventDefault();
          act(
            action,
            rows.map((t) => t.id),
          );
        }
        return;
      }
      // Gmail's keys for important and not important: each does one thing,
      // whatever the rows show, which can be behind (an Undo on its way).
      // Rust leaves the ones already so alone.
      if (plain && ["=", "+", "-"].includes(e.key)) {
        const important = e.key !== "-";
        const rows = labelableRows(targets);
        if (rows.length > 0) {
          e.preventDefault();
          act(
            { kind: "important", important },
            rows.map((t) => t.id),
          );
        }
        return;
      }
      // Delete (⌫, or the forward delete key): Move to Trash or Archive,
      // as chosen in Settings → Viewing.
      if (plain && !e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) {
        const action = deleteKeyAction(viewingPrefs.get().deleteKey, targets);
        if (action) {
          e.preventDefault();
          act(
            action,
            targets.map((t) => t.id),
          );
        }
        return;
      }
      if (plain && e.key === "v" && labelableRows(targets).length > 0) {
        e.preventDefault();
        const button = moveMenuButton();
        if (button) setMoveMenu({ anchor: anchorBelow(button), ids: null });
        return;
      }
      if (plain && e.shiftKey && e.key === "T") {
        e.preventDefault();
        runRef.current("createTask");
        return;
      }
      if (plain && e.key === "l" && targets.length > 0) {
        e.preventDefault();
        const button = labelPickerButton();
        if (button) {
          setLabelFor(null);
          setLabelAnchor(anchorBelow(button));
        }
        return;
      }
      if (plain && e.key === "c") {
        e.preventDefault();
        startNew();
        return;
      }
      const replyKinds = { r: "reply", a: "replyAll", f: "forward" } as const;
      const replyKind = plain ? replyKinds[e.key as keyof typeof replyKinds] : undefined;
      // Writing a reply happens in the conversation, so it's previewed.
      if (replyKind && chosenId !== null) {
        e.preventDefault();
        setSelectedId(chosenId);
        setReaderOpen(true);
        void compose.startReply(replyKind, chosenId, { inTrashView });
        return;
      }
      if (plain && e.key === "x" && chosenId !== null) {
        e.preventDefault();
        setChecked(toggleChecked(checked, chosenId, chosenId));
        return;
      }
      // Enter or `o` previews the selected row, showing the reader again
      // as its toolbar button does.
      if (
        plain &&
        (e.key === "o" || (e.key === "Enter" && enterOpens(e.target))) &&
        chosenId !== null &&
        !(readerOpen && selectedId !== null)
      ) {
        e.preventDefault();
        setSelectedId(chosenId);
        setReaderOpen(true);
        return;
      }
      const previewing = readerOpen && selectedId !== null;
      // → or Enter with a conversation previewed: it takes the keyboard,
      // and ↑ / ↓ go through its emails (owner, 2026-11-23). From the
      // conversation, ← or Esc come back here.
      if (
        plain &&
        !e.shiftKey &&
        previewing &&
        (e.key === "ArrowRight" || e.key === "Enter") &&
        // From the list only (a focused splitter takes → to resize).
        enterOpens(e.target) &&
        !e.defaultPrevented &&
        focusReader()
      ) {
        e.preventDefault();
        return;
      }
      // Space / ⇧Space: the open email a screenful down or up (not on a
      // focused button, which Space presses).
      if (
        plain &&
        e.key === " " &&
        previewing &&
        !(e.target instanceof Element && e.target.closest("button, a"))
      ) {
        if (pageReader(e.shiftKey ? -1 : 1)) e.preventDefault();
        return;
      }
      // n / p: the next or previous email in the open conversation.
      if (plain && !e.shiftKey && (e.key === "n" || e.key === "p") && previewing) {
        if (stepEmail(e.key === "n" ? "next" : "prev")) e.preventDefault();
        return;
      }
      // ⇧↓ / ⇧↑: pick the rows from the selected one to here, as in Mail.
      const grow = rangeKeyFor(e, isEditable(e.target));
      if (grow) {
        e.preventDefault();
        if (chosenId === null) {
          setCursorId(moveSelection(threads, null, grow));
          return;
        }
        const end = moveSelection(threads, rangeEnd ?? chosenId, grow);
        if (end === null) return;
        setChecked(rangeBetween(threads, chosenId, end));
        setRangeEnd(end);
        return;
      }
      const nav = navKeyFor(e, isEditable(e.target));
      if (!nav) return;
      e.preventDefault();
      // With a preview showing, j/k preview the next one; without, they
      // only move the selection (owner, 2026-10-24).
      const moved = moveKeyboard(
        threads,
        { previewed: selectedId, selected: cursorId, previewing: readerOpen },
        nav,
        listPageRows(),
      );
      setSelectedId(moved.previewed);
      setCursorId(moved.selected);
      // The keyboard has left the ⇧ range's end (its picks stay picked), so
      // the list follows the selection again, for the eye and screen readers.
      setRangeEnd(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    threads,
    selectedId,
    cursorId,
    chosenId,
    rangeEnd,
    readerOpen,
    checked,
    targets,
    act,
    toggleSidebar,
    toggleReader,
    startNew,
    openPalette,
    compose,
    goTo,
    baseSelection.accounts,
    settings,
    subscriptions,
    openSettings,
    commandsRef,
    runRef,
    findShownRef,
    single,
    peekShown,
    closePeek,
    tabs,
    openCategory,
    showCategory,
    inTrashView,
    finding,
  ]);

  if (accountsQuery.isPending) return null;
  if (showOnboarding(accountList.length, onboardingProgress))
    return (
      <>
        <Onboarding setup={setup.data} accounts={accountList} />
        {/* A reset lands here (the new cache has no accounts). */}
        <div className="fixed top-12 right-3 z-50 flex flex-col gap-2">
          <CacheResetNotice />
          <RequiredUpdateNotice />
        </div>
      </>
    );

  // Settings shows its sections in the sidebar, so the sidebar shows too.
  const sidebarShown = sidebarDocked || settings !== null;
  const onAccountRemoved = (id: AccountId) => {
    // Lists that keep rows read during a visit (Unread, a saved search for
    // unread mail) are forgotten, so none keeps the removed account's mail.
    queryClient.removeQueries({
      queryKey: ["threads"],
      predicate: ({ queryKey }) => {
        const view = queryKey[2] as MailView | undefined;
        return view !== undefined && keepsRead(view, savedSearchList ?? []);
      },
    });
    // Leave views that only showed that account's mail, and close its
    // conversation if one was open.
    if (chosen && selectionNeedsAccount(chosen, id, labels)) {
      setChosen(null);
      setSearch("");
    }
    // An edit of a saved search for that account, or with it picked: the
    // edit ends (the saved search for it is deleted with it).
    if (editingSearch && (editingSearch.account === id || editAccount === id)) cancelEdit();
    if (threads.find((t) => t.id === selectedId)?.accountId === id) setSelectedId(null);
  };
  // The reader only appears with a conversation to show.
  const readerVisible = readerOpen && selectedId !== null;
  // Moving on to another conversation, or hiding this one, ends its find.
  if (finding && (!readerOpen || finding.threadId !== selectedId)) setFinding(null);
  // At the narrowest, the list and the reader take turns: the open
  // conversation fills the window, and going back shows the list.
  const listShown = !single || !readerVisible;
  const targetIds = targets.map((t) => t.id);
  // While Subscriptions covers the mail, its conversations can't be acted on.
  const covered = subscriptions !== null;
  const toggle = (kind: "read" | "archive" | "star" | "trash" | "spam") => {
    if (covered) return null;
    const action = toggleFor(kind, targets);
    return action ? { action, run: () => act(action, targetIds) } : null;
  };
  const toolbarActions: ToolbarActions = {
    archive: toggle("archive"),
    trash: toggle("trash"),
    spam: toggle("spam"),
    read: toggle("read"),
    star: toggle("star"),
    move:
      labelableRows(targets).length > 0 && !covered
        ? (button: HTMLElement) =>
            setMoveMenu((open) => (open ? null : { anchor: anchorBelow(button), ids: null }))
        : null,
    label:
      targets.length > 0 && !covered
        ? (button: HTMLElement) => {
            setLabelFor(null);
            setLabelAnchor((open) => (open ? null : anchorBelow(button)));
          }
        : null,
    more:
      targets.length > 0 && !covered
        ? (button: HTMLElement) => setMoreAnchor((open) => (open ? null : anchorBelow(button)))
        : null,
  };
  // The label picker's conversations: the menu's rows if opened from it.
  const pickerRows = labelFor ? threads.filter((t) => labelFor.includes(t.id)) : targets;
  const pickerIds = pickerRows.map((t) => t.id);
  const pickerAccount = pickerRows[0]?.accountId;
  const pickerLabels = labels.filter((l) => l.accountId === pickerAccount);
  // Move to's conversations, without those that are only a draft.
  const movedIds = moveMenu?.ids;
  const moveRows = labelableRows(
    movedIds ? threads.filter((t) => movedIds.includes(t.id)) : targets,
  );
  const moveIds = moveRows.map((t) => t.id);
  const moveAccount = moveRows[0]?.accountId;
  const moveLabels = labels.filter((l) => l.accountId === moveAccount);
  // The right-click menu's conversations, and what each action would do.
  const menuRows = rowMenu ? menuTargets(threads, checked, rowMenu.clicked) : [];

  return (
    <div className="relative flex h-full flex-col bg-glass-sidebar">
      {settings ? (
        <SettingsTitleBar section={shownSection ?? "general"} />
      ) : (
        <Toolbar
          search={search}
          onSearch={(text) => {
            setSubscriptions(null);
            setSearch(text);
          }}
          onSearchDone={setToResults}
          searchOptions={{
            open: searchOptionsOpen,
            onOpen: setSearchOptionsOpen,
            // The accounts the search covers without `account:`: the
            // saved search's while one is edited, else the sidebar's.
            scope: editingSearch
              ? editAccount === null
                ? accountList.map((a) => a.id)
                : [editAccount]
              : baseSelection.accounts.kind === "all"
                ? accountList.map((a) => a.id)
                : baseSelection.accounts.ids,
            onSave: () => {
              setSearchOptionsOpen(false);
              saveSearch();
            },
          }}
          actions={toolbarActions}
          sidebarOpen={sidebarDocked}
          syncAttention={syncAttention(syncStates)}
          readerOpen={readerOpen}
          hasSelection={chosenId !== null}
          count={covered ? 0 : targets.length}
          names={Object.fromEntries(allCommands.map((c) => [c.id, c.title]))}
          onToggleSidebar={clickSidebar}
          onSidebarHover={hoverSidebar}
          onToggleReader={toggleReader}
          canCompose={accountList.length > 0}
          onCompose={startNew}
          targetKey={targetIds.join(",")}
          opening={
            checked.size === 0 &&
            readerVisible &&
            targets.length === 1 &&
            targets[0]!.id === openedUnread
          }
          markRead={markRead}
          showReaderToggle={!single}
          overflow={overflow}
          onOverflow={setOverflow}
        />
      )}
      <div className="flex min-h-0 flex-1 pr-2 pb-2">
        {/* Panels stay mounted and slide: the wrapper animates its width and
            clips, while the content keeps its own width (no reflow) and fades
            in from the side. Closed, the sidebar leaves an 8px gutter. */}
        <div
          className="panel-slide on-glass flex shrink-0 overflow-hidden"
          style={{ width: sidebarShown ? sidebarWidth + SPLITTER_WIDTH : SPLITTER_WIDTH }}
          inert={!sidebarShown}
        >
          <div
            className="panel-slide-content flex shrink-0"
            data-open={sidebarShown}
            // Under the docking peek, already in place: no slide of its own.
            data-instant={peek === "docking" || undefined}
            style={{ width: sidebarWidth + SPLITTER_WIDTH }}
          >
            {/* Settings' sections cover the mail sidebar, which stays as it
                was (folds, scroll) underneath. While a peek docks over it,
                it's hidden (not faded), so its text isn't drawn twice, and
                shows again in the same frame the peek goes. */}
            <div
              className="relative flex shrink-0"
              style={{ visibility: peek === "docking" ? "hidden" : undefined }}
            >
              <div className={`flex ${settings ? "invisible" : ""}`} inert={settings !== null}>
                <Sidebar
                  accounts={accountList}
                  width={sidebarWidth}
                  syncStates={syncStates}
                  selection={baseSelection}
                  onSelect={goTo}
                  onAccountRemoved={onAccountRemoved}
                  onOpenSettings={openSettings}
                  signIn={signIn}
                  errorInNotice={signedOutNotices.list.some((a) => a.email === signIn.hint)}
                  onEditSavedSearch={startEditing}
                  subscriptions={subscriptions}
                  onSubscriptions={openSubscriptions}
                />
              </div>
              {settings && (
                <div className="absolute inset-0 flex">
                  <SettingsNav
                    section={shownSection ?? "general"}
                    subscription={subscription}
                    width={sidebarWidth}
                    onSelect={setSettings}
                    onClose={() => setSettings(null)}
                  />
                </div>
              )}
            </div>
            <Splitter
              label="Resize sidebar"
              width={sidebarWidth}
              onResize={resizeSidebar}
              onReset={() => saveLayout({ ...layout, sidebarWidth: SIDEBAR_WIDTH.initial })}
            />
          </div>
        </div>
        {(peek === "docking" || (peek !== "closed" && !sidebarShown)) && (
          // The hidden sidebar, floating over the list for a peek.
          <div
            // `on-glass` as the sidebar's own panel has, so its text is the
            // same weight and nothing changes when it hands over.
            className="sidebar-peek on-glass absolute top-10 bottom-2 left-2 z-30 flex overflow-hidden rounded-[10px] pt-1 pr-2"
            data-leaving={peek === "leaving" || undefined}
            data-docking={peek === "docking" || undefined}
            onPointerEnter={(e) => {
              // Sliding out from under a pointer that hasn't moved isn't
              // coming back onto it (see `lastPointer`). WebKit sends the
              // "entered" of a real move before its "moved", so the
              // position differs then.
              const at = lastPointer.current;
              const still = at === null || (at.x === e.clientX && at.y === e.clientY);
              if (peek === "leaving" && still) return;
              hoverSidebar(true);
            }}
            onPointerLeave={() => hoverSidebar(false)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || imeKey(e)) return;
              // Handled here, and not again by the window's own Esc.
              e.stopPropagation();
              closePeek();
            }}
          >
            <Sidebar
              accounts={accountList}
              width={sidebarWidth}
              syncStates={syncStates}
              selection={baseSelection}
              onSelect={goTo}
              onAccountRemoved={onAccountRemoved}
              onOpenSettings={openSettings}
              signIn={signIn}
              errorInNotice={signedOutNotices.list.some((a) => a.email === signIn.hint)}
              onEditSavedSearch={startEditing}
              subscriptions={subscriptions}
              onSubscriptions={openSubscriptions}
            />
          </div>
        )}
        <div className="relative flex min-w-0 flex-1">
          <div
            ref={panesRef}
            className={`flex min-w-0 flex-1 ${settings || subscriptions ? "invisible" : ""}`}
            inert={settings !== null || subscriptions !== null}
          >
            {/* The list is the body: a rounded card on the glass. With the
              reader hidden it grows to fill; growth animates with the reader. */}
            <section
              className="panel panel-slide flex min-w-0 flex-col overflow-hidden"
              style={
                single
                  ? // Taking turns: the whole width, or none while a
                    // conversation shows (kept, so it returns as it was).
                    { flex: listShown ? "1 1 0px" : "0 0 0px", minWidth: 0 }
                  : {
                      flex: `${readerVisible ? 0 : 1} 1 ${layout.listShare * 100}%`,
                      minWidth: LIST_WIDTH.min,
                    }
              }
              inert={!listShown}
            >
              {/* With the Inbox's category tabs, 2px more above the row, so
                  the groove isn't tight to the card's top (owner, 2026-11-28). */}
              <div
                className={`flex shrink-0 items-center gap-2 px-4 ${tabs ? "h-[42px] pt-0.5" : "h-10"}`}
              >
                {editingSearch ? (
                  // Changing a saved search's search: what it will show is below.
                  <>
                    <h2 data-card-title className="flex min-w-0 items-baseline gap-1.5 text-sm">
                      <span className="shrink-0 text-xs text-content/55">Editing</span>
                      <span className="truncate font-semibold">{editingSearch.name}</span>
                    </h2>
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      {/* Hidden while the text names its own accounts. */}
                      {accountList.length > 1 && !hasAccountTerm(editQuery) && (
                        <select
                          aria-label="Accounts"
                          value={editAccount ?? ""}
                          onChange={(e) =>
                            setEditAccount(e.target.value ? Number(e.target.value) : null)
                          }
                          className="h-6 max-w-48 rounded-md bg-selection px-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
                        >
                          <option value="">All accounts</option>
                          {accountList.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.email}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="h-6 rounded-md px-2 text-xs text-content/60 hover:bg-selection hover:text-content"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!search.trim()}
                        onClick={saveSearch}
                        className="h-6 rounded-md px-2 text-xs ring-1 ring-stroke hover:bg-selection disabled:opacity-50"
                      >
                        Save as new…
                      </button>
                      <button
                        type="button"
                        disabled={!search.trim()}
                        onClick={saveEdit}
                        className="h-6 rounded-md bg-accent px-2.5 text-xs font-medium text-white hover:brightness-110 disabled:opacity-60"
                      >
                        Save
                      </button>
                    </span>
                  </>
                ) : (
                  /* The toys read the title (`data-card-title`) to keep it readable. */
                  <h2 data-card-title className="truncate text-sm font-semibold">
                    {shownSaved
                      ? savedTitle(shownSaved, accountList)
                      : selectionTitle(selection, accountList, labels)}
                  </h2>
                )}
                {!editingSearch && shownSaved && (
                  <>
                    <span
                      className="selectable min-w-0 truncate rounded bg-selection px-1.5 font-mono text-[11px] text-content/55"
                      title={shownSaved.query}
                    >
                      {shownSaved.query}
                    </span>
                    {checked.size === 0 && (
                      <button
                        type="button"
                        onClick={() => startEditing(shownSaved)}
                        className="ml-auto h-6 shrink-0 rounded-md px-2 text-xs text-content/60 hover:bg-selection hover:text-content"
                      >
                        Edit
                      </button>
                    )}
                  </>
                )}
                {!editingSearch && selection.view.kind === "search" && checked.size === 0 && (
                  <button
                    type="button"
                    onClick={saveSearch}
                    title="Keep this search in the sidebar"
                    className="ml-auto flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-content/70 ring-1 ring-stroke hover:bg-selection hover:text-content"
                  >
                    <BookmarkIcon size={13} />
                    Save search
                  </button>
                )}
                {tabs && (
                  <CategoryTabs
                    tabs={tabs}
                    open={openCategory}
                    unread={(c) => categoryUnread(categoryCounts ?? [], countedAccounts, c)}
                    onOpen={showCategory}
                  />
                )}
                {checked.size === 0 &&
                  selection.view.kind === "system" &&
                  selection.view.label === "spam" &&
                  threads.length > 0 && <EmptySpamButton accounts={selection.accounts} />}
                {checked.size > 0 && (
                  <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-content/55">
                    {checked.size} selected
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 hover:bg-selection hover:text-content"
                      onClick={() => setChecked(NONE)}
                      title="Clear selection (Esc)"
                    >
                      Clear
                    </button>
                  </span>
                )}
              </div>
              <EndedBanner info={license} accounts={accountList} onEnterKey={enterKey} />
              <VacationBanner
                accounts={accountList}
                onOpenSettings={() => setSettings("vacation")}
              />
              {/* With category tabs, the list (rows, loading or empty) is
                  their tab panel: always mounted, named by the open tab,
                  and the next Tab stop after the strip. */}
              <div
                id={INBOX_TABPANEL_ID}
                role={tabs ? "tabpanel" : undefined}
                aria-labelledby={tabs ? categoryTabId(openCategory) : undefined}
                tabIndex={tabs ? 0 : undefined}
                className="flex min-h-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:ring-inset"
              >
                <ThreadList
                  labels={labels}
                  viewingLabel={selection.view.kind === "userLabel" ? selection.view.labelId : null}
                  viewKey={selectionKey(selection)}
                  view={selection.view}
                  placeholder={threadsQuery.isPlaceholderData}
                  threads={threads}
                  onSwipe={(id, action) => act(action, [id])}
                  accounts={accounts}
                  showAccount={showAccount}
                  selectedId={selectedId}
                  cursorId={cursorId}
                  keepInView={rangeEnd ?? chosenId}
                  checked={checked}
                  onSelect={(id, how) => {
                    // ⌘-click picks or unpicks one; ⇧-click picks a range.
                    // Either way the open conversation stays as it is.
                    if (how === "toggle") {
                      setChecked(toggleChecked(checked, selectedId, id));
                      return;
                    }
                    if (how === "range") {
                      setChecked(rangeChecked(threads, checked, selectedId, id));
                      return;
                    }
                    setChecked(NONE);
                    // A conversation that's only a draft opens in the composer,
                    // as in Gmail, rather than as a preview.
                    if (threads.find((t) => t.id === id)?.onlyDraft) {
                      void resumeThreadDraft(id);
                      return;
                    }
                    setSelectedId(id);
                    // Clicking the open conversation again also brings it back.
                    setReaderOpen(true);
                    // Opening one of its results means the search was used.
                    if (search.trim()) rememberSearch(search);
                  }}
                  // Nothing selected also slides the reader closed.
                  onClearSelection={() => {
                    setChecked(NONE);
                    setSelectedId(null);
                    setCursorId(null);
                  }}
                  // The menu is about the clicked row (or all picks, if it's
                  // one); nothing opens, and the reader stays as it is.
                  onRowMenu={(id, at) => setRowMenu({ at, clicked: id })}
                  menuRowId={rowMenu?.clicked ?? null}
                  // Not while the previous view's list stands in for this one.
                  hasMore={(hasNextPage && !threadsQuery.isPlaceholderData) || fromGmail}
                  loadMore={loadMore}
                  loading={
                    threadsQuery.isPending ||
                    isFetchingNextPage ||
                    waitForRead ||
                    (countsPending && threads.length === 0)
                  }
                  // With the edit box emptied there's no text to ask Gmail
                  // for: no Try again either (`shownOlder`).
                  older={shownOlder}
                  empty={
                    <EmptyState
                      state={emptyState}
                      swapKey={emptyStateKey(emptyView, firstSyncing, accountList.length === 0)}
                      action={emptyAction}
                    />
                  }
                />
              </div>
            </section>
            <div
              className="panel-slide on-glass flex overflow-hidden"
              style={{
                flex: `${readerVisible ? 1 : 0} 1 0px`,
                minWidth: readerVisible && !single ? SPLITTER_WIDTH + READER_MIN_WIDTH : 0,
              }}
              inert={!readerVisible}
            >
              <div
                className="panel-slide-content from-right flex flex-1"
                data-open={readerVisible}
                style={{ minWidth: single ? 0 : SPLITTER_WIDTH + READER_MIN_WIDTH }}
              >
                {!single && (
                  <Splitter
                    label="Resize conversation list"
                    width={Math.round(layout.listShare * panesWidth)}
                    onResize={resizeList}
                    onReset={() => saveLayout({ ...layout, listShare: LIST_SHARE.initial })}
                  />
                )}
                {/* The reader sits on the glass like a right-hand sidebar. While
                  it slides closed it keeps showing the last conversation. */}
                <main className="flex min-w-0 flex-1 flex-col">
                  {shownId !== null && (
                    <ThreadReader
                      threadId={shownId}
                      accounts={accounts}
                      inTrashView={inTrashView}
                      visit={visit}
                      visible={readerVisible}
                      finding={finding?.threadId === shownId ? finding.run : 0}
                      onFindClose={() => setFinding(null)}
                      back={
                        single
                          ? {
                              label: shownSaved
                                ? savedTitle(shownSaved, accountList)
                                : selectionTitle(selection, accountList, labels),
                              onBack: () => setReaderOpen(false),
                            }
                          : undefined
                      }
                      people={people}
                      onEmailAction={onEmailAction}
                      onUnmute={(id) => act({ kind: "mute", muted: false }, [id])}
                      onReportSpam={(id) => act({ kind: "spam", spam: true }, [id])}
                      renderFooter={(detail) => (
                        <ReplyArea
                          detail={detail}
                          identities={identities}
                          accounts={accountList}
                          inTrashView={inTrashView}
                          onStart={(kind) =>
                            void compose.startReply(kind, detail.thread.id, { inTrashView })
                          }
                          onSwitch={(id, kind) => void compose.switchKind(id, kind)}
                          onSend={(entry, archive) =>
                            archive ? sendAndArchive(entry) : compose.send(entry.draft)
                          }
                        />
                      )}
                    />
                  )}
                </main>
              </div>
            </div>
          </div>
          {subscriptions && (
            <div className="absolute inset-0 flex">
              <SubscriptionsPage
                // Another set of accounts is another visit.
                key={JSON.stringify(subscriptions)}
                accounts={accountList}
                filter={subscriptions}
                onShowEmails={(list) => {
                  goTo({
                    accounts: { kind: "only", ids: [list.accountId] },
                    view: { kind: "allMail" },
                  });
                  setSearch(senderSearch(list.address));
                }}
                onClose={() => setSubscriptions(null)}
              />
            </div>
          )}
          {settings && (
            <div className="absolute inset-0 flex">
              <SettingsPage
                section={shownSection ?? "general"}
                accounts={accountList}
                syncStates={syncStates}
                onAccountRemoved={onAccountRemoved}
                onSelect={setSettings}
                onClose={() => setSettings(null)}
                templateTarget={templateTarget}
                onTemplateTargetSeen={() => setTemplateTarget({ edit: null })}
                keyWanted={keyWanted}
                onKeySeen={() => setKeyWanted(false)}
              />
            </div>
          )}
        </div>
      </div>
      {labelAnchor && pickerRows.length > 0 && (
        <LabelPicker
          anchor={labelAnchor}
          follow={
            labelFor
              ? undefined
              : () => {
                  const button = labelPickerButton();
                  return button ? anchorBelow(button) : null;
                }
          }
          labels={pickerLabels}
          targets={pickerRows}
          onToggle={(label) => {
            const action = labelToggle(pickerRows, label);
            act(action, pickerIds);
            // Removing the label of the view you're in sends the
            // conversation away (and opens the next): the picker would now
            // be about a different conversation, so it closes.
            if (leavesView(action, selection.view)) setLabelAnchor(null);
          }}
          onCreate={(name) => {
            const account = pickerAccount;
            if (account === undefined) return;
            unwrap(commands.labelCreate(account, name))
              .then((label) => act({ kind: "labels", add: [label], remove: [] }, pickerIds))
              .catch((e: unknown) =>
                showToast({
                  tone: "error",
                  message: `Couldn’t create the label: ${e instanceof Error ? e.message : String(e)}`,
                }),
              );
          }}
          onClose={() => {
            setLabelAnchor(null);
            setLabelFor(null);
          }}
        />
      )}
      {moveMenu && moveRows.length > 0 && (
        <MoveMenu
          anchor={moveMenu.anchor}
          follow={
            moveMenu.ids
              ? undefined
              : () => {
                  const button = moveMenuButton();
                  return button ? anchorBelow(button) : null;
                }
          }
          labels={moveLabels}
          viewing={selection.view.kind === "userLabel" ? selection.view.labelId : null}
          targets={moveRows}
          onMove={(label) => act(moveTo(label, moveRows, moveLabels), moveIds)}
          onAction={(action) =>
            act(
              action,
              // Those in the Inbox already stay as they are.
              action.kind === "archive"
                ? moveRows.filter((t) => !t.inInbox).map((t) => t.id)
                : moveIds,
            )
          }
          onCreate={(name) => {
            if (moveAccount === undefined) return;
            unwrap(commands.labelCreate(moveAccount, name))
              .then((label) => actNow.current(moveTo(label, moveRows, moveLabels), moveIds))
              .catch((e: unknown) =>
                showToast({
                  tone: "error",
                  message: `Couldn’t create the label: ${e instanceof Error ? e.message : String(e)}`,
                }),
              );
          }}
          onClose={() => setMoveMenu(null)}
        />
      )}
      {emailLabels && emailLabelsThread && emailLabelsOf && (
        <LabelPicker
          anchor={emailLabels.anchor}
          follow={() => shownEmailAnchor(emailLabels.email)}
          labels={labels.filter((l) => l.accountId === emailLabelsOf.accountId)}
          targets={[emailLabelsOf]}
          onToggle={(label) => {
            const has = labelState([emailLabelsOf], label) === "all";
            changeEmails(
              emailLabelsOf.threadId,
              {
                kind: "labels",
                ids: [emailLabelsOf.id],
                add: has ? [] : [label],
                remove: has ? [label] : [],
              },
              emailLabelsThread.messages,
            );
          }}
          onCreate={(name) => {
            const { accountId, threadId, id } = emailLabelsOf;
            const before = emailLabelsThread.messages;
            unwrap(commands.labelCreate(accountId, name))
              .then((label) =>
                changeEmails(
                  threadId,
                  { kind: "labels", ids: [id], add: [label], remove: [] },
                  before,
                ),
              )
              .catch((e: unknown) =>
                showToast({
                  tone: "error",
                  message: `Couldn’t create the label: ${e instanceof Error ? e.message : String(e)}`,
                }),
              );
          }}
          onClose={() => setEmailLabels(null)}
        />
      )}
      {openCard && (
        <ComposeCard
          key={openCard.draft.id}
          entry={openCard}
          identities={identities}
          accounts={accountList}
          onSend={(archive) => (archive ? sendAndArchive(openCard) : compose.send(openCard.draft))}
          onSwitch={(id, kind) => void compose.switchKind(id, kind)}
        />
      )}
      <div className="fixed top-12 right-3 z-50 flex flex-col gap-2">
        <SignedOutNotices
          list={signedOutNotices.list}
          onDismiss={signedOutNotices.dismiss}
          signIn={signIn}
          tip={
            showsSignOutTip(license, accountList, signedOutNotices.list, tipHidden)
              ? { text: SIGN_OUT_TIP, onCompare: compareRoutes, onHide: hideTip }
              : undefined
          }
        />
        <CacheResetNotice signIn={signIn} />
        <UpdateNotice />
        <CodeNotices
          onOpen={(id) => {
            setSelectedId(id);
            setReaderOpen(true);
          }}
        />
      </div>
      <WhatsNewSheet />
      <ImportSheet
        selectedAccount={
          baseSelection.accounts.kind === "only" && baseSelection.accounts.ids.length === 1
            ? baseSelection.accounts.ids[0]!
            : null
        }
      />
      <MinimizedTabs
        entries={composeState.cards.filter((c) => c.minimized)}
        accounts={accountList}
        besideCard={openCard !== undefined && cardSpot === "bottom-right"}
        extra={<ImportTab accounts={accountList} />}
      />
      {rowMenu && menuRows.length > 0 && (
        <Menu anchor={rowMenu.at} onClose={() => setRowMenu(null)} label="Conversation">
          {commandsFor(menuRows).map((c, _i, list) => {
            if (c.unlisted) return null;
            // Replies only for one conversation; a line after them, and
            // before the rules (where Gmail and Mail draw one too).
            // The AI ones too, while AI isn't set up (Settings → AI).
            // Save as template too: only for an email you sent, as Send again.
            const reply = [
              "reply",
              "replyAll",
              "forward",
              "replyAi",
              "sendAgain",
              "createTask",
              "createEvent",
              "summarize",
              "saveAsTemplate",
            ];
            if (reply.includes(c.id) && !c.enabled) return null;
            // About text selected in an email, not the row.
            if (c.id === "translate") return null;
            // Rarely used: in the toolbar's More menu instead (owner).
            if (c.id === "print" || c.id === "find") return null;
            const line =
              (c.id === "archive" && list[0]?.enabled) ||
              c.id === "filterLike" ||
              c.id === "original";
            return (
              <Fragment key={c.id}>
                {line && <MenuSeparator />}
                <MenuItem
                  icon={commandIcon(c) ?? MoreIcon}
                  disabled={!c.enabled}
                  hint={c.key}
                  onSelect={() => {
                    const at = rowMenu.at;
                    setRowMenu(null);
                    runCommand(c.id, menuRows, at);
                  }}
                >
                  {c.title}
                </MenuItem>
              </Fragment>
            );
          })}
        </Menu>
      )}
      {moreAnchor && targets.length > 0 && (
        <Menu anchor={moreAnchor} onClose={() => setMoreAnchor(null)} label="More">
          {moreMenu(conversationList, OVERFLOW_ORDER.slice(0, overflow)).map((group, i) => (
            <Fragment key={group[0]!.id}>
              {i > 0 && <MenuSeparator />}
              {group.map((c) => (
                <MenuItem
                  key={c.id}
                  icon={commandIcon(c) ?? MoreIcon}
                  disabled={!c.enabled}
                  hint={c.key}
                  onSelect={() => {
                    setMoreAnchor(null);
                    // Labels opens its picker under More, where the menu was,
                    // as `l` does, so it follows that button too.
                    runCommand(c.id, targets);
                  }}
                >
                  {c.title}
                </MenuItem>
              ))}
            </Fragment>
          ))}
        </Menu>
      )}
      {blocking && (
        <BlockSenderDialog
          accountId={blocking.accountId}
          email={blocking.email}
          onClose={() => setBlocking(null)}
        />
      )}
      {unsubscribeFor !== null && (
        <UnsubscribeDialog email={unsubscribeFor} onClose={() => setUnsubscribeFor(null)} />
      )}
      {emailForm?.kind === "task" && (
        <TaskDialog
          key={emailForm.run}
          form={emailForm}
          refused={emailForm.refused}
          provider={fillsIn(ai, aiStatus)}
          onAdd={(task, archive) => submitTask(emailForm, task, archive)}
          onClose={() => closeEmailForm(emailForm)}
        />
      )}
      {emailForm?.kind === "event" && (
        <EventDialog
          key={emailForm.run}
          form={emailForm}
          refused={emailForm.refused}
          provider={fillsIn(ai, aiStatus)}
          onSignedIn={() =>
            setEmailForms((forms) =>
              forms.map((f) =>
                f.kind === "event" && f.accountId === emailForm.accountId && f.refused
                  ? { ...f, refused: { ...f.refused, needsSignIn: false } }
                  : f,
              ),
            )
          }
          onAdd={(event, archive) => submitEvent(emailForm, event, archive)}
          onClose={() => closeEmailForm(emailForm)}
        />
      )}
      {originalFor !== null && (
        <ShowOriginalDialog
          threadId={originalFor.threadId}
          messageId={originalFor.messageId}
          onClose={() => setOriginalFor(null)}
        />
      )}
      {printFor && (
        <PrintView
          key={printFor.run}
          run={printFor.run}
          threadId={printFor.threadId}
          messageId={printFor.messageId}
        />
      )}
      {templateFrom && (
        <SaveAsTemplateDialog
          key={templateFrom.run}
          draft={templateFrom.draft}
          onClose={() => setTemplateFrom(null)}
        />
      )}
      {ruleEditor && (
        <RuleEditor
          target={ruleEditor}
          accounts={accountList}
          onClose={() => setRuleEditor(null)}
        />
      )}
      {savedDialog && (
        <SavedSearchDialog
          mode={savedDialog}
          accounts={accountList}
          busy={savedBusy}
          error={savedError}
          onCancel={() => setSavedDialog(null)}
          onSave={(input) => {
            setSavedBusy(true);
            setSavedError(null);
            createSaved(input)
              .then((folder) => {
                setSavedDialog(null);
                // A new one shows where it's saved, even if the section was folded.
                forgetFold(SAVED_SEARCHES_FOLD);
                goTo(savedSelection(folder));
              })
              .catch((e: unknown) => setSavedError(e instanceof Error ? e.message : String(e)))
              .finally(() => setSavedBusy(false));
          }}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          onClose={() => {
            setPaletteOpen(false);
            setPaletteEmail(null);
          }}
          items={[
            // Above the conversation's commands, which come next.
            ...(paletteEmail !== null
              ? EMAIL_ACTIONS.filter((a) => {
                  const m = queryClient
                    .getQueryData<ThreadDetail>(keys.thread(paletteEmail.threadId))
                    ?.messages.find((e) => e.id === paletteEmail.messageId);
                  // Unsubscribe and React only for an email known to offer it. Create a
                  // task is always here: it can open Settings first.
                  return m === undefined
                    ? a.id !== "unsubscribe" && a.id !== "react"
                    : emailActionApplies(a.id, m, true);
                }).map((a) => ({
                  id: `email:${a.id}`,
                  group: "This email",
                  title: a.paletteTitle,
                  icon: EMAIL_ACTION_ICONS[a.id],
                  run: () => onEmailAction(a.id, paletteEmail),
                }))
              : []),
            ...paletteItems({
              commands: allCommands,
              run: (id) => runCommand(id),
              openSettings,
              screensavers:
                flags.screensavers && threads.length === 0 && !threadsQuery.isPending
                  ? SCREENSAVERS.map(({ id, label }) => ({ id, label }))
                  : [],
              startScreensaver: (id) =>
                window.dispatchEvent(new CustomEvent(SCREENSAVER_EVENT, { detail: id })),
              destinations: destinations(accountList, labels, nudgeCounts),
              goTo,
              templates: accountList.length ? (templates ?? []) : [],
              startFromTemplate,
              manageTemplates: () => openTemplates({ edit: null }),
              savedSearches: [
                ...savedSearches.map((f) => ({
                  id: `saved:${f.id}`,
                  group: "Go to",
                  title: `Go to ${f.name}`,
                  detail:
                    f.account !== null && accountList.length > 1
                      ? (accountList.find((a) => a.id === f.account)?.email ?? null)
                      : "Saved search",
                  icon: SavedSearchIcon,
                  run: () => goTo(savedSelection(f)),
                })),
                ...(selection.view.kind === "search" && !editingSearch
                  ? [
                      {
                        id: "saved:save",
                        group: "Mail",
                        title: "Save search…",
                        icon: BookmarkIcon,
                        run: saveSearch,
                      },
                    ]
                  : []),
                ...(shownSaved && !editingSearch
                  ? [
                      {
                        id: "saved:edit",
                        group: "Mail",
                        title: "Edit saved search…",
                        icon: SavedSearchIcon,
                        run: () => startEditing(shownSaved),
                      },
                    ]
                  : []),
              ],
              categories: (tabs ?? [])
                .filter((c) => c !== openCategory)
                .map((c) => ({
                  id: c,
                  title: CATEGORY_TITLES[c],
                  run: () => showCategory(c),
                })),
            }),
          ]}
        />
      )}
      {shortcutsOpen && <ShortcutsHelp onClose={() => setShortcutsOpen(false)} />}
      <Toasts />
    </div>
  );
}

/** A task's or an event's form. `run` tells two for one email apart. */
type OpenForm = EmailForm & { run: number } & (
    | { kind: "task"; refused: RefusedEmailTask | null }
    | { kind: "event"; refused: RefusedEmailEvent | null }
  );

/** Numbers the forms (`OpenForm`). */
let emailFormRuns = 0;

/** Says a saved search couldn't be saved, and why. */
function savedFailed(e: unknown) {
  showToast({
    tone: "error",
    message: `Couldn’t save the search: ${e instanceof Error ? e.message : String(e)}`,
  });
}
