import type { AccountId, McpLogEntry, McpSettings } from "../../../platform/tauri/bindings";

/** Which accounts AI apps may read, save drafts in, label and archive. */
export type Access = Required<McpSettings>;

/** What AI apps may do in an account besides reading it. */
export type Permission = "drafts" | "labels" | "archive";

const PERMISSIONS: Permission[] = ["drafts", "labels", "archive"];

export const NO_ACCESS: Access = { read: [], drafts: [], labels: [], archive: [] };

/** The saved choice, with nothing shared when it was never set. */
export function mcpAccess(saved: McpSettings | undefined): Access {
  return {
    read: saved?.read ?? [],
    drafts: saved?.drafts ?? [],
    labels: saved?.labels ?? [],
    archive: saved?.archive ?? [],
  };
}

const without = (list: AccountId[], id: AccountId) => list.filter((x) => x !== id);
const including = (list: AccountId[], id: AccountId) => (list.includes(id) ? list : [...list, id]);

/**
 * Turns reading, drafts, labeling or archiving on or off for an account.
 * The others need reading: allowing one allows reading, and stopping
 * reading stops them all.
 */
export function setAccess(
  access: Access,
  account: AccountId,
  kind: "read" | Permission,
  on: boolean,
): Access {
  if (kind === "read") {
    if (on) return { ...access, read: including(access.read, account) };
    const off = { ...access, read: without(access.read, account) };
    for (const p of PERMISSIONS) off[p] = without(access[p], account);
    return off;
  }
  return on
    ? { ...access, read: including(access.read, account), [kind]: including(access[kind], account) }
    : { ...access, [kind]: without(access[kind], account) };
}

/** How AI apps name themselves, as people know them. */
export function clientName(client: string): string {
  const known: Record<string, string> = {
    "claude-ai": "Claude Desktop",
    "claude-code": "Claude Code",
  };
  return known[client] ?? client;
}

/** One request in the log, as a sentence ("Searched “invoice”: 3 conversations"). */
export function describeRequest(
  e: Pick<McpLogEntry, "tool" | "detail" | "subject" | "ok">,
): string {
  const subject = e.subject ? `“${e.subject}”` : "a conversation";
  const text = (() => {
    switch (e.tool) {
      case "search_mail":
        return `Searched ${e.detail.replace(/^"(.*)":/, "“$1”:")}`;
      case "list_conversations":
        return `Listed ${e.detail.replace(/^label "(.*)":/, "label “$1”:").replace("_", " ")}`;
      case "read_conversation":
        return e.ok ? `Read ${subject} (${e.detail})` : "Tried to read a conversation";
      case "list_labels":
        return "Listed labels";
      case "list_accounts":
        return "Listed accounts";
      case "create_draft":
        return e.subject ? `Saved a draft in ${subject}` : "Saved a draft";
      case "label_conversation":
        return e.ok
          ? `Changed the labels of ${subject}: ${e.detail.replace(/"([^"]*)"/g, "“$1”")}`
          : "Tried to change a conversation's labels";
      case "archive_conversation":
        return e.ok
          ? e.detail === "archived"
            ? `Archived ${subject}`
            : `Left ${subject} as it was (not in the Inbox)`
          : "Tried to archive a conversation";
      default:
        return e.tool;
    }
  })();
  const tried = ["read_conversation", "label_conversation", "archive_conversation"];
  return e.ok || tried.includes(e.tool) ? text : `${text} (refused)`;
}
