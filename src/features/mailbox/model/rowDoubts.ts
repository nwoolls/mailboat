import type { ThreadId } from "../../../platform/tauri/bindings";
import type { EmailChange } from "../../reader/model/emailChanges";
import type { ThreadAction } from "./threadActions";

type ChangeKind = ThreadAction["kind"] | EmailChange["kind"];

/**
 * The part of a conversation a change shows in: where it is (Inbox,
 * archive, Trash, Spam, muted), or its unread mark, star or labels. A
 * change to one says nothing about the others.
 */
function partOf(kind: ChangeKind): "read" | "star" | "labels" | "place" {
  return kind === "read" || kind === "star" || kind === "labels" ? kind : "place";
}

type Doubt = { ids: ReadonlySet<ThreadId>; kind: ChangeKind };

/**
 * Which conversations' rows may show something Gmail doesn't have, so what
 * a row says before an action can't tell Undo what to put back. A row shows
 * a change at once, and Gmail may yet refuse it. One it refused, or that an
 * early Undo took back, can stay on the row until the lists are read again,
 * which waits for every account's changes (`readAgainWhenIdle`).
 */
export class RowDoubts {
  private underWay = new Map<object, Doubt>();
  private wrong: Doubt[] = [];

  /** A change starts showing on these rows. `change` names it to `settled`. */
  started(change: object, ids: readonly ThreadId[], kind: ChangeKind) {
    this.underWay.set(change, { ids: new Set(ids), kind });
  }

  /** It's done; `wrong` are the rows that may still show what isn't so. */
  settled(change: object, wrong: readonly ThreadId[]) {
    const was = this.underWay.get(change);
    this.underWay.delete(change);
    if (was && wrong.length > 0) this.wrong.push({ ids: new Set(wrong), kind: was.kind });
  }

  /** The lists are read again, with no change waiting in the queue. */
  readAgain() {
    this.wrong = [];
  }

  /** Whether the row can't be trusted on what an action of `kind` changes. */
  about(id: ThreadId, kind: ChangeKind): boolean {
    const part = partOf(kind);
    return [...this.underWay.values(), ...this.wrong].some(
      (d) => d.ids.has(id) && partOf(d.kind) === part,
    );
  }
}

/** The one record, kept by the hooks that send mail changes. */
export const rowDoubts = new RowDoubts();
