import type { Account, SavedSearch, SavedSearchCount } from "../../../platform/tauri/bindings";
import { AddIcon, CloudIcon, SavedSearchIcon } from "../../../shared/ui/icons";
import { anchorBelow, type MenuAnchor } from "../../../shared/ui/Menu";
import { Chevron, Fold, Row, Section } from "../../accounts/ui/sidebarParts";
import { sameSelection, type Selection } from "../../mailbox/model/views";
import { countOf, SAVED_SEARCHES_FOLD, savedHint, savedSelection } from "../model/savedSearches";

/**
 * The sidebar's Saved searches, between All accounts and the first account
 * (owner, 2026-11-29): a folder can cover every account, so it isn't under
 * one. Shown only once one is saved. One whose search only Gmail can answer
 * never has a count, and shows a cloud in its place. The row's tooltip says
 * so, and names the one account it covers (with more than one account); no
 * ring, which crowded the name (owner, 2026-12-30). Its menu: right-click or ⋮; the +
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
              title={
                <>
                  {folder.name}
                  {account && <span className="sr-only">{`, searches ${account.email} only`}</span>}
                  {!folder.local && <span className="sr-only">, searches Gmail</span>}
                </>
              }
              tooltip={savedHint(folder, account)}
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
              mark={!folder.local && <CloudIcon size={13} />}
            />
          );
        })}
      </Fold>
    </Section>
  );
}
