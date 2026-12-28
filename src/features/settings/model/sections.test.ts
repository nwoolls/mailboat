import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS, sectionFor, shownSections } from "./sections";

describe("settings sections", () => {
  it("keeps the roadmap's order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      "general",
      "accounts",
      "subscription",
      "notifications",
      "appearance",
      "list",
      "viewing",
      "composing",
      "ai",
      "integrations",
      "signatures",
      "templates",
      "rules",
      "vacation",
      "keyboard",
      "toybox",
      "privacy",
      "advanced",
    ]);
  });

  it("lists Subscription only when asked to", () => {
    expect(shownSections(false).map((s) => s.id)).not.toContain("subscription");
    expect(shownSections(true).map((s) => s.id)).toContain("subscription");
  });

  it("finds a section by id", () => {
    expect(sectionFor("appearance").label).toBe("Appearance");
  });
});
