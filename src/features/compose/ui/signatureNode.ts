import { Mark, Node } from "@tiptap/react";

/**
 * A signature that is part of the text (Send again's copy, a reopened
 * draft): Gmail's `<div class="gmail_signature">` block, kept as it is so
 * the sent email still marks it and Save as template can leave it out.
 * Without this the editor turned it into plain paragraphs. It looks like
 * the rest of the text and is edited the same way: Return on its empty
 * last line moves that line out, after the signature (the editor's own
 * rule for any block), so text written after it isn't part of it.
 */
export const SignatureNode = Node.create({
  name: "signature",
  group: "block",
  content: "block+",
  defining: true,

  parseHTML() {
    return [{ tag: "div.gmail_signature" }];
  },

  renderHTML() {
    return ["div", { class: "gmail_signature" }, 0];
  },
});

/**
 * Gmail's "-- " line above a signature (`<span class="gmail_signature_prefix">`),
 * kept marked like the signature, so Save as template can leave it out too.
 * Text typed beside it isn't part of it.
 */
export const SignaturePrefixMark = Mark.create({
  name: "signaturePrefix",
  inclusive: false,

  parseHTML() {
    return [{ tag: "span.gmail_signature_prefix", priority: 1000 }];
  },

  renderHTML() {
    return ["span", { class: "gmail_signature_prefix" }, 0];
  },
});
