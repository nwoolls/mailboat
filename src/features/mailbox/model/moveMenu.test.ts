import { describe, expect, it } from "vitest";
import type { Label } from "../../../platform/tauri/bindings";
import { moveMenu } from "./moveMenu";
import { MUTE_LABEL } from "./mute";

const label = (id: number, name: string): Label => ({
  id,
  accountId: 1,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});
const labels = [label(1, "Travel"), label(2, "Receipts"), label(3, MUTE_LABEL)];
const row = (over = {}) => ({
  accountId: 1,
  unread: false,
  starred: false,
  inInbox: true,
  inTrash: false,
  inSpam: false,
  ...over,
});
const names = (rows = [row()], text = "", viewing: number | null = null) => {
  const m = moveMenu(rows, labels, viewing, text);
  return [...m.labels, ...m.system].map((p) => p.name);
};

describe("moveMenu", () => {
  it("lists labels, not Mute's or the one being viewed, then the places to go", () => {
    expect(names()).toEqual(["Receipts", "Travel", "Spam", "Trash"]);
    expect(names([row({ inInbox: false })], "", 1)).toEqual(["Receipts", "Inbox", "Spam", "Trash"]);
  });

  it("leaves out where the conversations already are", () => {
    expect(names([row({ inInbox: false, inTrash: true })])).toEqual([
      "Receipts",
      "Travel",
      "Inbox",
      "Spam",
    ]);
    expect(names([row({ inInbox: false, inSpam: true })])).not.toContain("Spam");
    // One of them can still go to the Inbox.
    expect(names([row(), row({ inInbox: false })])).toContain("Inbox");
  });

  it("filters both, and offers a name nothing has", () => {
    expect(names(undefined, "tra")).toEqual(["Travel", "Trash"]);
    expect(moveMenu([row()], labels, null, "Lisbon").fresh).toBe("Lisbon");
    expect(moveMenu([row()], labels, null, "travel").fresh).toBeNull();
    // Gmail's own places aren't names for a label, and Mute's would mute.
    expect(moveMenu([row()], [], null, MUTE_LABEL.toLowerCase()).fresh).toBeNull();
    expect(moveMenu([row()], labels, null, "Inbox").fresh).toBeNull();
  });

  it("with conversations of two accounts, has only Spam and Trash", () => {
    const m = moveMenu([row(), row({ accountId: 2 })], labels, null, "");
    expect(m.spansAccounts).toBe(true);
    expect(m.labels).toEqual([]);
    expect(m.system.map((p) => p.name)).toEqual(["Spam", "Trash"]);
    expect(moveMenu([row(), row({ accountId: 2 })], labels, null, "New").fresh).toBeNull();
  });
});
