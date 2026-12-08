import type { Account, SavedSearch, SavedSearchCount } from "../../../platform/tauri/bindings";
import { AddIcon, CloudIcon, SavedSearchIcon } from "../../../shared/ui/icons";
import { anchorBelow, type MenuAnchor } from "../../../shared/ui/Menu";
import { AccountRing, Chevron, Fold, Row, Section } from "../../accounts/ui/sidebarParts";
import { sameSelection, type Selection } from "../../mailbox/model/views";
import { countOf, SAVED_SEARCHES_FOLD, savedSelection } from "../model/savedSearches";

/**
 * The sidebar's Saved searches, between All accounts and the first account
 * (owner, 2026-11-29): a folder can cover every account, so it isn't under
 * one. Shown only once one is saved. A folder for one account shows its
 * ring (with more than one account); one whose search only Gmail can
 * answer shows a cloud, and no count. Its menu: right-click or ⋮; the +
 * starts a new one. Its header folds it away, as an account's does
 * (open by default, remembered between launches).
 */
export function SavedSearchSection({
  folders,
  counts,
  accounts,
  selection,
  onSelect,
  onMenu,
  onNew,
  isOpen,
  toggle,
}: {
  folders: SavedSearch[];
  counts: SavedSearchCount[];
  accounts: Account[];
  selection: Selection;
  onSelect: (s: Selection) => void;
  onMenu: (folder: SavedSearch, at: MenuAnchor) => void;
  onNew: () => void;
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
}) {
  if (folders.length === 0) return null;
  const open = !isOpen(SAVED_SEARCHES_FOLD);
  // When any row has a cloud, a ring without one keeps the cloud's place,
  // so every ring sits in the same column.
  const clouds = folders.some((f) => !f.local);
  return (
    <Section
      title={
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 hover:text-content"
          aria-expanded={open}
          onClick={() => toggle(SAVED_SEARCHES_FOLD)}
        >
          <span className="truncate">Saved searches</span>
          <Chevron open={open} />
        </button>
      }
      aside={
        <button
          type="button"
          aria-label="New saved search"
          title="New saved search"
          onClick={onNew}
          className="flex h-5 w-5 items-center justify-center rounded text-content/50 hover:bg-selection hover:text-content"
        >
          <AddIcon size={13} />
        </button>
      }
    >
      <Fold open={open}>
        {folders.map((folder) => {
          const s = savedSelection(folder);
          const account =
            accounts.length > 1 && folder.account !== null
              ? accounts.find((a) => a.id === folder.account)
              : undefined;
          return (
            <Row
              key={folder.id}
              title={folder.name}
              icon={<SavedSearchIcon size={15} />}
              count={countOf(counts, folder)}
              selected={sameSelection(selection, s)}
              onClick={() => onSelect(s)}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenu(folder, { x: e.clientX, y: e.clientY });
              }}
              menu={{
                label: `${folder.name}: saved search options`,
                onOpen: (button) => onMenu(folder, anchorBelow(button)),
              }}
              badge={
                (account || !folder.local) && (
                  <FolderMarks account={account} gmail={!folder.local} clouds={clouds} />
                )
              }
            />
          );
        })}
      </Fold>
    </Section>
  );
}

/**
 * A saved search's marks: its one account's ring, then a cloud when only
 * Gmail can answer it. They sit against the count's slot, which has a
 * fixed width, so a cloud always lines up; a ring does too, as long as
 * the cloud's place is kept on a row without one (an empty slot).
 */
function FolderMarks({
  account,
  gmail,
  clouds,
}: {
  account: Account | undefined;
  /** Only Gmail can answer it: the cloud. */
  gmail: boolean;
  /** Whether any row of the section shows a cloud. */
  clouds: boolean;
}) {
  return (
    <>
      {account && (
        // A wrapper the size of the cloud, so the tooltip has more than the
        // ring's 8px to land on.
        <span
          data-account-mark
          title={`Searches ${account.email} only`}
          className="flex h-[13px] w-[13px] items-center justify-center"
        >
          <AccountRing account={account} title={`Searches ${account.email} only`} />
          <span className="sr-only">{`, searches ${account.email} only`}</span>
        </span>
      )}
      {gmail ? (
        <span title="Searches Gmail">
          <CloudIcon size={13} />
          <span className="sr-only">, searches Gmail</span>
        </span>
      ) : (
        account && clouds && <span aria-hidden className="w-[13px]" />
      )}
    </>
  );
}
