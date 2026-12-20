import { Blockquote } from "@tiptap/extension-blockquote";
import { Image, type ImageOptions } from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { TextAlign } from "@tiptap/extension-text-align";
import { TextStyleKit } from "@tiptap/extension-text-style";
import {
  type Editor,
  EditorContent,
  mergeAttributes,
  generateJSON,
  getSchema,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import { DOMSerializer, type Fragment, Node as PMNode, type Schema } from "@tiptap/pm/model";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { StarterKit } from "@tiptap/starter-kit";
import { useEffect, useRef, useState } from "react";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { showToast } from "../../../shared/lib/toast";
import {
  IMAGE_SIZES,
  type ImageSize,
  imageWidth,
  isImageSize,
  isInlineDataImage,
  isInlineImage,
  readAsDataUrl,
} from "../model/inlineImages";
import { holdPlace, PendingImages, releasePlace } from "./pendingImages";
import type { ImageGate } from "./imageGate";
import { isDataAddress } from "../model/editorImages";
import { linkHref } from "../model/links";
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  BoldIcon,
  BulletListIcon,
  ClearFormattingIcon,
  type IconProps,
  ItalicIcon,
  LinkIcon,
  NumberedListIcon,
  QuoteIcon,
  TextColorIcon,
  UnderlineIcon,
} from "../../../shared/ui/icons";
import { FONTS, SIZES } from "../model/fonts";
import { TemplateFieldNode } from "../../templates/ui/fieldNode";
import { accelLabel, imeKey, primaryKey } from "../../../shared/lib/platform";

export type EditorChange = { html: string; text: string; edited: boolean };

/** How far the pointer may move during a press and still be a click. */
const CLICK_SLOP_PX = 4;

/**
 * A plain click's press, per editor, until its release. Kept by the view, not
 * in the handlers: focusing re-renders, and TipTap then installs fresh
 * handlers, often between the press and the release.
 */
const pressed = new WeakMap<EditorView, { x: number; y: number }>();

/**
 * Puts the cursor where a click put it, once the click has finished, when
 * the click is what focused the editor. ProseMirror (prosemirror-view
 * 1.42.6) checks 20 ms after it gets focus whether it has heard where the
 * click put the cursor, and if not, puts back the cursor it had before (the
 * start). On a busy page the browser's selection event comes later than
 * that, and the text typed next went in at the start (docs/ROADMAP.md →
 * 0.3.0 → Bugs). Only a plain click: a double click, a click with a key
 * held, or a press that moves more than `CLICK_SLOP_PX` at any point (a
 * drag, even one that comes back) keeps ProseMirror's own handling, and so
 * does a release that finds anything but a cursor (a range, a table's
 * cells, an image), since the race only ever leaves a cursor.
 */
export function clickCaretGuard() {
  return {
    mousedown(view: EditorView, event: MouseEvent) {
      const plain =
        event.button === 0 &&
        event.detail === 1 &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey;
      pressed.delete(view);
      if (!plain || view.hasFocus()) return false;
      const from = { x: event.clientX, y: event.clientY };
      pressed.set(view, from);
      // Watched on the window, so a drag that leaves the editor counts too.
      const win = view.dom.ownerDocument.defaultView ?? window;
      const move = (e: MouseEvent) => {
        if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > CLICK_SLOP_PX) {
          if (pressed.get(view) === from) pressed.delete(view);
          stop();
        }
      };
      // After the editor's own release (the window hears it last), whether
      // the release was in the editor or not.
      const stop = () => {
        win.removeEventListener("mousemove", move, true);
        win.removeEventListener("mouseup", released);
      };
      const released = () => {
        if (pressed.get(view) === from) pressed.delete(view);
        stop();
      };
      win.addEventListener("mousemove", move, true);
      win.addEventListener("mouseup", released);
      return false;
    },
    mouseup(view: EditorView, event: MouseEvent) {
      const from = pressed.get(view);
      pressed.delete(view);
      if (!from) return false;
      if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLOP_PX) return false;
      const { state } = view;
      if (!(state.selection instanceof TextSelection) || !state.selection.empty) return false;
      const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!at) return false;
      const pos = Math.min(at.pos, state.doc.content.size);
      if (state.selection.from === pos) return false;
      view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos))));
      return false;
    },
  };
}

/** Where a reopened draft's image keeps its address outside the editor's view. */
const GATED_SRC = "data-image-src";

/**
 * An image in the message. In the message editor (`images`) it may be a
 * `data:` image dropped or pasted in, which Rust sends as an inline part
 * (`compose::embedded`), with the size picked for it (`data-size`, kept
 * so a reopened draft still shows it). Elsewhere (signatures, vacation
 * replies, templates) only images hosted on the web, as Gmail's are.
 */
const MessageImage = Image.extend<ImageOptions & { gate: ImageGate | null }>({
  addOptions() {
    return { ...this.parent!(), gate: null };
  },
  // A reopened draft's images go through its gate (`imageGate.ts`): each
  // shows only once the gate says so, so a remote one the rule blocks is
  // never fetched. The image itself stays in the message as written, and
  // is sent with it; only what's on screen differs.
  addNodeView() {
    const gate = this.options.gate;
    if (!gate) return null;
    return ({ node: first, editor }) => gatedImageView(gate, first, editor);
  },
  // What's copied or dragged out gets each image's address back, so it
  // pastes as an image elsewhere. ProseMirror builds it in a document of
  // its own, which fetches nothing.
  addProseMirrorPlugins() {
    if (!this.options.gate) return [];
    return [new Plugin({ props: { clipboardSerializer: outgoingSerializer(this.editor.schema) } })];
  },
  // An embedded image only of a type that goes inline (what Rust sends);
  // another one (a pasted SVG, say) is left out here rather than shown
  // and then dropped on sending. Images on the web are kept as before.
  parseHTML() {
    return [
      {
        tag: this.options.allowBase64 ? "img[src]" : 'img[src]:not([src^="data:"])',
        getAttrs: (el) => {
          const src = el.getAttribute("src")?.trim() ?? "";
          return /^data:/i.test(src) && !isInlineDataImage(src) ? false : null;
        },
      },
      // Copied from a reopened draft (`renderHTML` below).
      {
        tag: `img[${GATED_SRC}]`,
        getAttrs: (el) => {
          const src = el.getAttribute(GATED_SRC)?.trim() ?? "";
          if (/^data:/i.test(src) && (!this.options.allowBase64 || !isInlineDataImage(src)))
            return false;
          return { src };
        },
      },
    ];
  },
  // In a reopened draft, the image as ProseMirror would draw it without
  // the node view below (TipTap takes node views away when the editor
  // leaves the page, and ProseMirror draws the message again without
  // them) carries its address where nothing fetches it. `htmlOf` puts it
  // back for the HTML that's saved and sent.
  renderHTML({ HTMLAttributes }) {
    const attrs = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes);
    if (!this.options.gate) return ["img", attrs];
    const { src, ...rest } = attrs as Record<string, unknown>;
    return ["img", { ...rest, [GATED_SRC]: src }];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      size: {
        default: null,
        parseHTML: (el) => {
          const size = el.getAttribute("data-size");
          return isImageSize(size) ? size : null;
        },
        renderHTML: (attrs) => (isImageSize(attrs.size) ? { "data-size": attrs.size } : {}),
      },
    };
  },
});

/** A size in pixels from an image's width or height, if it gives one. */
function px(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number.parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** An attribute's value as text, or null when it has none. */
function attrText(v: unknown): string | null {
  return v === null || v === undefined || v === "" ? null : String(v);
}

/** The dashed box in a hidden image's place: its size, an icon and a label. */
function placeholder(doc: Document, label: string, width: unknown, height: unknown): HTMLElement {
  const box = doc.createElement("span");
  box.className = "image-placeholder";
  const w = px(width);
  const h = px(height);
  if (w) box.style.width = `${w}px`;
  if (h) box.style.height = `${h}px`;
  const SVG = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  // A picture frame: the frame, the sun, the hill.
  for (const [tag, attrs] of [
    ["rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }],
    ["circle", { cx: "9", cy: "10", r: "2" }],
    ["path", { d: "M21 17l-5-5-9 8" }],
  ] as const) {
    const shape = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  const text = doc.createElement("span");
  text.className = "truncate";
  text.textContent = label;
  box.append(svg, text);
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", `${label} (image not loaded)`);
  return box;
}

/**
 * An image in a reopened draft: a holder whose content is the image only
 * once the gate allows it, a placeholder while it's hidden, or nothing
 * for a tracker. The `src` is set last, and only on a shown image.
 */
function gatedImageView(gate: ImageGate, first: PMNode, editor: Editor) {
  let node = first;
  const token = {};
  const dom = document.createElement("span");
  dom.className = "message-image";
  dom.contentEditable = "false";
  // A selected image shown or hidden by the gate, with no change to the
  // message: the size bar (which shows only for an image on screen) is
  // told, by a transaction that changes nothing.
  const changed = (wasShown: boolean) => {
    const shown = dom.firstElementChild instanceof HTMLImageElement;
    if (shown !== wasShown && dom.classList.contains("ProseMirror-selectednode"))
      queueMicrotask(() => {
        if (!editor.isDestroyed)
          editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
      });
  };
  const render = () => {
    const wasShown = dom.firstElementChild instanceof HTMLImageElement;
    draw();
    changed(wasShown);
  };
  const draw = () => {
    const { src, alt, title, width, height, size } = node.attrs as Record<string, unknown>;
    const view = gate.view(
      { src: String(src ?? ""), width: attrText(width), height: attrText(height) },
      attrText(alt),
      token,
    );
    if (view.kind !== "show") {
      dom.replaceChildren(
        ...(view.kind === "placeholder" ? [placeholder(document, view.label, width, height)] : []),
      );
      return;
    }
    const img =
      dom.firstElementChild instanceof HTMLImageElement
        ? dom.firstElementChild
        : document.createElement("img");
    for (const [name, value] of [
      ["alt", attrText(alt)],
      ["title", attrText(title)],
      ["width", attrText(width)],
      ["height", attrText(height)],
      ["data-size", isImageSize(size) ? size : null],
    ] as const) {
      if (value === null) img.removeAttribute(name);
      else img.setAttribute(name, value);
    }
    if (img.getAttribute("src") !== view.src) img.setAttribute("src", view.src);
    if (img.parentNode !== dom) dom.replaceChildren(img);
  };
  const unwatch = gate.watch(render, token);
  render();
  return {
    dom,
    update(next: PMNode) {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    selectNode() {
      dom.classList.add("ProseMirror-selectednode");
    },
    deselectNode() {
      dom.classList.remove("ProseMirror-selectednode");
    },
    // Its content is drawn here, not by ProseMirror.
    ignoreMutation: () => true,
    destroy: unwatch,
  };
}

/**
 * The message as it leaves the editor (saved, sent, copied): built like
 * the editor's own, with each held-back image's address back in `src`
 * (`renderHTML` above), but only in a document other than the page's.
 */
class OutgoingSerializer extends DOMSerializer {
  override serializeFragment(
    fragment: Fragment,
    options: { document?: Document } = {},
    target?: HTMLElement | DocumentFragment,
  ): HTMLElement | DocumentFragment {
    const dom = super.serializeFragment(fragment, options, target);
    if (options.document && options.document !== document)
      for (const img of dom.querySelectorAll(`img[${GATED_SRC}]`)) {
        img.setAttribute("src", img.getAttribute(GATED_SRC) ?? "");
        img.removeAttribute(GATED_SRC);
      }
    return dom;
  }
}

function outgoingSerializer(schema: Schema): OutgoingSerializer {
  const base = DOMSerializer.fromSchema(schema);
  return new OutgoingSerializer(base.nodes, base.marks);
}

/**
 * HTML for part of the message, built in a document of its own. TipTap's
 * `getHTML` builds it in the page's document, where an image starts
 * loading as soon as it's made, placed or not: a reopened draft's images
 * would be fetched on every change, whatever the editor shows.
 */
let inertDocument: Document | null = null;
function htmlOf(fragment: Fragment, schema: Schema): string {
  inertDocument ??= document.implementation.createHTMLDocument("");
  const container = inertDocument.createElement("div");
  container.appendChild(
    outgoingSerializer(schema).serializeFragment(fragment, { document: inertDocument }),
  );
  return container.innerHTML;
}

/**
 * Block quotes, on Gmail's Cmd+Shift+9. The editor's own Cmd+Shift+B is
 * Gmail's Bcc, which the composer takes (and Cmd+Shift+C for Cc).
 */
const QuoteBlock = Blockquote.extend({
  addKeyboardShortcuts() {
    const { "Mod-Shift-b": _bcc, ...rest } = this.parent?.() ?? {};
    return { ...rest, "Mod-Shift-9": () => this.editor.commands.toggleBlockquote() };
  },
});

/** What the message editor knows: Gmail's formatting, and the app's own pieces. */
function richExtensions(images: boolean, gate: ImageGate | null = null) {
  return [
    StarterKit.configure({
      link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      blockquote: false,
    }),
    QuoteBlock,
    TextStyleKit,
    // Signature images (hosted on the web, as Gmail's are). Without
    // this the editor dropped them and left their empty lines.
    MessageImage.configure({ inline: true, allowBase64: images, gate }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    // Tables the writing assistant writes (or pasted ones). Plain: no
    // column resizing, styled for sending by `emailHtml`.
    TableKit.configure({ table: { resizable: false } }),
    // A template's fields: where a template's values go, or a field
    // left to fill in in a message.
    TemplateFieldNode,
  ];
}

const RICH_EXTENSIONS = richExtensions(false);
const MESSAGE_EXTENSIONS = [...richExtensions(true), PendingImages];
const messageExtensions = (gate: ImageGate | null) =>
  gate ? [...richExtensions(true, gate), PendingImages] : MESSAGE_EXTENSIONS;

/**
 * The image on screen for the image node at `pos`: the node's own element,
 * or the one in a reopened draft's holder; null while it's a placeholder.
 */
function shownImage(editor: Editor, pos: number): HTMLImageElement | null {
  const dom = editor.view.nodeDOM(pos);
  if (dom instanceof HTMLImageElement) return dom;
  return dom instanceof HTMLElement ? dom.querySelector("img") : null;
}

/** Whether this editor takes images dropped or pasted in (the message editor). */
function takesImages(editor: Editor): boolean {
  const image = editor.extensionManager.extensions.find((e) => e.name === "image");
  return (image?.options as { allowBase64?: boolean } | undefined)?.allowBase64 === true;
}

/** An image's own width in pixels, read from its data. */
function naturalWidth(src: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.addEventListener("load", () => resolve(img.naturalWidth));
    img.addEventListener("error", () => resolve(0));
    img.src = src;
  });
}

/**
 * Puts images in the message where `pos` is (the cursor when absent), in
 * the order given. The place is kept from the moment of the drop or paste,
 * so editing while the images are read doesn't move them. Files that
 * aren't images that go inline are ignored; the caller attaches them.
 */
export async function insertImages(view: EditorView, files: File[], pos?: number): Promise<void> {
  const images = files.filter((f) => isInlineImage(f.type));
  if (images.length === 0) return;
  const ticket = holdPlace(
    view,
    Math.min(pos ?? view.state.selection.from, view.state.doc.content.size),
  );
  // Best fit, as Gmail starts them: no wider than the message.
  const messageWidth = view.dom.clientWidth;
  let read: { src: string; alt: string; width: number | null; size: ImageSize }[] | null = null;
  try {
    read = await Promise.all(
      images.map(async (f) => {
        const src = await readAsDataUrl(f);
        const natural = await naturalWidth(src);
        return {
          src,
          alt: f.name,
          width: natural > 0 && messageWidth > 0 ? imageWidth("fit", natural, messageWidth) : null,
          size: "fit" as const,
        };
      }),
    );
  } catch {
    showToast({ tone: "error", message: "An image couldn’t be read." });
  }
  // The message was minimized, popped out or closed while the image was
  // read: its editor (and the place held there) is gone.
  if (view.isDestroyed) {
    if (read)
      showToast({
        tone: "error",
        message: "An image wasn’t added because the message was closed. Drop it again.",
      });
    return;
  }
  const { at, tr } = releasePlace(view, ticket);
  const image = view.state.schema.nodes.image;
  if (read && image && at !== null) {
    tr.insert(
      Math.min(at, tr.doc.content.size),
      read.map((attrs) => image.create(attrs)),
    ).scrollIntoView();
  }
  view.dispatch(tr);
  // Back to the text, unless the keyboard has moved on meanwhile (to the
  // subject, say).
  const active = view.dom.ownerDocument.activeElement;
  if (!active || active === view.dom.ownerDocument.body || view.dom.contains(active)) view.focus();
}

function selectClickedImage(view: EditorView, event: MouseEvent): boolean {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !view.dom.contains(img)) return false;
  const pos = view.posAtDOM(img, 0);
  if (view.state.doc.nodeAt(pos)?.type.name !== "image") return false;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  return true;
}

/**
 * HTML as the message editor would write it, without showing it: what an
 * email (Save as template from a sent email) becomes once in the editor,
 * so it's stored as if it had been written there.
 */
export function asEditorHtml(html: string): string {
  const schema = getSchema(RICH_EXTENSIONS);
  return htmlOf(PMNode.fromJSON(schema, generateJSON(html, RICH_EXTENSIONS)).content, schema);
}

/**
 * The message text, with Gmail's formatting (TipTap). Reports its HTML
 * and plain text on load and on every change; `edited` is true only once
 * the user has changed something.
 */
export function useRichEditor(
  initialHtml: string,
  onChange: (c: EditorChange) => void,
  /** Pixels at the bottom of the scroll area the caret should stay out of. */
  options?: {
    keepClearBelow?: number;
    /** Images can be dropped or pasted in (the message editor only). */
    images?: boolean;
    /**
     * A key the editor's user handles (true: handled). Read once, when the
     * editor is made, so it should reach what it needs through refs.
     */
    onKey?: (view: EditorView, event: KeyboardEvent) => boolean;
    /**
     * A reopened draft's images go through this, so none is fetched before
     * the image rule allows it. Read once, when the editor is made.
     */
    imageGate?: ImageGate | null;
  },
) {
  const clear = options?.keepClearBelow ?? 0;
  const report = (editor: Editor, edited: boolean) =>
    onChange({
      html: editor.isEmpty ? "" : htmlOf(editor.state.doc.content, editor.schema),
      text: editor.getText({ blockSeparator: "\n\n" }),
      edited,
    });
  const withImages = options?.images ?? false;
  return useEditor({
    extensions: withImages ? messageExtensions(options?.imageGate ?? null) : RICH_EXTENSIONS,
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `compose-editor selectable py-3 leading-relaxed outline-none${withImages ? " message-images" : ""}`,
        "aria-label": "Message",
        role: "textbox",
        "aria-multiline": "true",
        // The page turns it off; a message's text is checked as typed.
        spellcheck: "true",
      },
      // ⌘↩ sends (the form handles it); the editor mustn't also insert a
      // line break, which is what it would otherwise do.
      // ProseMirror already skips an input method's keys itself; this
      // makes sure none reaches a key of ours (#381).
      handleKeyDown: (view, event) =>
        !imeKey(event) &&
        ((event.key === "Enter" && primaryKey(event)) || (options?.onKey?.(view, event) ?? false)),
      handleDOMEvents: {
        ...clickCaretGuard(),
        // A click on an image selects it, for its size bar. ProseMirror's
        // own handling didn't, in WebKit, once the editor had focus.
        ...(withImages && { click: selectClickedImage }),
      },
      // A pasted image (a screenshot, an image copied on its own) goes in
      // the body. Copied web content (HTML) pastes as it is.
      handlePaste: (view, event) => {
        // Only when the clipboard holds nothing but such images: text that
        // comes with them (and any other file) pastes as it always did.
        const data = event.clipboardData;
        if (!withImages || !data) return false;
        if (data.types.some((t) => t.startsWith("text/"))) return false;
        const images = [...data.files];
        if (images.length === 0 || !images.every((f) => isInlineImage(f.type))) return false;
        void insertImages(view, images, view.state.selection.from);
        return true;
      },
      ...(clear > 0 && {
        scrollThreshold: { top: 0, left: 0, right: 0, bottom: clear },
        scrollMargin: { top: 5, left: 5, right: 5, bottom: clear },
      }),
    },
    onCreate: ({ editor }) => report(editor, false),
    // Only real changes to the text count as editing.
    onUpdate: ({ editor, transaction }) => report(editor, transaction.docChanged),
  });
}

export function EditorBody({
  editor,
  className,
  style,
}: {
  editor: Editor | null;
  className?: string;
  style?: React.CSSProperties;
}) {
  return <EditorContent editor={editor} className={className} style={style} />;
}

/**
 * Gmail's formatting bar: font, size, bold/italic/underline, colour,
 * alignment, lists, quote, link, then `children` (Rewrite).
 */
export function FormatBar({
  editor,
  children,
}: {
  editor: Editor | null;
  children?: React.ReactNode;
}) {
  const [linking, setLinking] = useState<string | null>(null);
  // The keyboard is in an image's size bar, which keeps it open.
  const [imageBarFocused, setImageBarFocused] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            underline: e.isActive("underline"),
            bullet: e.isActive("bulletList"),
            ordered: e.isActive("orderedList"),
            quote: e.isActive("blockquote"),
            link: e.isActive("link"),
            href: (e.getAttributes("link").href as string | undefined) ?? "",
            focused: e.isFocused,
            center: e.isActive({ textAlign: "center" }),
            right: e.isActive({ textAlign: "right" }),
            font: (e.getAttributes("textStyle").fontFamily as string | undefined) ?? "",
            size: (e.getAttributes("textStyle").fontSize as string | undefined) ?? "",
            color: (e.getAttributes("textStyle").color as string | undefined) ?? "",
            // The image selected in the message (its position), for the size bar.
            image:
              e.state.selection instanceof NodeSelection &&
              e.state.selection.node.type.name === "image" &&
              takesImages(e) &&
              shownImage(e, e.state.selection.from) !== null
                ? e.state.selection.from
                : null,
          }
        : null,
  });
  // ⌘K starts a link, as in most editors.
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "k" && primaryKey(e)) {
        e.preventDefault();
        setLinking((editor.getAttributes("link").href as string | undefined) ?? "");
      }
    };
    dom.addEventListener("keydown", onKey);
    return () => dom.removeEventListener("keydown", onKey);
  }, [editor]);
  if (!editor || !state) return null;
  const chain = () => editor.chain().focus();
  const startLink = () => setLinking(state.href);
  const align = state.center ? "center" : state.right ? "right" : "left";
  const nextAlign = { left: "center", center: "right", right: "left" } as const;

  return (
    <div className="flex flex-col gap-1 px-3">
      <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Formatting">
        <select
          aria-label="Font"
          title="Font"
          value={state.font}
          onChange={(e) =>
            e.target.value
              ? chain().setFontFamily(e.target.value).run()
              : chain().unsetFontFamily().run()
          }
          className="h-7 w-24 rounded-md bg-transparent px-1 text-xs hover:bg-selection"
        >
          <option value="">Font</option>
          {FONTS.map(([label, family]) => (
            <option key={label} value={family} style={{ fontFamily: family }}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Size"
          title="Size"
          value={state.size}
          onChange={(e) =>
            e.target.value
              ? chain().setFontSize(e.target.value).run()
              : chain().unsetFontSize().run()
          }
          className="h-7 w-20 rounded-md bg-transparent px-1 text-xs hover:bg-selection"
        >
          {SIZES.map(([label, size]) => (
            <option key={label} value={size}>
              {label}
            </option>
          ))}
        </select>
        <Sep />
        <Btn
          icon={BoldIcon}
          label={`Bold (${accelLabel("Cmd+B")})`}
          on={state.bold}
          run={() => chain().toggleBold().run()}
        />
        <Btn
          icon={ItalicIcon}
          label={`Italic (${accelLabel("Cmd+I")})`}
          on={state.italic}
          run={() => chain().toggleItalic().run()}
        />
        <Btn
          icon={UnderlineIcon}
          label={`Underline (${accelLabel("Cmd+U")})`}
          on={state.underline}
          run={() => chain().toggleUnderline().run()}
        />
        <label
          title="Text color"
          className="relative flex h-7 w-7 items-center justify-center rounded-md text-content/70 hover:bg-selection"
        >
          <TextColorIcon size={15} />
          <span
            className="absolute right-1.5 bottom-1 left-1.5 h-0.5 rounded"
            style={{ background: state.color || "currentColor" }}
          />
          <input
            type="color"
            aria-label="Text color"
            value={state.color.startsWith("#") ? state.color : "#000000"}
            onChange={(e) => chain().setColor(e.target.value).run()}
            className="absolute inset-0 cursor-default opacity-0"
          />
        </label>
        <Sep />
        <Btn
          icon={
            align === "center"
              ? AlignCenterIcon
              : align === "right"
                ? AlignRightIcon
                : AlignLeftIcon
          }
          label={`Align: ${align} (click for ${nextAlign[align]})`}
          run={() => chain().setTextAlign(nextAlign[align]).run()}
        />
        <Btn
          icon={NumberedListIcon}
          label="Numbered list"
          on={state.ordered}
          run={() => chain().toggleOrderedList().run()}
        />
        <Btn
          icon={BulletListIcon}
          label="Bulleted list"
          on={state.bullet}
          run={() => chain().toggleBulletList().run()}
        />
        <Btn
          icon={QuoteIcon}
          label={`Quote (${accelLabel("Cmd+Shift+9")})`}
          on={state.quote}
          run={() => chain().toggleBlockquote().run()}
        />
        <Btn
          icon={LinkIcon}
          label={`Link (${accelLabel("Cmd+K")})`}
          on={state.link}
          run={startLink}
        />
        <Btn
          icon={ClearFormattingIcon}
          label="Remove formatting"
          run={() => chain().unsetAllMarks().clearNodes().run()}
        />
        {children && <Sep />}
        {children}
      </div>
      <LinkBubble
        editor={editor}
        editing={linking}
        inLink={state.link && state.focused}
        onEdit={setLinking}
      />
      {state.image !== null && (state.focused || imageBarFocused) && (
        <ImageBubble editor={editor} pos={state.image} onFocusIn={setImageBarFocused} />
      )}
    </div>
  );
}

function Sep() {
  return <span className="mx-1 h-4 w-px bg-stroke" />;
}

function Btn({
  icon: Icon,
  label,
  on,
  run,
}: {
  icon: (props: IconProps) => React.ReactNode;
  label: string;
  on?: boolean;
  run: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      // Keep the editor's selection while clicking.
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      className={`flex h-7 w-7 items-center justify-center rounded-md hover:bg-selection hover:text-content ${
        on ? "bg-selection-strong text-content" : "text-content/70"
      }`}
    >
      <Icon size={15} />
    </button>
  );
}

/**
 * The link popup, right under the text, as in Google Docs: an address
 * field while adding or editing a link (Return applies, Esc or a click
 * elsewhere cancels), and with the cursor in a link, its address with
 * Edit, Open and Remove. It sits in the top layer, so nothing clips it.
 */
function LinkBubble({
  editor,
  editing,
  inLink,
  onEdit,
}: {
  editor: Editor;
  /** The address being typed, or null when not editing. */
  editing: string | null;
  inLink: boolean;
  onEdit: (value: string | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isEditing = editing !== null;
  const open = isEditing || inLink;
  const { from, to } = editor.state.selection;

  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.showPopover();
    // Under the selection (its last line), kept inside the window.
    const start = editor.view.coordsAtPos(from);
    const end = editor.view.coordsAtPos(to);
    const left = Math.min(start.left, window.innerWidth - el.offsetWidth - 8);
    el.style.left = `${Math.max(8, left)}px`;
    el.style.top = `${end.bottom + 6}px`;
    return () => {
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [open, editor, from, to]);

  // While editing, a press anywhere else cancels.
  useEffect(() => {
    if (!isEditing) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) onEdit(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [isEditing, onEdit]);

  if (!open) return null;
  const href = (editor.getAttributes("link").href as string | undefined) ?? "";
  const apply = () => {
    const typed = editing?.trim() ?? "";
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!typed) chain.unsetLink().run();
    else if (editor.state.selection.empty && !inLink)
      chain
        .insertContent({
          type: "text",
          text: typed,
          marks: [{ type: "link", attrs: { href: linkHref(typed) } }],
        })
        .run();
    else chain.setLink({ href: linkHref(typed) }).run();
    onEdit(null);
  };

  return (
    <div
      ref={ref}
      // Viewing and editing differ in width: remount to measure again.
      key={isEditing ? "edit" : "view"}
      popover="manual"
      className="menu fixed m-0 flex items-center gap-1 rounded-lg p-1 text-[13px] text-content"
      // Keep the editor's selection when clicking the buttons.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
      }}
    >
      {editing !== null ? (
        <>
          <input
            autoFocus
            aria-label="Link address"
            placeholder="Paste or type a link"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={editing}
            onChange={(e) => onEdit(e.target.value)}
            onKeyDown={(e) => {
              if (imeKey(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
              } else if (e.key === "Escape") {
                // Cancel the link only, not minimise the card.
                e.preventDefault();
                e.stopPropagation();
                onEdit(null);
                editor.commands.focus();
              }
            }}
            className="h-7 w-64 rounded-md bg-selection px-2 outline-none"
          />
          <BubbleButton label="Apply" onClick={apply} />
        </>
      ) : (
        <>
          <span className="max-w-64 truncate px-2 text-accent" title={href}>
            {href}
          </span>
          <BubbleButton label="Edit" onClick={() => onEdit(href)} />
          <BubbleButton
            label="Open"
            onClick={() =>
              void unwrap(commands.linkOpen(href)).catch((e: Error) =>
                showToast({
                  tone: "error",
                  message: `Couldn’t open the link: ${e.message}`,
                }),
              )
            }
          />
          <BubbleButton
            label="Remove"
            onClick={() => editor.chain().focus().extendMarkRange("link").unsetLink().run()}
          />
        </>
      )}
    </div>
  );
}

/**
 * The bar under an image selected in the message: Gmail's three sizes,
 * and Remove. Tab from the image moves into it. Esc on the image puts the
 * cursor after it; Esc in the bar goes back to the image.
 */
/** The nearest box around `el` that scrolls, if any. */
function scrollingBox(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
}

function ImageBubble({
  editor,
  pos,
  onFocusIn,
}: {
  editor: Editor;
  pos: number;
  /** Whether the keyboard is in the bar (it stays open while it is). */
  onFocusIn: (inside: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const node = editor.state.doc.nodeAt(pos);
  const size: unknown = node?.attrs.size;

  const afterImage = () => {
    const { state } = editor;
    const at = Math.min(pos + 1, state.doc.content.size);
    editor.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(at))));
    editor.view.focus();
  };

  // Measured again when the image changes (a new size gives it a new
  // element), so the bar follows the one on screen.
  useEffect(() => {
    const el = ref.current;
    const img = node ? editor.view.nodeDOM(pos) : null;
    if (!el || !(img instanceof HTMLElement)) return;
    el.showPopover();
    // Kept inside the part of the message that scrolls, so it never
    // covers the fields above it or the buttons below: under the image,
    // or above it when there's no room below, or over the bottom of the
    // image's visible part when there's room for neither. Hidden while
    // the image is scrolled out of sight.
    const box = scrollingBox(editor.view.dom);
    const place = () => {
      const rect = img.getBoundingClientRect();
      const area = box?.getBoundingClientRect();
      const top0 = Math.max(0, area?.top ?? 0);
      const bottom0 = Math.min(window.innerHeight, area?.bottom ?? window.innerHeight);
      const left0 = Math.max(0, area?.left ?? 0);
      const right0 = Math.min(window.innerWidth, area?.right ?? window.innerWidth);
      const h = el.offsetHeight;
      const seen = rect.bottom > top0 && rect.top < bottom0;
      el.style.visibility = seen ? "" : "hidden";
      if (!seen) return;
      const below = rect.bottom + 8;
      const above = rect.top - 8 - h;
      const top =
        below + h <= bottom0 - 8
          ? below
          : above >= top0 + 8
            ? above
            : Math.max(top0 + 8, Math.min(rect.bottom, bottom0) - 8 - h);
      const left = Math.min(rect.left, right0 - el.offsetWidth - 8);
      el.style.left = `${Math.max(left0 + 8, left)}px`;
      el.style.top = `${top}px`;
    };
    place();
    const resized = new ResizeObserver(place);
    resized.observe(img);
    document.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      resized.disconnect();
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [editor, pos, node]);

  // Tab moves into the bar; Esc leaves the image (not the message).
  useEffect(() => {
    const dom = editor.view.dom;
    const onKey = (e: KeyboardEvent) => {
      if (imeKey(e)) return;
      if (e.key === "Tab" && !e.shiftKey) {
        const first = ref.current?.querySelector("button");
        if (!first) return;
        e.preventDefault();
        e.stopPropagation();
        first.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        afterImage();
      }
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  });

  const resize = async (to: ImageSize) => {
    const img = shownImage(editor, pos);
    const src: unknown = node?.attrs.src;
    if (!node || typeof src !== "string") return;
    // Measured from the image on screen; read afresh only when it's carried
    // in the message (never fetched from the web for this).
    const natural =
      img && img.naturalWidth > 0
        ? img.naturalWidth
        : isDataAddress(src)
          ? await naturalWidth(src)
          : 0;
    if (natural <= 0 || editor.isDestroyed) return;
    const current = editor.state.doc.nodeAt(pos);
    if (current?.type.name !== "image" || current.attrs.src !== src) return;
    const next = imageWidth(to, natural, editor.view.dom.clientWidth);
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, {
      ...current.attrs,
      width: next,
      size: to,
    });
    editor.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
    editor.view.focus();
  };

  return (
    <div
      ref={ref}
      popover="manual"
      role="toolbar"
      aria-label="Image size"
      className="menu fixed m-0 flex items-center gap-1 rounded-lg p-1 text-[13px] text-content"
      // Keep the image selected when clicking the buttons.
      onMouseDown={(e) => e.preventDefault()}
      onFocus={() => onFocusIn(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFocusIn(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !imeKey(e)) {
          e.preventDefault();
          e.stopPropagation();
          editor.view.focus();
        }
      }}
    >
      {IMAGE_SIZES.map((s) => (
        <BubbleButton
          key={s.size}
          label={s.label}
          active={size === s.size}
          onClick={() => void resize(s.size)}
        />
      ))}
      <span aria-hidden className="mx-1 h-4 w-px bg-stroke" />
      <BubbleButton
        label="Remove"
        onClick={() => {
          editor
            .chain()
            .focus()
            .deleteRange({ from: pos, to: pos + 1 })
            .run();
        }}
      />
    </div>
  );
}

function BubbleButton({
  label,
  onClick,
  active,
}: {
  label: string;
  onClick: () => void;
  /** A choice that's on (an image's size). */
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="h-7 shrink-0 rounded-md px-2 text-content/75 hover:bg-selection hover:text-content aria-pressed:bg-accent/15 aria-pressed:text-accent"
    >
      {label}
    </button>
  );
}
