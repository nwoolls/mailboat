import { describe, expect, it } from "vitest";
import { asEditorHtml } from "../ui/RichEditor";
import { emailHtml } from "./draft";
import { withoutClosingBreaks } from "./lineBreaks";

/** What the editor holds once an email's HTML is opened in it. */
const opened = (html: string) => asEditorHtml(withoutClosingBreaks(html));

describe("blank lines made with Shift+Enter (#564)", () => {
  it("are sent as lines a mail app shows", () => {
    expect(emailHtml("<p>One<br></p><p>Two</p>")).toBe(
      '<p style="margin:0">One<br><br></p><p style="margin:0">Two</p>',
    );
    expect(emailHtml("<p><strong>One<br></strong></p>")).toBe(
      '<p style="margin:0"><strong>One<br><br></strong></p>',
    );
    expect(emailHtml("<ul><li><p>One<br></p></li></ul>")).toContain("One<br><br></p></li>");
    expect(emailHtml("<h2>One<br></h2>")).toBe("<h2>One<br><br></h2>");
  });

  it("leave a break inside a line's text, and an empty paragraph, as they were", () => {
    expect(emailHtml("<p>One<br>Two</p>")).toBe('<p style="margin:0">One<br>Two</p>');
    expect(emailHtml("<p><em>One<br></em>Two</p>")).toBe(
      '<p style="margin:0"><em>One<br></em>Two</p>',
    );
    expect(emailHtml("<p></p>")).toBe('<p style="margin:0"><br></p>');
  });

  it.each([
    "<p>One<br></p><p>Two</p>",
    "<p>One<br><br></p><p>Two</p>",
    "<p>One</p><p></p><p>Two</p>",
    "<p>One</p><p><br></p><p>Two</p>",
    "<p><strong>One<br></strong></p><p>Two</p>",
    "<ul><li><p>One<br></p></li><li><p></p></li></ul><p></p>",
    "<blockquote><p>One<br></p><p></p></blockquote><p>Two</p>",
    "<h2>One<br></h2><h2></h2><p>Two</p>",
    '<p>One</p><p style="text-align: center;"></p><p style="text-align: center;">Two<br></p>',
    "<pre><code>One\n </code></pre><p>Two</p>",
  ])("come back the same however often it's saved and opened: %s", (html) => {
    let now = html;
    for (let i = 0; i < 3; i++) {
      now = opened(emailHtml(now, { font: "Georgia, serif", size: "" }));
      expect(now).toBe(html);
    }
  });
});

const LINKED = (text: string) => `<a href="https://x.example"> <div>${text}</div> </a>`;

describe("an email's line breaks in the editor", () => {
  it.each([
    ["Gmail's blank line", "<div>One</div><div><br></div><div>Two</div>", 1],
    ["one in a font", '<div>One</div><div><font size="2"><br></font></div><div>Two</div>', 1],
    ["a break between blocks", "<div>One</div><br><div>Two</div>", 1],
    ["two breaks between blocks", "<div>One</div><br><br><div>Two</div>", 2],
    ["a break before a block", "<div>One<br><div>Two</div></div>", 0],
    ["a break before white space", "<div>One<br>\n</div><div>Two</div>", 0],
    ["a break that ends a block", "<div>One<br></div><div>Two</div>", 0],
    ["a break after a link around a block", `${LINKED("One")}<br><div>Two</div>`, 1],
    ["a break before a link around a block", `<div>One<br>${LINKED("Two")}</div>`, 0],
    ["two that end a block", "<div>One<br><br></div><div>Two</div>", 1],
  ])("%s shows as many blank lines as in a mail app", (_name, html, blanks) => {
    // The editor draws a line per paragraph and one more per break.
    const lines = opened(html).match(/<\/p>|<br>/g)!.length;
    expect(lines - 2).toBe(blanks);
  });

  it("keeps breaks between lines, and HTML with none as written", () => {
    expect(withoutClosingBreaks("<p>One<br>Two</p>")).toBe("<p>One<br>Two</p>");
    expect(withoutClosingBreaks('<p>One<br><img src="cid:a"></p>')).toContain("<br><img");
    expect(withoutClosingBreaks("<p>One<br>&nbsp;</p>")).toBe("<p>One<br>&nbsp;</p>");
    expect(withoutClosingBreaks("<pre>One<br> </pre>")).toBe("<pre>One<br> </pre>");
    expect(withoutClosingBreaks("<P>One</P>")).toBe("<P>One</P>");
  });
});
