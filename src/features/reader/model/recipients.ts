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
