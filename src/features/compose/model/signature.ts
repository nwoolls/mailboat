/**
 * A message's text and the signature at its end, apart: for Send again's
 * copy and a reopened draft, so the signature sits under the text as a new
 * message's does (shown apart, added when sending, left out of a
 * template). Found by Gmail's mark (`<div class="gmail_signature">`), which
 * the app and Gmail both send. Taken out only when nothing follows it
 * (quoted text after it, or text written after it, leaves it in the text,
 * as one inside a quote stays), with Gmail's "-- " line and the empty lines
 * just before it. A signature without the mark stays in the text.
 */
export function splitSignature(html: string): { html: string; signature: string } {
  const none = { html, signature: "" };
  if (!html.includes("gmail_signature")) return none;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  // Not one inside a quote, or in a table or a list, whose place a move
  // under the text would change (review).
  const sig = [...doc.body.querySelectorAll(".gmail_signature")].find(
    (el) =>
      !el.parentElement?.closest(".gmail_signature, .gmail_quote, blockquote, table, ul, ol, li"),
  );
  if (!sig || !nothingAfter(sig, doc.body)) return none;
  for (let before = sig.previousSibling; before && spacerOrPrefix(before);) {
    const next = before.previousSibling;
    before.remove();
    before = next;
  }
  // Its own direction, alignment or color stay with it, on a plain
  // wrapper: sending adds Gmail's mark around it again (review).
  const kept = [...sig.attributes].filter((a) => !["class", "data-smartmail"].includes(a.name));
  let signature = sig.innerHTML.trim();
  if (kept.length > 0) {
    const wrapper = doc.createElement("div");
    for (const a of kept) wrapper.setAttribute(a.name, a.value);
    wrapper.append(...sig.childNodes);
    signature = wrapper.outerHTML;
  }
  sig.remove();
  return { html: doc.body.innerHTML, signature };
}

/** Whether nothing shows after `el`, up to the end of `root`. */
function nothingAfter(el: Element, root: Element): boolean {
  for (let n: Element | null = el; n && n !== root; n = n.parentElement)
    for (let next = n.nextSibling; next; next = next.nextSibling) if (!spacer(next)) return false;
  return true;
}

/**
 * An empty line: a line break, white space, or a plain paragraph or
 * division of only those (one with a style or a class may show, as a
 * colored band does, so it's not one; review).
 */
function spacer(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return !node.textContent?.replace(/\u00a0/g, " ").trim();
  if (!(node instanceof Element)) return true;
  if (node.tagName === "BR") return true;
  const plain = [...node.attributes].every((a) => a.name === "dir");
  return ["P", "DIV"].includes(node.tagName) && plain && [...node.childNodes].every(spacer);
}

function spacerOrPrefix(node: Node): boolean {
  return spacer(node) || (node instanceof Element && node.matches(".gmail_signature_prefix"));
}
