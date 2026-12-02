import type { Account, SavedSearch, SavedSearchCount } from "../../../platform/tauri/bindings";
import { AddIcon, CloudIcon, SavedSearchIcon } from "../../../shared/ui/icons";
import { anchorBelow, type MenuAnchor } from "../../../shared/ui/Menu";
import { AccountRing, Row, Section } from "../../accounts/ui/sidebarParts";
import { sameSelection, type Selection } from "../../mailbox/model/views";
import { countOf, savedSelection } from "../model/savedSearches";

/**
 * The sidebar's Saved searches, between All accounts and the first account
 * (owner, 2026-11-29): a folder can cover every account, so it isn't under
 * one. Shown only once one is saved. A folder for one account shows its
 * ring (with more than one account); one whose search only Gmail can
 * answer shows a cloud, and no count. Its menu: right-click or ⋮; the +
 * starts a new one.
 */
export function SavedSearchSection({
  folders,
  counts,
  accounts,
  selection,
  onSelect,
  onMenu,
  onNew,
}: {
  folders: SavedSearch[];
  counts: SavedSearchCount[];
  accounts: Account[];
  selection: Selection;
  onSelect: (s: Selection) => void;
  onMenu: (folder: SavedSearch, at: MenuAnchor) => void;
  onNew: () => void;
}) {
  if (folders.length === 0) return null;
  // The marks keep a column each across the section, so a ring or a cloud
  // sits at the same place on every row that has one.
  const rings =
    accounts.length > 1 &&
    folders.some((f) => f.account !== null && accounts.some((a) => a.id === f.account));
  const clouds = folders.some((f) => !f.local);
  return (
    <Section
      title="Saved searches"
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
              (rings || clouds) && (
                <FolderMarks
                  account={account}
                  gmail={!folder.local}
                  rings={rings}
                  clouds={clouds}
                />
              )
            }
          />
        );
      })}
    </Section>
  );
}

/**
 * A saved search's marks: its one account's ring, then a cloud when only
 * Gmail can answer it. Every row of the section keeps the ring's slot when
 * any row has a ring, and the cloud's when any has a cloud (an empty slot
 * holds the place), so the marks line up.
 */
function FolderMarks({
  account,
  gmail,
  rings,
  clouds,
}: {
  account: Account | undefined;
  /** Only Gmail can answer it: the cloud. */
  gmail: boolean;
  /** Whether the section keeps a slot for a ring, and one for a cloud. */
  rings: boolean;
  clouds: boolean;
}) {
  return (
    <>
      {account ? (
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
      ) : (
        rings && <span aria-hidden className="w-[13px]" />
      )}
      {gmail ? (
        <span title="Searches Gmail">
          <CloudIcon size={13} />
          <span className="sr-only">, searches Gmail</span>
        </span>
      ) : (
        clouds && <span aria-hidden className="w-[13px]" />
      )}
    </>
  );
}
