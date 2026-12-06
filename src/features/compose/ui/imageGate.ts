import {
  commands,
  type EditorImage,
  type EditorImageQuery,
  type ImageRule,
} from "../../../platform/tauri/bindings";
import {
  allowsImages,
  countImages,
  imageView,
  isDataAddress,
  type ImageCounts,
  type ImageView,
} from "../model/editorImages";

type Shown = { kind: EditorImage | undefined; view: ImageView };

const NO_COUNTS: ImageCounts = { hidden: 0, shown: 0, trackers: 0 };

/**
 * Decides what each image in a reopened draft's editor shows: the editor
 * parses the draft itself, so its image node view asks this before it
 * puts any address on screen. Rust sorts each address as the browser
 * decoded it (`editor_images`: embedded, remote, tracker, local), and the
 * rule of the email the draft answers or forwards (`draft_image_rule`) says
 * whether remote ones load. Until both are known, nothing is fetched.
 */
export class ImageGate {
  private rule: ImageRule | null = null;
  private here = false;
  /** The rule is being read again: nothing is newly shown meanwhile. */
  private holding = false;
  private readonly kinds = new Map<string, EditorImage>();
  private readonly waiting = new Map<string, EditorImageQuery>();
  /** Asked about, no answer yet: not asked again meanwhile. */
  private readonly asked = new Set<string>();
  /**
   * Rust couldn't sort these: they stay placeholders while the draft is
   * open, and aren't asked again (each re-render would ask once more).
   */
  private readonly failed = new Set<string>();
  private asking = false;
  /** Node views, re-rendered when the rule or a sorted address arrives. */
  private readonly views = new Set<() => void>();
  /** What each node view shows now, for the counts. */
  private readonly shown = new Map<object, Shown>();
  private counts: ImageCounts = NO_COUNTS;
  private readonly countListeners = new Set<() => void>();

  /** Whether remote images load; undefined until the rule is known. */
  get allows(): boolean | undefined {
    if (!this.rule) return undefined;
    return this.shownHere || allowsImages(this.rule.policy);
  }

  /**
   * Show here lifts only the hold on a draft whose email wasn't found
   * (`blockedUntilShown`): once a rule about that email arrives (it
   * synced, in Spam say), that rule decides, and Show here is undone.
   */
  get shownHere(): boolean {
    return this.here && this.rule?.policy === "blockedUntilShown";
  }

  setRule(rule: ImageRule) {
    if (rule.policy !== "blockedUntilShown") this.here = false;
    this.rule = rule;
    this.holding = false;
    this.refresh();
  }

  /**
   * The rule may have changed and is being read again: until it arrives
   * (`setRule`), images already on screen stay, and no other remote image
   * is shown under the old rule.
   */
  hold() {
    this.holding = true;
  }

  /** "Show here": this draft's remote images load until it closes. */
  showHere() {
    this.here = true;
    this.refresh();
  }

  /** What a node view shows for this image now (asking Rust if it must). */
  view(image: EditorImageQuery, alt: string | null, token: object): ImageView {
    const kind = isDataAddress(image.src) ? ({ kind: "embedded" } as const) : this.kind(image);
    const before = this.shown.get(token)?.view;
    const stays = before?.kind === "show" && kind?.kind === "remote" && before.src === kind.url;
    const allows = this.holding && !stays ? false : this.allows;
    const view = imageView(image.src, alt, kind, allows);
    this.shown.set(token, { kind, view });
    this.recount();
    return view;
  }

  /** A node view's re-render, called when anything it depends on arrives. */
  watch(render: () => void, token: object): () => void {
    this.views.add(render);
    return () => {
      this.views.delete(render);
      this.shown.delete(token);
      this.recount();
    };
  }

  /** For `useSyncExternalStore`: the counts behind the draft's notice. */
  subscribe = (listener: () => void) => {
    this.countListeners.add(listener);
    return () => this.countListeners.delete(listener);
  };

  getCounts = () => this.counts;

  private kind(image: EditorImageQuery): EditorImage | undefined {
    const key = JSON.stringify([image.src, image.width, image.height]);
    const known = this.kinds.get(key);
    if (known) return known;
    if (this.failed.has(key) || this.asked.has(key)) return undefined;
    this.waiting.set(key, image);
    if (!this.asking) {
      this.asking = true;
      // Every image the editor renders in one go is asked about at once.
      queueMicrotask(() => void this.ask());
    }
    return undefined;
  }

  private async ask() {
    const batch = [...this.waiting];
    this.waiting.clear();
    for (const [key] of batch) this.asked.add(key);
    let kinds: EditorImage[] = [];
    try {
      kinds = await commands.editorImages(batch.map(([, image]) => image));
    } catch {
      // Below: unsorted images stay placeholders; nothing loads on a guess.
    } finally {
      this.asking = false;
    }
    batch.forEach(([key], i) => {
      this.asked.delete(key);
      const kind = kinds[i];
      if (kind) this.kinds.set(key, kind);
      else this.failed.add(key);
    });
    if (this.waiting.size > 0) {
      this.asking = true;
      queueMicrotask(() => void this.ask());
    }
    this.refresh();
  }

  private refresh() {
    for (const render of this.views) render();
  }

  private recount() {
    const next = countImages(this.shown.values());
    const same =
      next.hidden === this.counts.hidden &&
      next.shown === this.counts.shown &&
      next.trackers === this.counts.trackers;
    if (same) return;
    this.counts = next;
    for (const listener of this.countListeners) listener();
  }
}
