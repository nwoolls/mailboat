import { hasAccountTerm } from "../../search/model/builder";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  commands,
  type Account,
  type AccountId,
  type SavedSearch,
  type SavedSearchInput,
} from "../../../platform/tauri/bindings";
import { IS_TAURI } from "../../../platform/tauri/ipc";
import { CloudIcon } from "../../../shared/ui/icons";

/** What the dialog is for. */
export type SavedSearchDialogMode =
  /** Saving a search as a new folder (from results, ⌘K, the + or Save as new). */
  | { kind: "new"; input: SavedSearchInput; queryEditable: boolean }
  /** Renaming a folder. */
  | { kind: "rename"; folder: SavedSearch };

/**
 * A small dialog to name a saved search: for a new one, also its search
 * (shown, or typed for one started from the sidebar's +), its accounts
 * (with more than one), and whether it will open at once or ask Gmail.
 * Return saves.
 */
export function SavedSearchDialog({
  mode,
  accounts,
  busy,
  error,
  onSave,
  onCancel,
}: {
  mode: SavedSearchDialogMode;
  accounts: Account[];
  busy: boolean;
  error: string | null;
  onSave: (input: SavedSearchInput) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const start: SavedSearchInput =
    mode.kind === "new"
      ? mode.input
      : { name: mode.folder.name, query: mode.folder.query, account: mode.folder.account };
  const [name, setName] = useState(start.name);
  const [query, setQuery] = useState(start.query);
  const [account, setAccount] = useState<AccountId | null>(start.account);
  const isNew = mode.kind === "new";
  const queryEditable = mode.kind === "new" && mode.queryEditable;
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    // Opening focuses the dialog itself; put focus in the first field.
    field.current?.select();
    return () => el?.close();
  }, []);
  const trimmed = query.trim();
  // A search that names its own accounts (`account:`) covers those, and is
  // kept for every account (as Rust stores it).
  const namesAccounts = hasAccountTerm(trimmed);
  const local = useQuery({
    queryKey: ["searchIsLocal", trimmed],
    queryFn: () => commands.searchIsLocal(trimmed),
    enabled: IS_TAURI && isNew && trimmed !== "",
  }).data;
  const title = isNew ? "New saved search" : "Rename saved search";
  return (
    <dialog
      ref={ref}
      aria-labelledby="saved-search-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      className="dialog m-auto w-[24rem] rounded-xl p-5 text-[13px] text-content"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && trimmed)
            onSave({ name, query: trimmed, account: namesAccounts ? null : account });
        }}
      >
        <h2 id="saved-search-title" className="mb-3 text-sm font-semibold">
          {title}
        </h2>
        {queryEditable && (
          <label className="mb-3 flex flex-col gap-1">
            <span className="text-xs text-content/55">Search</span>
            <input
              ref={field}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="in:inbox label:Waiting"
              spellCheck={false}
              className="h-8 w-full rounded-md bg-selection px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            />
          </label>
        )}
        <label className="flex flex-col gap-1">
          <span className="text-xs text-content/55">Name</span>
          <input
            ref={queryEditable ? undefined : field}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-8 w-full rounded-md bg-selection px-2 outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          />
        </label>
        {isNew && !queryEditable && (
          <div className="mt-3 flex flex-col gap-1">
            <span className="text-xs text-content/55">Search</span>
            <p className="selectable truncate rounded-md bg-selection-subtle px-2 py-1.5 font-mono text-xs text-content/70">
              {trimmed}
            </p>
          </div>
        )}
        {isNew && accounts.length > 1 && !namesAccounts && (
          <label className="mt-3 flex flex-col gap-1">
            <span className="text-xs text-content/55">Accounts</span>
            <select
              value={account ?? ""}
              onChange={(e) => setAccount(e.target.value ? Number(e.target.value) : null)}
              className="h-8 w-full rounded-md bg-selection px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.email}
                </option>
              ))}
            </select>
          </label>
        )}
        {isNew && trimmed && local !== undefined && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-content/55">
            {!local && <CloudIcon size={13} className="mt-px shrink-0" />}
            {local
              ? "Opens at once, works offline and shows an unread count."
              : "Searches Gmail for mail not on this computer yet, and shows no count."}
          </p>
        )}
        {error && <p className="selectable mt-2 text-xs text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-7 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim() || !trimmed}
            className="h-7 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-60"
          >
            {busy ? "Saving…" : isNew ? "Save" : "Rename"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
