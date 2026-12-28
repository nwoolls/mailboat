import { describe, expect, it } from "vitest";
import { cardLine, dueLine, foundInEmail, startingDraft } from "./task";

const form = { subject: "Rental form" };
const now = new Date(2026, 11, 27, 23, 30);

describe("the form's fields", () => {
  it("start with the subject, due today, with the link", () => {
    expect(startingDraft(form, null, "2026-12-27")).toEqual({
      title: "Rental form",
      due: "2026-12-27",
      notes: "",
      link: true,
    });
  });

  it("are what was typed when it opens again", () => {
    const typed = { messageId: 3, title: "Call Priya", due: null, notes: "At noon", link: false };
    const refused = { id: 1, task: typed, threadId: 7, error: "Couldn’t reach Todoist." };
    expect(startingDraft(form, refused, "2026-12-27")).toEqual({
      title: "Call Priya",
      due: null,
      notes: "At noon",
      link: false,
    });
  });

  it("take from AI only what the email says", () => {
    expect(foundInEmail({ title: "Send it", due: null, notes: null })).toEqual({
      title: "Send it",
    });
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
