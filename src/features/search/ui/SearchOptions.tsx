import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Address } from "../../../platform/tauri/bindings";
import { useAccounts, useContacts, useLabels } from "../../../shared/lib/queries";
import { imeKey } from "../../../shared/lib/platform";
import { matchContacts } from "../../compose/model/contacts";
import { SuggestionList, suggestionId, useRemoveSuggestion } from "../../compose/ui/AddressField";
import {
  formToText,
  labelTerm,
  pickedAccounts,
  SEARCH_IN,
  type SearchForm,
  type SizeUnit,
  textToForm,
  WITHIN,
} from "../model/builder";

const field =
  "h-7 min-w-0 rounded-md bg-selection-subtle px-2 outline-none placeholder:text-content/35 focus:bg-selection";

/**
 * Marks the search box and its buttons: a click there keeps the form open
 * (the box is the form's other half, and the options button opens and
 * closes it itself).
 */
export const SEARCH_FIELD = "data-search-field";

/**
 * Gmail's search options, under the search box: a field for each part of a
 * search, for people who don't know the search words. It writes the search
 * into the box as it's filled in (`formToText`), and reads the box's text
 * into its fields when it opens or the text is typed meanwhile
 * (`textToForm`). Search goes to the results, as Return in the box does.
 */
export function SearchOptions({
  text,
  onChange,
  onSearch,
  onSave,
  onClose,
  scope,
}: {
  text: string;
  onChange: (text: string) => void;
  onSearch: () => void;
  onSave: () => void;
  onClose: () => void;
  /** The accounts the sidebar picks: the search covers them unless it names its own. */
  scope: number[];
}) {
  const accounts = useAccounts().data ?? [];
  const allLabels = useLabels({ kind: "all" }).data ?? [];
  const labelNames = [
    ...new Map(allLabels.filter((l) => l.kind === "user").map((l) => [labelTerm(l.name), l.name])),
  ].toSorted((a, b) => a[1].localeCompare(b[1]));

  // The fields as filled in, and the text they wrote: text typed in the
  // box meanwhile fills them again, and so do the labels coming in, as
  // "Search in" may have one (adjusted during render).
  const names = labelNames.map(([, name]) => name);
  const labelsKey = names.join("\n");
  const read = (t: string) => textToForm(t, names);
  const [state, setState] = useState(() => ({ text, labelsKey, form: read(text) }));
  let form = state.form;
  if (state.text !== text || state.labelsKey !== labelsKey) {
    form = read(text);
    setState({ text, labelsKey, form });
  }
  const set = <K extends keyof SearchForm>(key: K, value: SearchForm[K]) => {
    const next = { ...form, [key]: value };
    const written = formToText(next, accounts, scope);
    setState({ text: written, labelsKey, form: next });
    onChange(written);
  };
  // Read during render, so chips for typed `account:` terms light up once
  // the accounts are in.
  const picked = pickedAccounts(form, accounts, scope);
  const toggleAccount = (id: number) => {
    const next = picked.includes(id) ? picked.filter((a) => a !== id) : [...picked, id];
    // At least one: a search of no account finds nothing.
    if (next.length > 0) set("accounts", next);
  };

  const trimmed = text.trim();

  // Closes on a click outside it (the options button toggles it itself).
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target || ref.current?.contains(target) || target.closest(`[${SEARCH_FIELD}]`)) return;
      onClose();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [onClose]);
  // Kept inside the window: it's wider than the box, which may sit near
  // an edge. Moved directly, as it depends on its own measured width; again
  // on each render (the box moves as the toolbar is measured) and resize.
  const place = () => {
    const panel = ref.current;
    if (!panel) return;
    panel.style.marginLeft = "";
    const r = panel.getBoundingClientRect();
    const margin = 8;
    const shift =
      r.right > window.innerWidth - margin
        ? window.innerWidth - margin - r.right
        : r.left < margin
          ? margin - r.left
          : 0;
    panel.style.marginLeft = shift ? `${shift}px` : "";
  };
  useLayoutEffect(place);
  useEffect(() => {
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  });

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Search options"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      className="menu absolute top-full left-1/2 z-50 mt-1.5 w-[34rem] max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-xl p-4 text-[13px]"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearch();
        }}
      >
        <div className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5">
          {accounts.length > 1 && (
            <>
              <span className="text-content/60">Accounts</span>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {accounts.map((a) => {
                  const on = picked.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleAccount(a.id)}
                      className={`flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs ${
                        on
                          ? "bg-selection-strong text-content"
                          : "text-content/50 ring-1 ring-stroke ring-inset hover:bg-selection-subtle"
                      }`}
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ background: a.color, opacity: on ? 1 : 0.5 }}
                      />
                      <span className="truncate">{a.email}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
          <PersonRow label="From" autoFocus value={form.from} onChange={(v) => set("from", v)} />
          <PersonRow label="To" value={form.to} onChange={(v) => set("to", v)} />
          <TextRow label="Subject" value={form.subject} onChange={(v) => set("subject", v)} />
          <TextRow label="Has the words" value={form.words} onChange={(v) => set("words", v)} />
          <TextRow label="Doesn’t have" value={form.without} onChange={(v) => set("without", v)} />
          <label htmlFor="search-size" className="text-content/60">
            Size
          </label>
          <div className="flex min-w-0 gap-1.5">
            <select
              aria-label="Size comparison"
              value={form.sizeComparison}
              onChange={(e) => set("sizeComparison", e.target.value as "larger" | "smaller")}
              className={field}
            >
              <option value="larger">greater than</option>
              <option value="smaller">less than</option>
            </select>
            <input
              id="search-size"
              inputMode="decimal"
              value={form.size}
              onChange={(e) => set("size", e.target.value.replace(/[^\d.]/g, ""))}
              autoComplete="off"
              className={`${field} flex-1`}
            />
            <select
              aria-label="Size unit"
              value={form.sizeUnit}
              onChange={(e) => set("sizeUnit", e.target.value as SizeUnit)}
              className={field}
            >
              <option value="M">MB</option>
              <option value="K">KB</option>
              <option value="">bytes</option>
            </select>
          </div>
          <label htmlFor="search-within" className="text-content/60">
            Date within
          </label>
          <div className="flex min-w-0 items-center gap-1.5">
            <select
              id="search-within"
              value={form.within}
              onChange={(e) => set("within", e.target.value)}
              className={field}
            >
              <option value="">any time</option>
              {WITHIN.map((w) => (
                <option key={w.days} value={String(w.days)}>
                  {w.name}
                </option>
              ))}
            </select>
            <span className="text-content/60">of</span>
            <input
              type="date"
              aria-label="Date"
              value={form.date}
              onChange={(e) => {
                if (e.target.value) set("date", e.target.value);
              }}
              className={`${field} flex-1`}
            />
          </div>
          <label htmlFor="search-in" className="text-content/60">
            Search in
          </label>
          <select
            id="search-in"
            value={form.searchIn}
            onChange={(e) => set("searchIn", e.target.value)}
            className={field}
          >
            <option value="">All Mail</option>
            {SEARCH_IN.map((v) => (
              <option key={v.term} value={v.term}>
                {v.name}
              </option>
            ))}
            {labelNames.length > 0 && (
              <optgroup label="Labels">
                {labelNames.map(([term, name]) => (
                  <option key={term} value={term}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <span />
          <label className="flex h-7 min-w-0 cursor-default items-center gap-2">
            <input
              type="checkbox"
              checked={form.attachment}
              onChange={(e) => set("attachment", e.target.checked)}
              className="size-3.5 shrink-0 accent-accent"
            />
            <span className="truncate">Has an attachment</span>
          </label>
        </div>
        <div className="mt-4 flex items-center gap-2 border-t border-stroke pt-3">
          <span className="flex-1" />
          <button
            type="button"
            disabled={!trimmed}
            onClick={onSave}
            className="h-7 shrink-0 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            Save search…
          </button>
          <button
            type="submit"
            disabled={!trimmed}
            className="h-7 shrink-0 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-60"
          >
            Search
          </button>
        </div>
      </form>
    </div>
  );
}

function TextRow({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  const id = `search-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <>
      <label htmlFor={id} className="text-content/60">
        {label}
      </label>
      <input
        id={id}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        autoComplete="off"
        className={field}
      />
    </>
  );
}

/**
 * From or To: a text box (a name, an address or part of one, as Gmail
 * takes), offering people from cached mail as it's typed, as the compose
 * window's address lines do. Picking one puts in their address.
 */
function PersonRow({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  const id = `search-${label.toLowerCase()}`;
  const listId = `${id}-people`;
  const contacts = useContacts().data ?? [];
  const remove = useRemoveSuggestion();
  const [focused, setFocused] = useState(false);
  // Put away by Esc or a pick, until the text changes.
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const suggestions = focused && !dismissed && value.trim() ? matchContacts(contacts, value) : [];
  const open = anchor !== null && suggestions.length > 0;
  const current = Math.min(active, suggestions.length - 1);
  // Measured in handlers: the list sits in the top layer, fixed.
  const measure = () => {
    const r = input.current?.getBoundingClientRect();
    if (r) setAnchor({ left: r.left, top: r.bottom + 2, width: r.width });
  };
  const pick = (a: Address) => {
    onChange(a.email);
    setDismissed(true);
  };
  return (
    <>
      <label htmlFor={id} className="text-content/60">
        {label}
      </label>
      <input
        id={id}
        ref={input}
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? suggestionId(listId, current) : undefined}
        aria-autocomplete="list"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setDismissed(false);
          setActive(0);
          measure();
        }}
        onFocus={() => {
          setFocused(true);
          measure();
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (imeKey(e) || !open) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((current + step + suggestions.length) % suggestions.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            pick(suggestions[current]!);
          } else if (e.key === "Delete" && e.shiftKey) {
            e.preventDefault();
            remove(suggestions[current]!);
          } else if (e.key === "Escape") {
            // The list only; the next Esc closes the form.
            e.preventDefault();
            e.stopPropagation();
            setDismissed(true);
          }
        }}
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        autoComplete="off"
        className={field}
      />
      {open && (
        <SuggestionList
          id={listId}
          anchor={anchor}
          suggestions={suggestions}
          current={current}
          onHover={setActive}
          onPick={pick}
          onRemove={remove}
        />
      )}
    </>
  );
}
