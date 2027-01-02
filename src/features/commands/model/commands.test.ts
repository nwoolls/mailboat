import { describe, expect, it } from "vitest";
import {
  accelLabel,
  appCommands,
  conversationCommands,
  labelableRows,
  isCommandId,
  MENU_BAR,
  menuBarSpecs,
  menuStates,
  moreMenu,
  windowCommands,
} from "./commands";

const row = (over: Partial<Parameters<typeof conversationCommands>[0][number]> = {}) => ({
  unread: true,
  inInbox: true,
  starred: false,
  inTrash: false,
  inSpam: false,
  signInCode: null,
  muted: false,
  important: false,
  onlyDraft: false,
  inSent: false,
  ...over,
});
const none = {
  editing: false,
  canFilter: true,
  blockEmail: "x@y.example",
  ai: { summarize: true, write: true },
  tasks: true,
};

describe("conversationCommands", () => {
  it("offers Send again only for one conversation holding an email you sent", () => {
    const sendAgain = (rows: ReturnType<typeof row>[]) =>
      conversationCommands(rows, none).find((c) => c.id === "sendAgain");
    expect(sendAgain([row({ inSent: true })])).toMatchObject({
      title: "Send again…",
      accel: "Shift+Cmd+D",
      enabled: true,
    });
    expect(sendAgain([row()])?.enabled).toBe(false);
    expect(sendAgain([row({ inSent: true }), row({ inSent: true })])?.enabled).toBe(false);
  });

  it("offers Save as template only for one conversation holding an email you sent", () => {
    const save = (rows: ReturnType<typeof row>[]) =>
      conversationCommands(rows, none).find((c) => c.id === "saveAsTemplate");
    expect(save([row({ inSent: true })])).toMatchObject({
      title: "Save as template…",
      enabled: true,
    });
    expect(save([row()])?.enabled).toBe(false);
    expect(save([row({ inSent: true }), row({ inSent: true })])?.enabled).toBe(false);
  });

  it("names actions after what they'll do", () => {
    const byId = new Map(
      conversationCommands([row({ unread: false, inInbox: false, starred: true })], none).map(
        (c) => [c.id, c],
      ),
    );
    expect(byId.get("archive")?.title).toBe("Move to Inbox");
    expect(byId.get("read")?.title).toBe("Mark as unread");
    expect(byId.get("star")?.title).toBe("Unstar");
    expect(byId.get("block")?.title).toBe("Block x@y.example…");
  });

  it("offers replies for one conversation only, and nothing with none", () => {
    const two = conversationCommands([row(), row()], none);
    expect(two.find((c) => c.id === "reply")?.enabled).toBe(false);
    expect(two.find((c) => c.id === "filterLike")?.title).toBe("Filter messages like these…");
    expect(conversationCommands([], none).every((c) => !c.enabled)).toBe(true);
  });

  it("offers Move to while there's a conversation that isn't only a draft", () => {
    const move = (rows: ReturnType<typeof row>[]) =>
      conversationCommands(rows, none).find((c) => c.id === "move");
    expect(move([row()])).toMatchObject({ title: "Move to…", key: "v", enabled: true });
    expect(move([row(), row({ onlyDraft: true })])?.enabled).toBe(true);
    expect(move([row({ onlyDraft: true })])?.enabled).toBe(false);
  });

  it("turns off changing actions while typing, but not replies", () => {
    const typing = conversationCommands([row()], { ...none, editing: true });
    expect(typing.find((c) => c.id === "archive")?.enabled).toBe(false);
    expect(typing.find((c) => c.id === "labels")?.enabled).toBe(false);
    expect(typing.find((c) => c.id === "reply")?.enabled).toBe(true);
  });
});

const byId = (rows: ReturnType<typeof row>[], o = none) =>
  new Map(conversationCommands(rows, o).map((c) => [c.id, c]));

describe("Mark as important", () => {
  it("comes after Star, with the key that would do something", () => {
    const list = conversationCommands([row()], none);
    const at = list.findIndex((c) => c.id === "important");
    expect(list[at - 1]?.id).toBe("star");
    expect(list[at]).toMatchObject({ title: "Mark as important", key: "=", enabled: true });
    expect(byId([row({ important: true })]).get("important")).toMatchObject({
      title: "Mark as not important",
      key: "-",
    });
    expect(MENU_BAR.find((m) => m.title === "Message")?.items).toContain("important");
  });
  it("isn't for a conversation that is only a draft", () => {
    expect(byId([row({ onlyDraft: true })]).get("important")?.enabled).toBe(false);
  });
});

describe("Mute", () => {
  it("follows Labels, on Gmail's key, and names what it will do", () => {
    const list = conversationCommands([row()], none);
    const at = list.findIndex((c) => c.id === "mute");
    expect(list[at - 1]?.id).toBe("labels");
    expect(list[at]).toMatchObject({ title: "Mute", key: "m", enabled: true });
    const again = conversationCommands([row({ muted: true })], none);
    expect(again.find((c) => c.id === "mute")?.title).toBe("Unmute");
    expect(MENU_BAR.find((m) => m.title === "Message")?.items).toContain("mute");
  });

  it("leaves out a conversation that is only a draft, since Gmail labels no draft", () => {
    expect(byId([row({ onlyDraft: true })]).get("mute")?.enabled).toBe(false);
    // A muted conversation with a draft-only one picked too still unmutes.
    expect(byId([row({ muted: true }), row({ onlyDraft: true })]).get("mute")?.title).toBe(
      "Unmute",
    );
    // The `m` key and the menus act on the same rows.
    const draft = row({ onlyDraft: true });
    expect(labelableRows([row(), draft])).toHaveLength(1);
    expect(labelableRows([draft])).toEqual([]);
  });
});

describe("Print", () => {
  it("prints one conversation with mail in it, even while typing", () => {
    expect(byId([row()]).get("print")?.enabled).toBe(true);
    expect(byId([row()], { ...none, editing: true }).get("print")?.enabled).toBe(true);
    expect(byId([row(), row()]).get("print")?.enabled).toBe(false);
    // Drafts aren't printed, so a draft alone has nothing to print.
    expect(byId([row({ onlyDraft: true })]).get("print")?.enabled).toBe(false);
  });

  it("is in the File menu, with Mail's shortcut", () => {
    expect(MENU_BAR.find((m) => m.title === "File")?.items).toContain("print");
    expect(byId([row()]).get("print")?.accel).toBe("Cmd+P");
  });
});

describe("Create a task", () => {
  it("is for one conversation with mail in it, on ⇧T", () => {
    expect(byId([row()]).get("createTask")).toMatchObject({
      title: "Create a task…",
      key: accelLabel("Shift+T"),
      enabled: true,
    });
    expect(byId([row(), row()]).get("createTask")?.enabled).toBe(false);
    expect(byId([row({ onlyDraft: true })]).get("createTask")?.enabled).toBe(false);
  });

  it("is left out of the menus until a task app is connected, but can still run", () => {
    const o = { ...none, tasks: false };
    expect(byId([row()], o).get("createTask")).toMatchObject({ enabled: true, unlisted: true });
    const message = (tasks: boolean) => {
      const states = menuStates(conversationCommands([row()], { ...none, tasks }));
      const { items } = menuBarSpecs(MENU_BAR, states).find((m) => m.title === "Message")!;
      return items.map((i) => (i.kind === "item" ? i.id : "-")).slice(0, 10);
    };
    const replies = ["reply", "replyAll", "forward", "replyAi", "sendAgain"];
    expect(message(true)).toEqual([...replies, "-", "createTask", "createEvent", "-", "archive"]);
    expect(message(false)).toEqual([...replies, "-", "createEvent", "-", "archive", "trash"]);
  });
});

describe("Create an event", () => {
  it("is for one conversation with mail in it, with no key", () => {
    const event = byId([row()], { ...none, tasks: false }).get("createEvent");
    expect(event).toMatchObject({ title: "Create an event…", enabled: true });
    expect(event?.key).toBeUndefined();
    expect(event?.unlisted).toBeFalsy();
    expect(byId([row(), row()]).get("createEvent")?.enabled).toBe(false);
    expect(byId([row({ onlyDraft: true })]).get("createEvent")?.enabled).toBe(false);
  });
});

describe("AI commands", () => {
  it("summarize and reply with AI for one conversation while AI is ready", () => {
    expect(byId([row()]).get("summarize")?.enabled).toBe(true);
    expect(byId([row()]).get("replyAi")?.enabled).toBe(true);
    expect(byId([row(), row()]).get("summarize")?.enabled).toBe(false);
    expect(byId([row({ onlyDraft: true })]).get("replyAi")?.enabled).toBe(false);
  });

  it("are off when their provider isn't ready, each on its own", () => {
    const writeOnly = byId([row()], { ...none, ai: { summarize: false, write: true } });
    expect(writeOnly.get("summarize")?.enabled).toBe(false);
    expect(writeOnly.get("replyAi")?.enabled).toBe(true);
  });

  it("work while typing, as Reply does", () => {
    const typing = byId([row()], { ...none, editing: true });
    expect(typing.get("summarize")?.enabled).toBe(true);
    expect(typing.get("replyAi")?.enabled).toBe(true);
  });
});

describe("with no account left", () => {
  const enabled = (hasAccounts: boolean) =>
    Object.fromEntries(
      appCommands({ sidebarOpen: true, readerOpen: true, hasConversation: true, hasAccounts }).map(
        (c) => [c.id, c.enabled],
      ),
    );

  it("turns off writing, syncing and importing, and nothing else", () => {
    const some = enabled(true);
    const off = enabled(false);
    const needAccount = ["new", "sync", "import"];
    for (const id of needAccount) {
      expect(off[id], id).toBe(false);
      expect(some[id], id).toBe(true);
    }
    for (const id of Object.keys(some).filter((key) => !needAccount.includes(key)))
      expect(off[id], id).toBe(some[id]);
  });
});

describe("menu bar", () => {
  it("lists only commands that exist, each once", () => {
    const ids = new Set([
      ...conversationCommands([row()], none).map((c) => c.id),
      ...appCommands({ sidebarOpen: true, readerOpen: true, hasConversation: true }).map(
        (c) => c.id,
      ),
    ]);
    const listed = MENU_BAR.flatMap((m) => m.items).filter((i) => i !== "-");
    expect(listed.filter((id) => !ids.has(id))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("puts What's new in macOS's Help menu", () => {
    expect(MENU_BAR.find((m) => m.title === "Help")?.items[0]).toBe("whatsNew");
  });

  it("offers Email us only with a license, and feedback on GitHub to everyone", () => {
    const help = (licensed?: boolean, hasAccounts = true) => {
      const states = menuStates(
        appCommands({
          sidebarOpen: true,
          readerOpen: true,
          hasConversation: true,
          hasAccounts,
          licensed,
        }),
      );
      const items = menuBarSpecs(MENU_BAR, states).find((m) => m.title === "Help")!.items;
      return items.flatMap((i) => (i.kind === "item" ? [i.enabled ? i.id : `${i.id} (off)`] : []));
    };
    expect(help()).toEqual(["whatsNew", "feedback"]);
    expect(help(true)).toEqual(["whatsNew", "feedback", "emailUs"]);
    // Nothing to send it from.
    expect(help(true, false)).toEqual(["whatsNew", "feedback", "emailUs (off)"]);
  });

  it("puts Import Mail… in the File menu", () => {
    expect(MENU_BAR.find((m) => m.title === "File")?.items).toContain("import");
  });

  it("shows shortcuts as macOS does", () => {
    expect(accelLabel("Shift+Cmd+R", true)).toBe("⇧⌘R");
    expect(accelLabel("Ctrl+Cmd+A", true)).toBe("⌃⌘A");
  });

  it("gives no two commands the same menu shortcut", () => {
    const accels = [
      ...conversationCommands([row()], none),
      ...appCommands({ sidebarOpen: true, readerOpen: true, hasConversation: true }),
    ].flatMap((c) => (c.accel ? [c.accel] : []));
    expect(new Set(accels).size).toBe(accels.length);
  });
});

describe("the toolbar's More menu", () => {
  const ids = (rows: Parameters<typeof conversationCommands>[0], tasks: boolean, moved = 0) =>
    moreMenu(
      conversationCommands(rows, { ...none, tasks }),
      (["labels", "move"] as const).slice(0, moved),
    ).map((group) => group.map((c) => c.id));
  const rest = ["filterLike", "block", "openWindow", "find", "original", "print"];

  it("holds what has no button, after the toolbar's that didn't fit", () => {
    expect(ids([row()], true, 2)).toEqual([
      ["labels", "move"],
      ["createTask", "createEvent"],
      ["important", "mute"],
      rest,
    ]);
  });

  it("offers Send again and Save as template only for an email you sent", () => {
    expect(ids([row({ inSent: true })], true)).toEqual([
      ["sendAgain", "createTask", "createEvent"],
      ["important", "mute"],
      ["filterLike", "saveAsTemplate", "block", "openWindow", "find", "original", "print"],
    ]);
  });

  it("has no task before a task app is connected, and neither for several or a draft", () => {
    expect(ids([row()], false)[0]).toEqual(["createEvent"]);
    expect(ids([row(), row()], true)).toEqual([["important", "mute"], rest]);
    expect(ids([row({ onlyDraft: true })], true)).toEqual([["important", "mute"], rest]);
  });
});

describe("menu bar specs", () => {
  it("fills each menu with its commands' names, shortcuts and states", () => {
    const states = menuStates([
      ...conversationCommands([row()], none),
      ...appCommands({ sidebarOpen: false, readerOpen: true, hasConversation: false }),
    ]);
    const specs = menuBarSpecs(MENU_BAR, states);
    const view = specs.find((m) => m.title === "View")!;
    expect(view.items[0]).toEqual({
      kind: "item",
      id: "sidebar",
      title: "Show sidebar",
      accel: "Ctrl+Cmd+S",
      enabled: true,
    });
    expect(view.items[1]).toMatchObject({ id: "reader", enabled: false });
    expect(view.items[2]).toEqual({ kind: "separator" });
  });

  it("knows its own IDs", () => {
    expect(isCommandId("go:i")).toBe(true);
    expect(isCommandId("archive")).toBe(true);
    expect(isCommandId("rm -rf")).toBe(false);
  });
});

describe("a conversation's own window", () => {
  const on = (rows: Parameters<typeof windowCommands>[0], write = false) =>
    windowCommands(rows, { write, hasAccounts: true })
      .filter((c) => c.enabled)
      .map((c) => c.id);

  it("reads the conversation, and hands replies and the rest to the main window", () => {
    const ids = on(row({ inInbox: true, unread: true, inSent: true }));
    expect(ids.slice(0, 7)).toEqual([
      "reply",
      "replyAll",
      "forward",
      "find",
      "original",
      "print",
      "translate",
    ]);
    expect(ids).toEqual(expect.arrayContaining(["new", "search", "palette", "go:i"]));
  });

  // They would act, unseen, on what the main window has selected.
  it("has nothing on that changes the conversation or the main window's panels", () => {
    const ids = on(row({ inInbox: true, unread: true, inSent: true }), true);
    for (const id of ["archive", "trash", "read", "star", "labels", "mute", "sendAgain"])
      expect(ids).not.toContain(id);
    for (const id of ["openWindow", "sidebar", "reader"]) expect(ids).not.toContain(id);
    expect(ids).toContain("replyAi");
  });

  it("has nothing of a conversation that's gone", () => {
    for (const id of ["reply", "find", "original", "print"]) expect(on(null)).not.toContain(id);
  });
});
