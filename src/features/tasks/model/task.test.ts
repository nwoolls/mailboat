import { describe, expect, it } from "vitest";
import {
  cardLine,
  dueLine,
  fillIn,
  localDay,
  startingDraft,
  type TaskDraft,
  taskEmail,
  type TaskForm,
} from "./task";
import { parseTaskPrefs } from "./taskPrefs";

const form: TaskForm = {
  threadId: 7,
  messageId: 3,
  subject: "Rental form",
  inInbox: true,
  more: false,
};
const now = new Date(2026, 11, 27, 23, 30);

describe("the form's fields", () => {
  it("start with the subject, due today, with the link", () => {
    expect(startingDraft(form, localDay(now))).toEqual({
      title: "Rental form",
      due: "2026-12-27",
      notes: "",
      link: true,
    });
  });

  it("are what was typed when it opens again", () => {
    const typed = { messageId: 3, title: "Call Priya", due: null, notes: "At noon", link: false };
    const refused = { id: 1, task: typed, threadId: 7, error: "Couldn’t reach Todoist." };
    expect(startingDraft({ ...form, refused }, "2026-12-27")).toEqual({
      title: "Call Priya",
      due: null,
      notes: "At noon",
      link: false,
    });
  });
});

describe("filling in from the email", () => {
  const draft: TaskDraft = { title: "Rental form", due: "2026-12-27", notes: "", link: true };
  const fields = { title: "Send Priya the form", due: "2026-12-31", notes: "Office closes early" };

  it("replaces the defaults", () => {
    expect(fillIn(draft, fields, new Set())).toEqual({ ...draft, ...fields });
  });

  it("keeps a default the email says nothing about", () => {
    expect(fillIn(draft, { ...fields, due: null }, new Set()).due).toBe("2026-12-27");
    const nothing = { title: null, due: null, notes: null };
    expect(fillIn(draft, nothing, new Set())).toBe(draft);
  });

  it("never replaces what the person changed, a cleared date included", () => {
    const changed: TaskDraft = { ...draft, title: "Mine", due: null };
    expect(fillIn(changed, fields, new Set(["title", "due"] as const))).toEqual({
      ...changed,
      notes: "Office closes early",
    });
  });
});

describe("the email a conversation's task is about", () => {
  const email = (id: number, over = {}) => ({ id, draft: false, trashed: false, ...over });

  it("is the newest one that isn't a draft or in the Trash", () => {
    const messages = [email(1), email(2), email(3, { trashed: true }), email(4, { draft: true })];
    expect(taskEmail(messages)?.id).toBe(2);
  });

  it("is the newest in the Trash when they all are, and none for only a draft", () => {
    expect(taskEmail([email(1, { trashed: true }), email(2, { trashed: true })])?.id).toBe(2);
    expect(taskEmail([email(1, { draft: true })])).toBeUndefined();
  });
});

describe("the line on the email", () => {
  it("says where the task is and when it's due", () => {
    expect(cardLine({ app: "todoist", due: "2026-12-31" }, now)).toBe(
      "Task in Todoist · Due Thu, Dec 31",
    );
    expect(cardLine({ app: "todoist", due: null }, now)).toBe("Task in Todoist");
  });

  it("names today, and another year", () => {
    expect(dueLine("2026-12-27", now)).toBe("Due today");
    expect(dueLine("2027-01-04", now)).toBe("Due Mon, Jan 4, 2027");
    expect(dueLine("soon", now)).toBeNull();
  });
});

describe("the Archive checkbox", () => {
  it("is on until it's changed, and anything unreadable is the default", () => {
    expect(parseTaskPrefs(null)).toEqual({ archive: true });
    expect(parseTaskPrefs('{"archive":false}')).toEqual({ archive: false });
    expect(parseTaskPrefs("{")).toEqual({ archive: true });
    expect(parseTaskPrefs("null")).toEqual({ archive: true });
  });
});
