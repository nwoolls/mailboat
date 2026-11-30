import { useRef, useState } from "react";
import { panels, toggleFold } from "../../layout/ui/panels";
import type {
  Account,
  AccountFilter,
  AccountId,
  AccountSyncState,
  MailView,
  SavedSearch,
} from "../../../platform/tauri/bindings";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import {
  useAppSettings,
  useCategoryCounts,
  useLabels,
  useSavedSearchChange,
  useSavedSearchCounts,
  useSavedSearchs,
  useUnreadCounts,
} from "../../../shared/lib/queries";
import { defaultAccount, savedSelection } from "../../savedSearches/model/savedSearches";
import { SavedSearchDialog } from "../../savedSearches/ui/SavedSearchDialog";
import {
  type SavedSearchMenuTarget,
  SavedSearchMenu,
} from "../../savedSearches/ui/SavedSearchMenu";
import { SavedSearchSection } from "../../savedSearches/ui/SavedSearchSection";
import { anyCategoriesOn } from "../../mailbox/model/categories";
import { AddIcon, ClearIcon, SettingsIcon } from "../../../shared/ui/icons";
import {
  ALL_INBOXES,
  sameSelection,
  type Selection,
  systemSelection,
} from "../../mailbox/model/views";
import { viewUnread } from "../model/sidebar";
import { AccountMenu, type AccountMenuTarget } from "./AccountMenu";
import { LabelMenu, type LabelMenuTarget } from "./LabelMenu";
import { SidebarSections } from "./SidebarSections";
import type { SignIn } from "./useSignIn";
import { accelLabel } from "../../../shared/lib/platform";

type Props = {
  accounts: Account[];
  width: number;
  syncStates: AccountSyncState[];
  selection: Selection;
  onSelect: (s: Selection) => void;
  onAccountRemoved: (id: AccountId) => void;
  onOpenSettings: () => void;
  /** Shared with the signed-out notice, so one wait has one Cancel. */
  signIn: SignIn;
  /** The signed-out notice is up for this sign-in and tells a failure itself. */
  errorInNotice: boolean;
  /** Edit a saved search's search (in the search box, with its results). */
  onEditSavedSearch: (folder: SavedSearch) => void;
};

export function Sidebar({
  accounts,
  width,
  syncStates,
  selection,
  onSelect,
  onAccountRemoved,
  onOpenSettings,
  signIn,
  errorInNotice,
  onEditSavedSearch,
}: Props) {
  const labels = useLabels({ kind: "all" }).data ?? [];
  const counts = useUnreadCounts().data ?? [];
  // With Inbox categories on, the Inbox count is Primary's: until the
  // settings and those counts are in, no Inbox count rather than the whole
  // Inbox's.
  const settings = useAppSettings().data;
  const categoriesOn = anyCategoriesOn(
    settings?.inboxCategories ?? [],
    accounts.map((a) => a.id),
  );
  const categoryCounts = useCategoryCounts(categoriesOn).data;
  const inboxPending = !settings || (categoriesOn && !categoryCounts);
  const countFor = (view: MailView, filter: AccountFilter) =>
    inboxPending && view.kind === "system" && view.label === "inbox"
      ? 0
      : viewUnread(counts, view, filter, categoriesOn ? categoryCounts : undefined);
  // Which folds are open (or, for ones that start open, closed),
  // remembered between launches.
  const open = new Set(panels.use().folds);
  const toggle = toggleFold;

  const folders = useSavedSearchs().data ?? [];
  const folderCounts = useSavedSearchCounts().data ?? [];
  const changeSaved = useSavedSearchChange();
  const [folderMenu, setFolderMenu] = useState<SavedSearchMenuTarget | null>(null);
  // The + of Saved searches: a new one, its search typed in the dialog.
  const [newFolder, setNewFolder] = useState(false);
  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);
  const [menu, setMenu] = useState<AccountMenuTarget | null>(null);
  const [labelMenu, setLabelMenu] = useState<LabelMenuTarget | null>(null);
  // Clicking the avatar of an open menu closes it (the click outside),
  // then would reopen it straight away; remember the close to skip that.
  const lastClose = useRef({ account: -1, at: 0 });
  const openMenu: Parameters<typeof SidebarSections>[0]["onAccountMenu"] = (account, anchor) => {
    const recent = performance.now() - lastClose.current.at < 300;
    if (recent && lastClose.current.account === account.id) return;
    setMenu({ account, anchor });
  };
  const closeMenu = () => {
    if (menu) lastClose.current = { account: menu.account.id, at: performance.now() };
    setMenu(null);
  };

  return (
    <nav className="flex h-full shrink-0 flex-col" style={{ width }}>
      {/* No right padding: the 8px splitter gap is the space before the list,
          the same as between the list and the reader. */}
      <div className="flex-1 overflow-x-hidden overflow-y-auto pb-4 pl-2">
        <SidebarSections
          accounts={accounts}
          labels={labels}
          countFor={countFor}
          syncStates={syncStates}
          selection={selection}
          onSelect={onSelect}
          onAccountMenu={openMenu}
          onLabelMenu={(label, anchor) => setLabelMenu({ label, anchor })}
          isOpen={(key) => open.has(key)}
          toggle={toggle}
          afterUnified={
            <SavedSearchSection
              folders={folders}
              counts={folderCounts}
              accounts={accounts}
              selection={selection}
              onSelect={onSelect}
              onMenu={(folder, anchor) => setFolderMenu({ folder, anchor })}
              onNew={() => {
                setNewError(null);
                setNewFolder(true);
              }}
            />
          }
        />
      </div>
      {/* A small icon bar, as in Arc's sidebar footer: "Add account" on the
          left, Settings on the right. The log console can join later. */}
      <div className="flex h-9 shrink-0 items-center gap-1 pb-1 pl-2">
        {/* While a browser sign-in is waiting, "+" turns into a cancel
            button (closing the browser tab can't be detected). */}
        <button
          type="button"
          title={signIn.pending ? "Cancel sign-in" : "Add account"}
          aria-label={signIn.pending ? "Cancel sign-in" : "Add account"}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-content/60 transition-colors duration-[120ms] hover:bg-selection hover:text-content"
          onClick={() => (signIn.pending ? signIn.cancel() : signIn.start())}
        >
          {signIn.pending ? <ClearIcon size={16} /> : <AddIcon size={16} />}
        </button>
        {signIn.pending && (
          <span className="truncate text-xs text-content/60">Waiting for browser sign-in…</span>
        )}
        <button
          type="button"
          title={`Settings (${accelLabel("Cmd+,")})`}
          aria-label="Settings"
          className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-content/60 transition-colors duration-[120ms] hover:bg-selection hover:text-content"
          onClick={onOpenSettings}
        >
          <SettingsIcon size={16} />
        </button>
      </div>
      {signIn.error && !errorInNotice && (
        <p className="selectable px-4 pb-2 text-xs text-danger">{signIn.error}</p>
      )}
      <LabelMenu
        target={labelMenu}
        onClose={() => setLabelMenu(null)}
        onDeleted={(label) => {
          // Viewing the deleted label: go to its account's Inbox.
          if (selection.view.kind === "userLabel" && selection.view.labelId === label.id)
            onSelect(systemSelection("inbox", label.accountId));
        }}
      />
      <SavedSearchMenu
        target={folderMenu}
        folders={folders}
        accounts={accounts}
        onClose={() => setFolderMenu(null)}
        onEdit={onEditSavedSearch}
        onDeleted={(folder) => {
          // Viewing the deleted folder: go to the Inbox.
          if (sameSelection(selection, savedSelection(folder)))
            onSelect(
              accounts.length === 1 ? systemSelection("inbox", accounts[0]!.id) : ALL_INBOXES,
            );
        }}
      />
      {newFolder && (
        <SavedSearchDialog
          mode={{
            kind: "new",
            input: { name: "", query: "", account: defaultAccount(selection.accounts) },
            queryEditable: true,
          }}
          accounts={accounts}
          busy={newBusy}
          error={newError}
          onCancel={() => setNewFolder(false)}
          onSave={(input) => {
            setNewBusy(true);
            setNewError(null);
            changeSaved(unwrap(commands.savedSearchCreate(input)))
              .then((folder) => {
                setNewFolder(false);
                onSelect(savedSelection(folder));
              })
              .catch((e: unknown) => setNewError(e instanceof Error ? e.message : String(e)))
              .finally(() => setNewBusy(false));
          }}
        />
      )}
      <AccountMenu
        target={menu}
        state={syncStates.find((s) => s.accountId === menu?.account.id)}
        onSignIn={(account) => signIn.start(account.email)}
        onClose={closeMenu}
        onRemoved={onAccountRemoved}
      />
    </nav>
  );
}
