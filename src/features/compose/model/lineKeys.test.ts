import { describe, expect, it } from "vitest";
import { lineForKey, lineKeyshortcuts } from "./lineKeys";

const press = (key: string, mods: Partial<KeyboardEvent> = {}) => ({
  key,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  ...mods,
});

describe("lineForKey", () => {
  it("opens Cc and Bcc on Cmd+Shift+C and B on the Mac", () => {
    expect(lineForKey(press("C", { metaKey: true, shiftKey: true }), true)).toBe("cc");
    expect(lineForKey(press("b", { metaKey: true, shiftKey: true }), true)).toBe("bcc");
  });

  it("uses Ctrl elsewhere", () => {
    expect(lineForKey(press("C", { ctrlKey: true, shiftKey: true }), false)).toBe("cc");
    expect(lineForKey(press("B", { metaKey: true, shiftKey: true }), false)).toBeNull();
  });

  it("ignores the keys without Shift, with Alt, or other letters", () => {
    expect(lineForKey(press("c", { metaKey: true }), true)).toBeNull();
    expect(
      lineForKey(press("c", { metaKey: true, shiftKey: true, altKey: true }), true),
    ).toBeNull();
    expect(lineForKey(press("T", { metaKey: true, shiftKey: true }), true)).toBeNull();
  });
});

describe("lineKeyshortcuts", () => {
  it("names the keys for assistive tech", () => {
    expect(lineKeyshortcuts("cc", true)).toBe("Meta+Shift+C");
    expect(lineKeyshortcuts("bcc", false)).toBe("Control+Shift+B");
  });
});
