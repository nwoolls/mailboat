import { describe, expect, it } from "vitest";
import { splitSignature } from "./signature";

describe("splitSignature", () => {
  it("takes the signature from the end, with the empty line before it, as the app sends it", () => {
    expect(
      splitSignature(
        '<p>See you then.</p><div><br></div><div class="gmail_signature"><div>Jordan</div></div>',
      ),
    ).toEqual({ html: "<p>See you then.</p>", signature: "<div>Jordan</div>" });
  });

  it("takes Gmail's \"-- \" line too, inside the text's wrapper", () => {
    expect(
      splitSignature(
        '<div dir="ltr">Hi Sam<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature">Maya Chen<br>555-0142</div></div>',
      ),
    ).toEqual({
      html: '<div dir="ltr">Hi Sam</div>',
      // Its own direction stays with it.
      signature: '<div dir="ltr">Maya Chen<br>555-0142</div>',
    });
  });

  it("keeps what shows just before it: a rule, an empty bullet", () => {
    expect(splitSignature('<p>Hi</p><hr><div class="gmail_signature">J</div>').html).toBe(
      "<p>Hi</p><hr>",
    );
    expect(
      splitSignature('<p>Hi</p><ul><li><p></p></li></ul><div class="gmail_signature">J</div>').html,
    ).toBe("<p>Hi</p><ul><li><p></p></li></ul>");
  });

  it("leaves a signature in the text when something follows it", () => {
    const quoted =
      '<p>Yes</p><div class="gmail_signature">J</div><div class="gmail_quote"><blockquote>Earlier</blockquote></div>';
    expect(splitSignature(quoted)).toEqual({ html: quoted, signature: "" });
    const ps = '<p>Hi</p><div class="gmail_signature">J</div><p>P.S. Bring a coat</p>';
    expect(splitSignature(ps)).toEqual({ html: ps, signature: "" });
  });

  it("never takes one from inside a quote", () => {
    const html =
      '<p>Yes</p><blockquote><p>Earlier</p><div class="gmail_signature">M</div></blockquote>';
    expect(splitSignature(html)).toEqual({ html, signature: "" });
  });

  it("keeps the signature's own alignment and color, without Gmail's mark", () => {
    expect(
      splitSignature(
        '<p>Hi</p><div class="gmail_signature" data-smartmail="gmail_signature" style="text-align:right;color:#336">J</div>',
      ).signature,
    ).toBe('<div style="text-align:right;color:#336">J</div>');
  });

  it("leaves one in a table or a list, whose place a move would change", () => {
    const table =
      '<table><tr><td>Hi</td><td><div class="gmail_signature">J</div></td></tr></table>';
    expect(splitSignature(table)).toEqual({ html: table, signature: "" });
    const list = '<ul><li>Hi</li><li><div class="gmail_signature">J</div></li></ul>';
    expect(splitSignature(list)).toEqual({ html: list, signature: "" });
  });

  it("takes a styled line for something that shows, before or after it", () => {
    const band = '<div style="background:#fc0;height:8px"><br></div>';
    expect(splitSignature(`<p>Hi</p>${band}<div class="gmail_signature">J</div>`).html).toBe(
      `<p>Hi</p>${band}`,
    );
    const after = `<p>Hi</p><div class="gmail_signature">J</div>${band}`;
    expect(splitSignature(after)).toEqual({ html: after, signature: "" });
  });

  it("returns HTML without a signature exactly as it was", () => {
    for (const html of ["<p>Hi</p>", '<P title="gmail_signature">Hi</P>'])
      expect(splitSignature(html)).toEqual({ html, signature: "" });
  });
});
