import { describe, expect, it } from "vitest";
import { asEditorHtml } from "./RichEditor";

describe("the message editor's signature", () => {
  it("keeps Gmail's signature block as one, so it's still marked when saved or sent", () => {
    expect(
      asEditorHtml(
        '<p>See you then.</p><div><br></div><div class="gmail_signature"><div>Jordan</div></div>',
      ),
    ).toBe('<p>See you then.</p><p><br></p><div class="gmail_signature"><p>Jordan</p></div>');
  });

  it("leaves a plain div as text", () => {
    expect(asEditorHtml("<div>Jordan</div>")).toBe("<p>Jordan</p>");
  });
});
