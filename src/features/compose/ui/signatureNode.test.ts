import { Editor } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { withoutSignature } from "../../templates/model/fields";
import { asEditorHtml, RICH_EXTENSIONS } from "./RichEditor";

/** As Gmail sends a signature: a "-- " line, then the block, in the text's wrapper. */
const GMAIL =
  '<div dir="ltr">Hi Sam<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature"><div dir="ltr">Maya Chen</div></div></div>';

function editorWith(html: string) {
  const element = document.createElement("div");
  document.body.append(element);
  return new Editor({ element, extensions: RICH_EXTENSIONS, content: html });
}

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

  it('keeps Gmail\'s "-- " line marked, so a template leaves it out with the signature', () => {
    const html = asEditorHtml(GMAIL);
    expect(html).toContain('<span class="gmail_signature_prefix">-- </span>');
    expect(withoutSignature(html)).toBe("<p>Hi Sam<br></p>");
  });

  it("adds no empty line under a signature that ends the text", () => {
    const editor = editorWith('<p>Hi</p><div class="gmail_signature"><p>Jordan</p></div>');
    const before = editor.getHTML();
    // Any transaction (focusing sends one) gives the trailing line its chance.
    editor.view.dispatch(editor.state.tr.setMeta("focus", true));
    expect(editor.getHTML()).toBe(before);
    editor.destroy();
  });

  it("moves an empty last line out of the signature on Return, for text after it", () => {
    const editor = editorWith('<p>Hi</p><div class="gmail_signature"><p>Jordan</p></div>');
    editor.commands.focus("end");
    const enter = () =>
      editor.view.someProp("handleKeyDown", (f) =>
        f(editor.view, new KeyboardEvent("keydown", { key: "Enter", keyCode: 13 })),
      );
    expect(enter()).toBe(true);
    expect(enter()).toBe(true);
    editor.commands.insertContent("P.S.");
    expect(editor.getHTML()).toBe(
      '<p>Hi</p><div class="gmail_signature"><p>Jordan</p></div><p>P.S.</p>',
    );
    expect(withoutSignature(editor.getHTML())).toBe("<p>Hi</p><p>P.S.</p>");
    editor.destroy();
  });
});
