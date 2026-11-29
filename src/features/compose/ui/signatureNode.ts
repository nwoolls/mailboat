import { Node } from "@tiptap/react";

/**
 * A signature that is part of the text (Send again's copy, a reopened
 * draft): Gmail's `<div class="gmail_signature">` block, kept as it is so
 * the sent email still marks it and Save as template can leave it out.
 * Without this the editor turned it into plain paragraphs. It looks like
 * the rest of the text and is edited the same way.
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
