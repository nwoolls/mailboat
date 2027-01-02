import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountId, Address } from "../../../platform/tauri/bindings";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { showToast } from "../../../shared/lib/toast";
import { ComposeIcon, CopyIcon, NotificationIcon, SearchIcon } from "../../../shared/ui/icons";
import { Menu, type MenuAnchor } from "../../../shared/ui/Menu";
import { notifyBell, personName, personSearch } from "../model/personCard";
import { sameEmail } from "../../compose/model/addresses";
import { imeKey } from "../../../shared/lib/platform";
import { ownPicture, photoFor } from "../../../shared/lib/contactPhotos";
import {
  useAccounts,
  useChangeNotifyPeople,
  useContactPhotos,
  useIdentities,
  useNotifyPeople,
  useWroteTo,
} from "../../../shared/lib/queries";
import { ContactPhoto, RoundPicture } from "../../../shared/ui/ContactPhoto";

/** What a person's card can do outside the reader. */
export type PersonActions = {
  /** A new message to them, from the conversation's account. */
  write: (accountId: AccountId, to: Address) => void;
  /** Their emails, in the search box. */
  search: (text: string) => void;
};

/** Marks a person's name in Details, a button that opens their card. */
export const PERSON_NAME_ATTR = "data-person-name";

/** The open card in the page. */
const CARD = '[data-menu="person"]';

/** How long the pointer rests on a name before its card opens. */
export const CARD_OPEN_MS = 500;
/** How long a card opened by hovering stays after the pointer leaves. */
export const CARD_CLOSE_MS = 250;

type OpenCard = {
  person: Address;
  /** The name it opened from (`trigger`'s key), so resting there again keeps it. */
  from: string;
  /** The name's element, and the point below it the card was placed at. */
  at: Element;
  anchor: MenuAnchor;
  /**
   * Opened by hovering: it goes when the pointer leaves, and leaves focus
   * where it was. A click or Enter opens it to stay, with focus in it.
   */
  hovered: boolean;
};

/** Somewhere focus can go back to: still on the page, and not folded away. */
function usable(el: Element | null): el is HTMLElement {
  return el instanceof HTMLElement && el.isConnected && !el.closest("[inert]");
}

/** Just below a name, lined up with its left edge. */
function anchorBy(el: Element): MenuAnchor {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom + 4 };
}

/**
 * A person's photo, or their initial in a circle, as on an email's header.
 * For one of your addresses, the account's Google profile picture, as in the
 * sidebar; for anyone else, the photo they have in the conversation's
 * account (`contact_photos`).
 */
export function PersonInitial({
  name,
  large,
  accountId,
  email,
}: {
  name: string;
  large?: boolean;
  accountId?: AccountId;
  email?: string;
}) {
  const { data: photos } = useContactPhotos();
  const { data: accounts } = useAccounts();
  const { data: identities } = useIdentities();
  const size = large ? "h-11 w-11" : "h-7 w-7";
  const initial = (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-selection-strong font-semibold text-content/80 ${
        large ? `${size} text-lg` : `${size} text-xs`
      }`}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
  const own = ownPicture(accounts, identities, accountId, email);
  if (own) return <RoundPicture key={own} src={own} className={size} fallback={initial} />;
  const photo = photoFor(photos, accountId, email);
  if (photo === undefined) return initial;
  return <ContactPhoto id={photo} className={size} fallback={initial} />;
}

/**
 * The card for one person on an email (owner, 2026-12-03): opened by
 * resting the pointer on their name, or by clicking it or pressing Enter
 * on it, since a touchpad's tap and the keyboard have no hover. One card
 * at a time, in the reader.
 */
export function usePersonCard() {
  const [open, setOpen] = useState<OpenCard | null>(null);
  // Two clocks: one for the name the pointer rests on (its card opening),
  // one for the open card going. Moving from one name to the next lets the
  // first card go on time while the next one waits to open.
  const opening = useRef(0);
  const closing = useRef(0);
  // Where focus was when the card opened, to go back to as it closes; and
  // the reader, for when that place is gone (its email removed).
  const returnTo = useRef<Element | null>(null);
  const reader = useRef<HTMLElement | null>(null);
  useEffect(
    () => () => {
      window.clearTimeout(opening.current);
      window.clearTimeout(closing.current);
    },
    [],
  );

  /**
   * Closes the card. Focus the card took (by the keyboard or the pointer
   * over its buttons) goes back where it was, or to the reader if that's
   * gone; focus that moved on elsewhere stays there. A card going because
   * the pointer left keeps a pending open of another name.
   */
  const close = useCallback((keepPending = false) => {
    window.clearTimeout(closing.current);
    if (!keepPending) window.clearTimeout(opening.current);
    const at = document.activeElement;
    if (!at || at === document.body || at.closest(CARD)) {
      const back = usable(returnTo.current) ? returnTo.current : reader.current;
      if (usable(back)) back.focus({ preventScroll: true });
    }
    returnTo.current = null;
    setOpen(null);
  }, []);

  const place = (person: Address, el: Element, from: string, hovered: boolean) => {
    window.clearTimeout(closing.current);
    reader.current = el.closest<HTMLElement>("article");
    setOpen({ person, from, at: el, anchor: anchorBy(el), hovered });
  };

  /** The pointer came to rest on a name. */
  const hoverStart = (person: Address, el: Element, from: string) => {
    window.clearTimeout(opening.current);
    // Back on the name whose card is open: it stays.
    if (open?.from === from) return window.clearTimeout(closing.current);
    // A card opened to stay isn't replaced by passing over another name.
    if (open && !open.hovered) return;
    opening.current = window.setTimeout(() => {
      // The name may have gone meanwhile (Details folded, a sync).
      if (!el.isConnected || el.closest("[inert]")) return;
      returnTo.current = document.activeElement;
      place(person, el, from, true);
    }, CARD_OPEN_MS);
  };
  /** The pointer left a name, or the card: a hovered card goes soon. */
  const hoverEnd = () => {
    window.clearTimeout(opening.current);
    if (!open?.hovered) return;
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => close(true), CARD_CLOSE_MS);
  };
  /** The pointer came into the card. */
  const cardEnter = () => window.clearTimeout(closing.current);
  /** A click on a name, or Enter or Space on it: focus comes back to it. */
  const openNow = (person: Address, el: Element, from: string) => {
    window.clearTimeout(opening.current);
    returnTo.current = el;
    place(person, el, from, false);
  };

  // The name gone, or folded away (Details closed, the email collapsed, a
  // sync removing the email, the reader itself hidden): its card goes with
  // it. The page is watched for those changes while a card is open
  // (`inert` set on a fold or a panel, elements removed).
  useEffect(() => {
    const at = open?.at;
    if (!at) return;
    const observer = new MutationObserver(() => {
      if (!at.isConnected || at.closest("[inert]")) close();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["inert"],
    });
    return () => observer.disconnect();
  }, [open, close]);

  // While open: the reader scrolling leaves the card behind, so it goes.
  // Only once the name has moved: a scroll that ends where it was (focus
  // on the name scrolling it into view, reported a frame after Enter
  // opened the card) leaves it.
  // A hovered card has no focus to take Escape, so Escape closes it here,
  // before the reader takes the key back to the list.
  // Focus leaving the card for somewhere else on the page (Tab past its
  // last button) closes it, and focus stays where it went.
  useEffect(() => {
    if (!open) return;
    // Only the reader's own scrolling counts. A box inside it that clips
    // (a fold opening) scrolls itself to show a focused name and back as it
    // grows, which moves the name a little; that left the card behind and
    // closed it when Enter came during Details' opening (found in CI).
    const scroller = reader.current;
    const onScroll = (e: Event) => {
      if (e.target !== scroller) return;
      const now = anchorBy(open.at);
      if (Math.abs(now.x - open.anchor.x) > 1 || Math.abs(now.y - open.anchor.y) > 1) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !open.hovered || imeKey(e)) return;
      const inCard = e.target instanceof Element && e.target.closest(CARD);
      if (inCard) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onFocusOut = (e: FocusEvent) => {
      const from = e.target instanceof Element && e.target.closest(CARD);
      const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (!from || !to || to.closest(CARD)) return;
      // Focus is on its way to `to` (the page reports the body until it
      // lands), so nothing is given focus back. A name the pointer rests on
      // still opens: this is also how the card's own closing, giving focus
      // back, ends.
      returnTo.current = null;
      reader.current = null;
      close(true);
    };
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusout", onFocusOut, true);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [open, close]);

  /**
   * What a name needs to open the card on hover; `from` tells this name
   * from any other place the same person is shown.
   */
  const trigger = (person: Address, from: string) => ({
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") hoverStart(person, e.currentTarget, from);
    },
    onPointerLeave: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse") hoverEnd();
    },
  });

  /** Whether the card is open from this name. */
  const isOpen = (from: string) => open?.from === from;

  return { open, close, openNow, hoverEnd, cardEnter, trigger, isOpen };
}

/** A round, icon-only button on the card; its name shows as a tooltip. */
const ICON_BUTTON =
  "flex shrink-0 items-center justify-center rounded-full text-content/60 outline-none hover:bg-selection hover:text-content focus:bg-selection-strong focus:text-content";

/**
 * Whether this person's mail notifies, and the way to add or remove them
 * (owner, 2027-01-01): a bell, only on an email in an account that notifies
 * about people (Settings → Notifications), and never for yourself.
 */
function NotifyBell({ accountId, person }: { accountId: AccountId; person: Address }) {
  const accounts = useAccounts().data;
  const identities = useIdentities().data;
  const own = [...(accounts ?? []), ...(identities ?? [])].some((a) =>
    sameEmail(a.email, person.email),
  );
  const shown = !own && accounts?.find((a) => a.id === accountId)?.notifyAbout === "people";
  const people = useNotifyPeople(shown).data;
  const wrote = useWroteTo(person.email, shown && people?.writtenTo === true).data;
  const save = useChangeNotifyPeople();
  if (!shown) return null;
  // Its place only until it's known, or it would show as off for a moment.
  if (!people || (people.writtenTo && wrote === undefined))
    return <span className="h-8 w-8 shrink-0" />;
  const listed = people.people.some((p) => sameEmail(p.email, person.email));
  const { fixed, ...bell } = notifyBell(listed, people.writtenTo && wrote === true);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={bell.on}
      // Not `disabled`: the keys still reach it, so its reason is read out.
      aria-disabled={fixed}
      aria-label={bell.label}
      title={bell.label}
      onClick={() => {
        if (fixed || save.isPending) return;
        save.mutate(listed ? { remove: person.email } : { add: person }, {
          onError: (e) => showToast({ tone: "error", message: `Couldn’t save: ${e.message}` }),
        });
      }}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border outline-none ${
        bell.on
          ? "border-transparent bg-accent/18 text-accent"
          : "border-stroke text-content/60 hover:text-content"
      } ${fixed ? "opacity-60" : bell.on ? "hover:bg-accent/28 focus:bg-accent/28" : "hover:bg-selection focus:bg-selection-strong"}`}
    >
      <NotificationIcon size={15} />
    </button>
  );
}

/**
 * The open card, if any, laid out as Gmail's (owner, 2026-12-03): who, with
 * the address's copy button showing on hover, then a wide New message
 * button and a small search button beside it. Its buttons are the menu's
 * items, so ↑ / ↓ and the pointer move between them as in any menu.
 */
export function PersonCard({
  card,
  accountId,
  actions,
}: {
  card: ReturnType<typeof usePersonCard>;
  accountId: AccountId;
  actions: PersonActions | undefined;
}) {
  const open = card.open;
  if (!open) return null;
  const { person } = open;
  const name = personName(person);
  const named = person.name?.trim();
  const run = (then: () => void) => {
    card.close();
    then();
  };
  // Copying leaves the card open, as in Gmail; the toast says it worked.
  const copy = () =>
    void unwrap(commands.textCopy(person.email)).then(
      () => showToast({ message: "Address copied" }),
      (e: Error) => showToast({ tone: "error", message: `Couldn’t copy: ${e.message}` }),
    );

  return (
    <Menu
      // A new name, or the same one clicked after hovering, places it again.
      key={`${open.from}-${open.hovered}`}
      anchor={open.anchor}
      onClose={() => card.close()}
      label={name}
      kind="person"
      takeFocus={!open.hovered}
      onPointerEnter={card.cardEnter}
      onPointerLeave={card.hoverEnd}
    >
      <div className="flex items-center gap-3 px-2 pt-2 pb-3">
        <PersonInitial name={name} large accountId={accountId} email={person.email} />
        <div className="min-w-0 flex-1">
          {named && (
            <div className="truncate font-medium" title={named}>
              {named}
            </div>
          )}
          <div className="group flex min-w-0 items-center gap-1">
            <span
              className={`selectable truncate ${named ? "text-xs text-content/55" : "font-medium"}`}
              title={person.email}
            >
              {person.email}
            </span>
            <button
              type="button"
              role="menuitem"
              aria-label="Copy address"
              title="Copy address"
              onClick={copy}
              // Shows while the pointer is on the address, or the keyboard
              // is on the button.
              className={`${ICON_BUTTON} h-6 w-6 opacity-0 group-hover:opacity-100 focus:opacity-100`}
            >
              <CopyIcon size={14} />
            </button>
          </div>
        </div>
        {/* A conversation's own window: no row of buttons below to be in. */}
        {!actions && <NotifyBell accountId={accountId} person={person} />}
      </div>
      {actions && (
        <div className="flex items-center gap-2 px-2 pb-2">
          <button
            type="button"
            role="menuitem"
            onClick={() => run(() => actions.write(accountId, person))}
            className="flex h-8 flex-1 items-center justify-center gap-2 rounded-full bg-selection px-4 outline-none hover:bg-selection-strong focus:bg-selection-strong"
          >
            <ComposeIcon size={15} className="text-content/70" />
            New message
          </button>
          <NotifyBell accountId={accountId} person={person} />
          <button
            type="button"
            role="menuitem"
            aria-label="Search their emails"
            title="Search their emails"
            onClick={() => run(() => actions.search(personSearch(person)))}
            className={`${ICON_BUTTON} h-8 w-8 border border-stroke`}
          >
            <SearchIcon size={15} />
          </button>
        </div>
      )}
    </Menu>
  );
}
