import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  commands,
  type Account,
  type CountShown,
  type SavedSearch,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import {
  forgetSavedSearchList,
  useSavedSearchChange,
  useUpdateSavedSearch,
} from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import {
  CheckIcon,
  type IconProps,
  LabelIcon,
  SearchIcon,
  TrashIcon,
  UnreadIcon,
} from "../../../shared/ui/icons";
import {
  Menu,
  type MenuAnchor,
  MenuItem,
  MenuSeparator,
  MenuSubmenu,
} from "../../../shared/ui/Menu";
import { SavedSearchDialog } from "./SavedSearchDialog";

export type SavedSearchMenuTarget = { folder: SavedSearch; anchor: MenuAnchor };

const COUNT_CHOICES: [CountShown, string][] = [
  ["unread", "Unread"],
  ["all", "All"],
  ["none", "None"],
];

/**
 * A saved search's menu (right-click, or its ⋮): Edit search (in the
 * search box, with the results as they'll show), Rename…, the number it
 * shows, its place in the sidebar, and Delete, which happens at once with
 * Undo (owner, 2026-11-29: nothing in Gmail changes).
 */
export function SavedSearchMenu({
  target,
  folders,
  accounts,
  onClose,
  onEdit,
}: {
  target: SavedSearchMenuTarget | null;
  folders: SavedSearch[];
  accounts: Account[];
  onClose: () => void;
  onEdit: (folder: SavedSearch) => void;
}) {
  const change = useSavedSearchChange();
  const queryClient = useQueryClient();
  const update = useUpdateSavedSearch();
  const [renaming, setRenaming] = useState<SavedSearch | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const at = target ? folders.findIndex((f) => f.id === target.folder.id) : -1;
  return (
    <>
      {target && (
        <Menu anchor={target.anchor} onClose={onClose} label={`${target.folder.name} menu`}>
          <MenuItem
            icon={SearchIcon}
            onSelect={() => {
              onClose();
              onEdit(target.folder);
            }}
          >
            Edit search
          </MenuItem>
          <MenuItem
            icon={LabelIcon}
            onSelect={() => {
              setError(null);
              setRenaming(target.folder);
              onClose();
            }}
          >
            Rename…
          </MenuItem>
          {target.folder.local && (
            <MenuSubmenu
              icon={UnreadIcon}
              title="Count"
              label={`What ${target.folder.name} counts`}
            >
              {COUNT_CHOICES.map(([value, title]) => (
                <MenuItem
                  key={value}
                  checkable="radio"
                  checked={target.folder.count === value}
                  icon={target.folder.count === value ? CheckIcon : NoIcon}
                  onSelect={() => {
                    const id = target.folder.id;
                    onClose();
                    change(unwrap(commands.savedSearchSetCount(id, value))).catch(failed);
                  }}
                >
                  {title}
                </MenuItem>
              ))}
            </MenuSubmenu>
          )}
          <MenuSeparator />
          <MenuItem
            icon={NoIcon}
            disabled={at <= 0}
            onSelect={() => {
              const id = target.folder.id;
              onClose();
              change(unwrap(commands.savedSearchMove(id, true))).catch(failed);
            }}
          >
            Move up
          </MenuItem>
          <MenuItem
            icon={NoIcon}
            disabled={at < 0 || at >= folders.length - 1}
            onSelect={() => {
              const id = target.folder.id;
              onClose();
              change(unwrap(commands.savedSearchMove(id, false))).catch(failed);
            }}
          >
            Move down
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={TrashIcon}
            danger
            onSelect={() => {
              const id = target.folder.id;
              onClose();
              change(unwrap(commands.savedSearchDelete(id)))
                .then((deleted) => {
                  // Undo brings it back with a list read fresh.
                  forgetSavedSearchList(queryClient, deleted.id);
                  showToast({
                    message: `Deleted “${deleted.name}”`,
                    action: {
                      label: "Undo",
                      undo: true,
                      run: () =>
                        void change(unwrap(commands.savedSearchRestore(deleted))).catch(failed),
                    },
                  });
                })
                .catch(failed);
            }}
          >
            Delete
          </MenuItem>
        </Menu>
      )}
      {renaming && (
        <SavedSearchDialog
          mode={{ kind: "rename", folder: renaming }}
          accounts={accounts}
          busy={busy}
          error={error}
          onCancel={() => setRenaming(null)}
          onSave={(input) => {
            setBusy(true);
            setError(null);
            update(unwrap(commands.savedSearchRename(renaming.id, input.name)))
              .then(() => setRenaming(null))
              .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
              .finally(() => setBusy(false));
          }}
        />
      )}
    </>
  );
}

/** An empty icon, so items without one line up with the rest. */
function NoIcon(props: IconProps) {
  return <span className={props.className} style={{ width: props.size, height: props.size }} />;
}

/** Says a change to a saved search didn't work, and why. */
function failed(e: unknown) {
  showToast({
    tone: "error",
    message: `Couldn’t change the saved search: ${e instanceof Error ? e.message : String(e)}`,
  });
}
