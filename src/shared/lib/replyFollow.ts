/**
 * Sent on the reader (`.reader-scroll`) when a newly opened reply starts
 * being kept in view: the reader stops landing on the email it opened, so
 * the two never pull the reader opposite ways.
 */
export const REPLY_FOLLOW_EVENT = "reply-follow";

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
 * How far the top of a reply being written (`card`, its whole section) is
 * above the top of the reader, in pixels (negative: below it). The top is
 * taken under the way back to the list, which a narrow reader pins there.
 * `null` where the reply's Send bar doesn't pin to the bottom (a very
 * short reader, where it scrolls with the reply): there, bringing the
 * reply's top into view would put Send out of reach.
 *
 * Used to keep the writing assistant, which opens at the top of the
 * reply, from opening out of sight above the reader (owner, 2026-12-08).
 */
export function replyTopAbove(scroller: Element, card: Element): number | null {
  const foot = card.querySelector(".reader-foot");
  if (!foot || getComputedStyle(foot).position !== "sticky") return null;
  const back = scroller.querySelector(".reader-back");
  const top = scroller.getBoundingClientRect().top + (back?.getBoundingClientRect().height ?? 0);
  return top - card.getBoundingClientRect().top;
}
