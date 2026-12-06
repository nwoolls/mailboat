import { describe, expect, it } from "vitest";
import { imageNotice } from "./imageNotice";

const maya = { email: "maya@x.example", name: "Maya Chen" };
const base = {
  sender: maya,
  blockedImages: 0,
  loadedImages: 0,
  trackersRemoved: 0,
} as const;

describe("imageNotice", () => {
  it("offers to block when images loaded by default", () => {
    const n = imageNotice({ ...base, imagePolicy: "loadedByDefault", loadedImages: 3 });
    expect(n?.quiet).toBe(true);
    expect(n?.action).toEqual({
      kind: "sender",
      label: "Block images",
      hint: "Block images from maya@x.example",
      allow: false,
    });
  });

  it("says nothing when there were no images or trackers", () => {
    expect(imageNotice({ ...base, imagePolicy: "loadedByDefault" })).toBeNull();
    expect(imageNotice({ ...base, imagePolicy: "blockedForSender" })).toBeNull();
  });

  it("mentions removed trackers", () => {
    const n = imageNotice({
      ...base,
      imagePolicy: "loadedForSender",
      loadedImages: 1,
      trackersRemoved: 2,
    });
    expect(n?.text).toBe("Images shown · 2 trackers removed");
  });

  it("offers to load images for a blocked sender, in Trash and under a stricter default", () => {
    for (const imagePolicy of [
      "blockedForSender",
      "blockedInTrash",
      "blockedByDefault",
      "blockedNotWrittenTo",
    ] as const) {
      const n = imageNotice({ ...base, imagePolicy, blockedImages: 1 });
      expect(n?.quiet).toBe(false);
      expect(n?.action).toMatchObject({ kind: "sender", allow: true, label: "Load images" });
    }
  });

  it("says why images are hidden, about the email it sits on", () => {
    const text = (imagePolicy: Parameters<typeof imageNotice>[0]["imagePolicy"]) =>
      imageNotice({ ...base, imagePolicy, blockedImages: 2 })?.text;
    expect(text("blockedInTrash")).toBe("2 images hidden: this email is in Trash");
    expect(text("blockedInSpam")).toBe("2 images hidden: this email is in Spam");
    expect(text("blockedForSender")).toBe("2 images hidden: you blocked images from Maya Chen");
    expect(text("blockedNotWrittenTo")).toBe("2 images hidden: you haven't written to Maya Chen");
    expect(text("blockedByDefault")).toBe("2 images hidden by your Viewing setting");
    expect(
      imageNotice({ ...base, imagePolicy: "blockedInTrash", blockedImages: 1, trackersRemoved: 1 })
        ?.text,
    ).toBe("1 image hidden: this email is in Trash · 1 tracker removed");
  });

  it("names a sender without a name by address", () => {
    const n = imageNotice({
      ...base,
      sender: { email: "maya@x.example", name: null },
      imagePolicy: "blockedForSender",
      blockedImages: 1,
    });
    expect(n?.text).toBe("1 image hidden: you blocked images from maya@x.example");
  });

  it("names the email a draft answers or forwards, which isn't beside it", () => {
    const n = (subject: "answering" | "forwarding") =>
      imageNotice({ ...base, imagePolicy: "blockedInSpam", blockedImages: 2 }, subject)?.text;
    expect(n("answering")).toBe("2 images hidden: the email you're answering is in Spam");
    expect(n("forwarding")).toBe("2 images hidden: the email you're forwarding is in Spam");
  });

  it("never offers to load images in Spam", () => {
    const n = imageNotice({ ...base, imagePolicy: "blockedInSpam", blockedImages: 4 });
    expect(n?.action).toBeNull();
  });

  it("holds a reopened draft's images whose email isn't here until they're shown", () => {
    const counts = { ...base, sender: null, imagePolicy: "blockedUntilShown" as const };
    const one = imageNotice({ ...counts, blockedImages: 1 }, "answering", { showHere: true });
    expect(one?.text).toBe("1 image hidden until you show it");
    expect(one?.action).toMatchObject({ kind: "here", label: "Show here" });
    expect(imageNotice({ ...counts, blockedImages: 3 }, "forwarding")?.text).toBe(
      "3 images hidden until you show them",
    );
    // A quote whose email is gone: nothing to show them with.
    const quote = imageNotice({ ...counts, blockedImages: 2 });
    expect(quote?.text).toBe("2 images hidden: this email is no longer on this computer");
    expect(quote?.action).toBeNull();
  });

  it("with no sender (the default in Settings decided), shows them here only", () => {
    for (const imagePolicy of ["blockedByDefault", "blockedNotWrittenTo"] as const) {
      const counts = { ...base, sender: null, imagePolicy, blockedImages: 2 };
      const n = imageNotice(counts, "answering", { showHere: true });
      expect(n?.text).toBe("2 images hidden by your Viewing setting");
      expect(n?.action).toMatchObject({ kind: "here", label: "Show here" });
      // A quote can't show them here: it says why, and offers nothing.
      const quote = imageNotice(counts);
      expect(quote?.text).toBe("2 images hidden by your Viewing setting");
      expect(quote?.action).toBeNull();
    }
    // Nothing to block for: no sender to remember.
    expect(
      imageNotice({ ...base, sender: null, imagePolicy: "loadedByDefault", loadedImages: 1 })
        ?.action,
    ).toBeNull();
  });
});
