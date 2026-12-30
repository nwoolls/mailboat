/**
 * Sent on the reader (`.reader-scroll`) when a newly opened reply starts
 * being kept in view: the reader stops landing on the email it opened, so
 * the two never pull the reader opposite ways.
 */
export const REPLY_FOLLOW_EVENT = "reply-follow";

/**
 * Sent on the reader when something else is about to scroll it (Find,
 * going to a match): a reply sticking to the end, the landing on an email
 * and an arrow's scroll let go, or they'd pull it back.
 */
export const READER_TAKEN_EVENT = "reader-taken";

/**
 * Set on a reply that has taken over the reader (sticking to its end), for
 * as long as it's open, whether or not it's stuck at the moment. A reader
 * mounting with such a reply already in it (back to a conversation being
 * answered) doesn't land on an email: the reply's effect ran first, so the
 * event above came before the reader listened. A forward that opens in To
 * doesn't take the reader, so it isn't marked, and the reader lands as
 * before.
 */
export const REPLY_HOLDS_ATTR = "data-reply-holds";

/**
 * How far up the reader should move to bring the top of a reply being
 * written (`card`, its whole section) to the top of the reader, in pixels
 * (negative: down). The top is taken under the way back to the list, which
 * a narrow reader pins there. Never so far that the reply's Send bar can't
 * pin to the bottom any more: it stays inside the reply's form, so the
 * form's top has to stay its height above the reader's bottom (a narrow
 * reader with the assistant's chat at full height has less room than the
 * whole panel needs). Where the bar doesn't pin at all (a reader under
 * 24rem, where it scrolls with the reply), the reply's top comes to the
 * reader's top anyway, and Send is a scroll away, as everything is in a
 * reader that short (owner, 2026-12-08). `null` without a Send bar.
 *
 * Used to keep the writing assistant, which opens at the top of the
 * reply, from opening out of sight above the reader (owner, 2026-12-08).
 */
export function replyTopShift(scroller: Element, card: Element): number | null {
  const foot = card.querySelector(".reader-foot");
  // The reply's own form (the assistant above it has one too).
  const form = foot?.closest("form");
  if (!foot || !form) return null;
  const view = scroller.getBoundingClientRect();
  const back = scroller.querySelector(".reader-back");
  const top = view.top + (back?.getBoundingClientRect().height ?? 0);
  const wanted = top - card.getBoundingClientRect().top;
  if (getComputedStyle(foot).position !== "sticky") return wanted;
  const room = view.bottom - foot.getBoundingClientRect().height - form.getBoundingClientRect().top;
  return Math.min(wanted, room);
}
