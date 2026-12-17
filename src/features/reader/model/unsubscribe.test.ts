import { describe, expect, it } from "vitest";
import { APP_NAME } from "../../../shared/lib/brand";
import {
  listName,
  unsubscribeConfirm,
  unsubscribedHint,
  unsubscribedToast,
  unsubscribeHint,
  unsubscribeShown,
} from "./unsubscribe";

describe("unsubscribe", () => {
  it("names the list as its sender is", () => {
    expect(listName({ name: "Harbor Weekly", email: "news@x.example" })).toBe("Harbor Weekly");
    expect(listName({ name: "  ", email: "news@x.example" })).toBe("news@x.example");
    expect(listName({ name: null, email: "news@x.example" })).toBe("news@x.example");
  });

  it("shows only an offer or a list already left", () => {
    expect(unsubscribeShown({ state: "unknown" })).toBeNull();
    expect(unsubscribeShown({ state: "none" })).toBeNull();
    expect(unsubscribeShown({ state: "offered", kind: "email" })).toEqual({
      kind: "offered",
      offer: "email",
    });
    expect(unsubscribeShown({ state: "done", at: 5 })).toEqual({ kind: "done", at: 5 });
  });

  it("says what each kind does before it's done", () => {
    const one = unsubscribeConfirm("oneClick", "Harbor Weekly", "maya@x.example");
    expect(one.title).toBe("Unsubscribe from Harbor Weekly?");
    expect(one.body).toBe(
      `${APP_NAME} asks Harbor Weekly to stop sending to maya@x.example. A few more emails may arrive while it catches up.`,
    );
    expect(one.confirmLabel).toBe("Unsubscribe");
    const email = unsubscribeConfirm("email", "Harbor Weekly", null);
    expect(email.body).toBe(
      `${APP_NAME} sends Harbor Weekly an unsubscribe email from your address. You’ll find it in Sent.`,
    );
    expect(email.confirmLabel).toBe("Send and unsubscribe");
    const page = unsubscribeConfirm("website", "Harbor Weekly", "maya@x.example");
    expect(page.title).toBe("Unsubscribe on Harbor Weekly’s website?");
    expect(page.confirmLabel).toBe("Open the page");
  });

  it("has a tooltip for each kind and a toast for all but the page", () => {
    for (const kind of ["oneClick", "email", "website"] as const)
      expect(unsubscribeHint(kind, "Harbor Weekly")).toContain("Harbor Weekly");
    expect(unsubscribedToast("oneClick", "Harbor Weekly")).toBe("Unsubscribed from Harbor Weekly.");
    expect(unsubscribedToast("email", "Harbor Weekly")).toBe(
      "Unsubscribe email sent to Harbor Weekly.",
    );
    expect(unsubscribedToast("website", "Harbor Weekly")).toBeNull();
  });

  it("dates the list left", () => {
    // Noon on that day where the test runs, so every time zone reads it so.
    expect(unsubscribedHint(new Date(2026, 11, 17, 12).getTime(), "en-US")).toBe(
      "You unsubscribed from this list on Dec 17, 2026.",
    );
  });
});
