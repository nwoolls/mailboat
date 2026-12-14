import type { Address, MessageMeta } from "../../../platform/tauri/bindings";

/** One line of an email's details: who, each shown in full (`fullAddress`). */
export type DetailLine = { label: "From" | "To" | "Cc" | "Bcc"; people: Address[] };

/** A person as written in a header: `Name <address>`, or just the address. */
export function fullAddress(a: Address): string {
  const name = a.name?.trim();
  return name ? `${name} <${a.email}>` : a.email;
}

/**
 * Everyone on an email, in full, for its Details: From, To, Cc and Bcc (a
 * line is left out when it has nobody). Only an email you sent has a Bcc,
 * and `bcc` is `null` while it isn't known (an email cached before the app
 * kept Bcc, until Gmail answers). The row above shows the same people in
 * short and cut off to one line, which is why this exists.
 */
export function detailLines(
  m: Pick<MessageMeta, "from" | "to" | "cc">,
  bcc: Address[] | null = null,
): DetailLine[] {
  const lines: DetailLine[] = [
    { label: "From", people: [m.from] },
    { label: "To", people: m.to },
    { label: "Cc", people: m.cc },
    { label: "Bcc", people: bcc ?? [] },
  ];
  return lines.filter((l) => l.people.length > 0);
}

/**
 * Who an email went to, in short, for the one-line row above Details: To,
 * then "cc" and "bcc" groups, each left out when it has nobody, so an email
 * sent only to Bcc doesn't start with a comma.
 */
export function recipientsLine(
  m: Pick<MessageMeta, "to" | "cc">,
  bcc: Address[] | null,
  name: (a: Address) => string,
): string {
  const list = (people: Address[]) => people.map(name).join(", ");
  return [
    m.to.length > 0 ? list(m.to) : "",
    m.cc.length > 0 ? `cc ${list(m.cc)}` : "",
    bcc && bcc.length > 0 ? `bcc ${list(bcc)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}
