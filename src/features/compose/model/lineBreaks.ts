/**
 * A line break that ends a block draws no line of its own in a browser or a
 * mail app: `<p>One<br></p>` is one line, and `<p><br></p>` is one empty
 * line. The editor draws a line for every break it holds, so the same HTML
 * is two lines there. These turn one into the other, each way.
 */

/** The editor's HTML with the breaks that end a paragraph kept as lines (#564). */
export function keepClosingBreaks(html: string): string {
  return html.replace(/<br>(?=(?:<\/[a-z][a-z0-9]*>)*<\/(?:p|h[1-6])>)/g, "<br><br>");
}

const BLOCK =
  /^(ADDRESS|ARTICLE|BLOCKQUOTE|BODY|CENTER|DD|DIV|DL|DT|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;
/** Blocks the editor keeps as a line even when they're empty. */
const LINE = /^(DD|DT|H[1-6]|LI|P|PRE|TD|TH)$/;

/** Nothing on the line: white space, a comment, or an inline element of only those. */
function blank(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) return !/[^ \t\r\n\f]/.test(node.nodeValue ?? "");
  if (!(node instanceof Element)) return true;
  if (BLOCK.test(node.tagName) || /^(BR|IMG)$/.test(node.tagName)) return false;
  return [...node.childNodes].every(blank);
}

/** Whether a block is what shows first (or last) in `node`, as in a link around one. */
function startsBlock(node: Node, side: "firstChild" | "lastChild"): boolean {
  if (!(node instanceof Element)) return false;
  if (BLOCK.test(node.tagName)) return true;
  const next = side === "firstChild" ? "nextSibling" : "previousSibling";
  let inner = node[side];
  while (inner && blank(inner)) inner = inner[next];
  return inner !== null && startsBlock(inner, side);
}

/** Whether the line `br` is on starts (or ends) right beside it. */
function atEdge(br: Element, side: "previousSibling" | "nextSibling"): boolean {
  for (let n: Node = br; ; n = n.parentNode!) {
    // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop -- only reads: `side` is one of two DOM properties
    for (let beside = n[side]; beside; beside = beside[side])
      if (!blank(beside))
        return startsBlock(beside, side === "nextSibling" ? "firstChild" : "lastChild");
    const parent = n.parentElement;
    if (!parent || BLOCK.test(parent.tagName)) return true;
  }
}

/**
 * An email's HTML for the editor: without the breaks that draw no line, and
 * with an empty paragraph for each empty line. Only for HTML from an email,
 * never the editor's own, where each break is a line. Preformatted text is
 * left alone: white space counts there, and the editor keeps it as text.
 */
export function withoutClosingBreaks(html: string): string {
  if (!/<br/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const closing = [...doc.body.querySelectorAll("br")].filter(
    (br) => !br.closest("pre") && atEdge(br, "nextSibling"),
  );
  for (const br of closing) {
    let block = br.parentElement;
    while (block && !BLOCK.test(block.tagName)) block = block.parentElement;
    // An empty line that nothing else would keep, as in `<div><br></div>`.
    if (atEdge(br, "previousSibling") && block && !LINE.test(block.tagName))
      br.replaceWith(doc.createElement("p"));
    else br.remove();
  }
  return doc.body.innerHTML;
}
