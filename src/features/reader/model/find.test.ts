import { describe, expect, it } from "vitest";
import type { MessageId } from "../../../platform/tauri/bindings";
import {
  emailText,
  findMatches,
  firstMatch,
  matchLabel,
  matchRanges,
  sameMatch,
  stepMatch,
} from "./find";

const parsed = (html: string) =>
  emailText(new DOMParser().parseFromString(`<html><body>${html}</body></html>`, "text/html"));
const found = (html: string, query: string) => {
  const { text, pieces } = parsed(html);
  // As written, since the text searched has its accents taken off.
  const written = pieces.reduce(
    (all, { node, at }) => all.slice(0, at) + node.data + all.slice(at + node.data.length),
    text,
  );
  return findMatches(text, query).map(([start, end]) => written.slice(start, end));
};

describe("finding text in an email", () => {
  it("ignores capitals and accents, either way round", () => {
    expect(found("<p>Tomás says. TOMAS said.</p>", "tomas")).toEqual(["Tomás", "TOMAS"]);
    expect(found("<p>Tomas says</p>", "Tomás")).toEqual(["Tomas"]);
  });

  it("reads across formatting, and wrapped lines, but not from one block to the next", () => {
    expect(found("<p>the <b>dep</b>osit is\n  due</p>", "deposit is due")).toEqual([
      "deposit is\n  due",
    ]);
    expect(found("one<br>two", "one two")).toHaveLength(1);
    expect(found("<p>one</p><p>two</p>", "onetwo")).toEqual([]);
    expect(found("<p>one</p><p>two</p>", "one two")).toEqual([]);
  });

  it("goes by how the email lays its text out, where it says", () => {
    const blocks = '<span style="display:block">one</span><span style="display:block">two</span>';
    expect(found(blocks, "onetwo")).toEqual([]);
    expect(found('<div style="display:inline">one</div>two', "onetwo")).toHaveLength(1);
    expect(found('one<br style="display:none">two', "one two")).toEqual([]);
    expect(found('one<br style="display:none">two', "onetwo")).toHaveLength(1);
  });

  it("places each of several matches in its own piece of the text", () => {
    document.body.innerHTML = "<p>a cat</p><p>cat, <i>ca</i>t</p>";
    const text = emailText(document);
    const at = matchRanges(text, findMatches(text.text, "cat")).map((r) => [
      (r.startContainer as Text).data,
      r.startOffset,
      (r.endContainer as Text).data,
      r.endOffset,
    ]);
    expect(at).toEqual([
      ["a cat", 2, "a cat", 5],
      ["cat, ", 0, "cat, ", 3],
      ["ca", 0, "t", 1],
    ]);
  });

  it("takes what's typed as it is, with either kind of quote", () => {
    expect(found("<p>$5.00 (or 5x00)</p>", "5.00 (")).toEqual(["5.00 ("]);
    expect(found("<p>don’t</p>", "don't")).toEqual(["don’t"]);
    expect(found("<p>a - b / c</p>", "- b /")).toEqual(["- b /"]);
    expect(findMatches("text", "  ")).toEqual([]);
  });

  it("leaves out what the email hides", () => {
    const html =
      '<style>.cat{}</style><div style="display:none">cat</div><span hidden>cat</span>' +
      '<div style="font-size:0">cat <span style="font-size:14px">cat</span></div>' +
      '<div style="visibility:hidden">cat</div><div style="opacity:0"><p>cat</p></div>';
    expect(found(html, "cat")).toEqual(["cat"]);
  });
});

describe("stepping through the matches", () => {
  const [a, b, c] = [1, 2, 3] as MessageId[] as [MessageId, MessageId, MessageId];
  const counts = [
    [a, 1],
    [b, 0],
    [c, 2],
  ] as const;

  it("goes from email to email and round at the ends", () => {
    expect(stepMatch(counts, { email: a, index: 0 }, 1)).toEqual({ email: c, index: 0 });
    expect(stepMatch(counts, { email: c, index: 1 }, 1)).toEqual({ email: a, index: 0 });
    expect(stepMatch(counts, { email: a, index: 0 }, -1)).toEqual({ email: c, index: 1 });
  });

  it("goes on from a match that's gone", () => {
    expect(stepMatch(counts, { email: b, index: 0 }, 1)).toEqual({ email: c, index: 0 });
    expect(stepMatch(counts, { email: b, index: 0 }, -1)).toEqual({ email: a, index: 0 });
    expect(stepMatch([[a, 0]], { email: a, index: 0 }, 1)).toBeNull();
  });

  it("keeps to the same match when the email's text is read again", () => {
    const read = (html: string) => {
      const text = parsed(html);
      return { text, matches: findMatches(text.text, "cat") };
    };
    const all = read("<p>cat one</p><p>cat two</p><p>cat three, cat four</p>");
    // The second turns out to be hidden.
    const less = read(
      '<p>cat one</p><p style="display:none">cat two</p><p>cat three, cat four</p>',
    );
    expect([0, 2, 3].map((i) => sameMatch(all, i, less, -1))).toEqual([0, 1, 2]);
    expect([0, 1, 2].map((i) => sameMatch(less, i, all, 1))).toEqual([0, 2, 3]);
    // Gone: the one after it, or before it going back.
    expect(sameMatch(all, 1, less, 1)).toBe(1);
    expect(sameMatch(all, 1, less, -1)).toBe(0);
    const first = read('<p>cat one</p><p style="display:none">cat two</p>');
    expect(sameMatch(all, 3, first, 1)).toBe(1);
    expect(sameMatch(all, 3, first, -1)).toBe(0);
    const last = read('<p style="display:none">cat one</p><p>cat two</p>');
    expect(sameMatch(all, 0, last, -1)).toBe(-1);
    expect(matchLabel([[a, 1]], { email: a, index: -1 })).toBe("1 match");
  });

  it("starts at the first match in an open email, else at either end", () => {
    expect(firstMatch(counts, new Set([b, c]))).toEqual({ email: c, index: 0 });
    expect(firstMatch(counts, new Set([b]))).toBeNull();
    expect(stepMatch(counts, null, 1)).toEqual({ email: a, index: 0 });
    expect(stepMatch(counts, null, -1)).toEqual({ email: c, index: 1 });
  });

  it("says which match of how many", () => {
    expect(matchLabel(counts, { email: c, index: 0 })).toBe("2 of 3");
    expect(matchLabel(counts, null)).toBe("3 matches");
    expect(matchLabel([[a, 0]], null)).toBe("No matches");
  });
});
