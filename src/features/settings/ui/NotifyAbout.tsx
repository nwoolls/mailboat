import { useId, useRef, useState } from "react";
import type { Account, Address, NotifyAbout } from "../../../platform/tauri/bindings";
import { imeKey } from "../../../shared/lib/platform";
import {
  type NotifyPeopleChange,
  useChangeNotifyPeople,
  useContacts,
  useNotifyPeople,
  useSetNotifyAbout,
} from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { AccountAvatar } from "../../accounts/ui/AccountAvatar";
import { isValidEmail, parseAddresses, sameEmail } from "../../compose/model/addresses";
import { matchContacts } from "../../compose/model/contacts";
import { SuggestionList, suggestionId, useRemoveSuggestion } from "../../compose/ui/AddressField";
import { plainError } from "../../onboarding/model/onboarding";
import { PersonInitial } from "../../reader/ui/PersonCard";
import { Button, Group, Row, Segmented, Toggle } from "./controls";

const NOTIFY_ABOUT: { value: NotifyAbout; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "allNew", label: "All new mail" },
  { value: "people", label: "People" },
];

const couldntSave = (e: unknown) =>
  showToast({ tone: "error", message: `Couldn’t save: ${plainError(e)}` });

/** One account's choice. Dimmed while its notifications are off. */
function Choice({
  account,
  label,
  on,
}: {
  account: Account | undefined;
  label: string;
  /** Notifications are on for new mail at all. */
  on: boolean;
}) {
  const set = useSetNotifyAbout();
  return (
    <Segmented
      label={label}
      value={account?.notifyAbout ?? "inbox"}
      options={NOTIFY_ABOUT}
      disabled={!on || !account?.notifications}
      onChange={(about) =>
        account && set.mutate({ account: account.id, about }, { onError: couldntSave })
      }
    />
  );
}

/** With one account: a row among the others. */
export function NotifyAboutRow({ account, on }: { account: Account | undefined; on: boolean }) {
  return (
    <Row
      label="Notify about"
      description={
        account?.notifications === false
          ? "Off in Settings → Accounts."
          : "All new mail includes mail that skips the Inbox, but not Spam or Trash."
      }
    >
      <Choice account={account} label="Notify about" on={on} />
    </Row>
  );
}

/** With several: a group of its own, a row for each. */
export function NotifyAboutGroup({ accounts, on }: { accounts: Account[]; on: boolean }) {
  return (
    <Group
      title="Notify about"
      description="All new mail includes mail that skips the Inbox, but not Spam or Trash."
    >
      {accounts.map((a) => (
        <Row
          key={a.id}
          label={
            <span className="flex items-center gap-2">
              <AccountAvatar account={a} state={undefined} />
              <span className="truncate">{a.email}</span>
            </span>
          }
          description={a.notifications ? undefined : "Off in Settings → Accounts."}
        >
          <Choice account={a} label={`Notify about, ${a.email}`} on={on} />
        </Row>
      ))}
    </Group>
  );
}

/** The people who notify, shared by every account set to People. */
export function NotifyPeopleGroup() {
  const saved = useNotifyPeople().data;
  const save = useChangeNotifyPeople();
  const change = (next: NotifyPeopleChange) => save.mutate(next, { onError: couldntSave });
  const people = saved?.people ?? [];
  const noOne = saved && !saved.writtenTo && people.length === 0;
  const hint = useId();
  return (
    <Group
      title="People"
      description="Their mail in the Inbox notifies you. Sign-in codes do too, whoever sends them."
    >
      <Row label="People you’ve written to">
        <Toggle
          label="People you’ve written to"
          on={saved?.writtenTo ?? true}
          disabled={!saved}
          onChange={(writtenTo) => change({ writtenTo })}
        />
      </Row>
      <Row
        label="Add a person"
        descriptionId={hint}
        description={
          noOne && (
            <span className="text-warn-ink">
              Until you add someone, only sign-in codes notify you.
            </span>
          )
        }
      >
        <AddPerson
          people={people}
          describedBy={noOne ? hint : undefined}
          onAdd={(add) => change({ add })}
        />
      </Row>
      {people.map((p) => (
        <div
          key={p.email.toLowerCase()}
          className="flex items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
        >
          <PersonInitial name={p.name ?? p.email} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] text-content">{p.name ?? p.email}</div>
            {p.name && <div className="truncate text-[12px] text-muted">{p.email}</div>}
          </div>
          <Button label={`Remove ${p.email}`} onClick={() => change({ remove: p.email })}>
            Remove
          </Button>
        </div>
      ))}
    </Group>
  );
}

/**
 * A box for one person at a time, with suggestions as on the To line: ↑ / ↓
 * and Return pick one, and Return adds an address typed in full.
 */
function AddPerson({
  people,
  describedBy,
  onAdd,
}: {
  people: Address[];
  describedBy: string | undefined;
  onAdd: (person: Address) => void;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const contacts = useContacts().data ?? [];
  const removeSuggestion = useRemoveSuggestion();
  const suggestions = anchor
    ? matchContacts(
        contacts.filter((c) => !people.some((p) => sameEmail(p.email, c.email))),
        text,
      )
    : [];
  const open = suggestions.length > 0;
  const current = Math.min(active, suggestions.length - 1);
  const add = ({ name, email }: Address) => {
    onAdd({ name, email });
    setText("");
    setActive(0);
    setAnchor(null);
  };
  // Typed or pasted in full, with a name or without.
  const typed = parseAddresses(text);
  const whole = typed.length === 1 && isValidEmail(typed[0]!.email) ? typed[0]! : null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeKey(e)) return;
    if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + suggestions.length) % suggestions.length);
    } else if (open && e.key === "Delete" && e.shiftKey) {
      e.preventDefault();
      removeSuggestion(suggestions[current]!);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open) add(suggestions[current]!);
      else if (whole) add(whole);
      else if (text.trim()) showToast({ tone: "error", message: "Type a full email address" });
    } else if (e.key === "Escape" && (open || text)) {
      // The list first, then what was typed; then Settings closes.
      e.preventDefault();
      e.stopPropagation();
      if (open) setAnchor(null);
      else setText("");
    }
  };

  return (
    <>
      <input
        ref={input}
        aria-label="Add a person"
        aria-describedby={describedBy}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? suggestionId(listId, current) : undefined}
        aria-autocomplete="list"
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        placeholder="Name or email address"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          const r = e.target.getBoundingClientRect();
          setAnchor({ left: r.left, top: r.bottom + 2, width: r.width });
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setAnchor(null)}
        className="h-7 w-60 max-w-full rounded-md border border-content/10 bg-transparent px-2 text-[12px] text-content placeholder:text-content/40"
      />
      {open && anchor && (
        <SuggestionList
          id={listId}
          anchor={anchor}
          suggestions={suggestions}
          current={current}
          onHover={setActive}
          onPick={(p) => {
            add(p);
            input.current?.focus();
          }}
          onRemove={removeSuggestion}
        />
      )}
    </>
  );
}
