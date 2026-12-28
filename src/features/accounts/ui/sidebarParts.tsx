import type {
  Account,
  AccountFilter,
  AccountSyncState,
  Label,
  MailView,
} from "../../../platform/tauri/bindings";
import {
  AlertIcon,
  AllMailIcon,
  ArchiveIcon,
  ChevronIcon,
  DraftIcon,
  type IconProps,
  ImportantIcon,
  InboxIcon,
  SentIcon,
  SpamIcon,
  StarIcon,
  TrashIcon,
  MoreVerticalIcon,
  UnreadIcon,
  ReplyIcon,
  WaitingIcon,
} from "../../../shared/ui/icons";
import { anchorBelow, type MenuAnchor } from "../../../shared/ui/Menu";
import { labelSelection, sameSelection, type Selection } from "../../mailbox/model/views";
import { syncBadge, updateRequired } from "../model/accounts";
import { containsLabel, type LabelNode } from "../model/labelTree";
import { countText } from "../model/sidebar";

export type CountFor = (view: MailView, accounts: AccountFilter) => number;

/** What every sidebar layout gets. */
export type SidebarBodyProps = {
  accounts: Account[];
  labels: Label[];
  /** The unread count a row shows for a view (zero shows nothing). */
  countFor: CountFor;
  /** Views left out: To Reply and Waiting while they're empty. */
  isHidden: (view: MailView, accounts: AccountFilter) => boolean;
  syncStates: AccountSyncState[];
  selection: Selection;
  onSelect: (s: Selection) => void;
  /** Opens an account's menu: below its avatar, or at the pointer. */
  onAccountMenu: (account: Account, anchor: MenuAnchor) => void;
  /** Folds, by key; they reset on relaunch. */
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
  /** Right-click on a label: its Rename / Delete menu. */
  onLabelMenu?: (label: Label, at: MenuAnchor) => void;
  /** Shown after All accounts, before the first account (Saved searches). */
  afterUnified?: React.ReactNode;
  /** The accounts the Subscriptions view shows, when it's open. */
  subscriptions?: AccountFilter | null;
  /** Opens the Subscriptions view for these accounts (its sidebar rows). */
  onSubscriptions?: (filter: AccountFilter) => void;
};

export type Icon = (props: IconProps) => React.ReactNode;

export function viewIcon(view: MailView): Icon {
  switch (view.kind) {
    case "allMail":
      return AllMailIcon;
    case "archive":
      return ArchiveIcon;
    case "toReply":
      return ReplyIcon;
    case "waiting":
      return WaitingIcon;
    case "system":
      return {
        inbox: InboxIcon,
        unread: UnreadIcon,
        starred: StarIcon,
        important: ImportantIcon,
        sent: SentIcon,
        draft: DraftIcon,
        spam: SpamIcon,
        trash: TrashIcon,
      }[view.label];
    default:
      return InboxIcon;
  }
}

/**
 * A sidebar section. Its header is a row like the others (28px). The title
 * lines up with the view icons on the left; an `aside` (the account avatar)
 * ends 4px inside the right edge, so its hover circle and sync ring (which
 * reach beyond the picture) aren't clipped by the scrolling list.
 */
export function Section({
  title,
  children,
  aside,
  onContextMenu,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  aside?: React.ReactNode;
  /** Right-click on the header row. */
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  return (
    <div className="mt-2">
      <div
        onContextMenu={onContextMenu}
        className="mb-1 flex h-7 items-center gap-2 pr-1 pl-2 text-[11px] font-medium tracking-wide text-content/45"
      >
        <span className="flex min-w-0 items-center gap-2 truncate">{title}</span>
        {aside && <span className="ml-auto flex shrink-0">{aside}</span>}
      </div>
      {children}
    </div>
  );
}

/** Every sidebar row: a 16px icon slot, the name, then an unread count on the right. */
export function Row({
  title,
  selected,
  onClick,
  icon,
  depth = 0,
  expanded,
  hint,
  count = 0,
  onContextMenu,
  menu,
  badge,
}: {
  title: React.ReactNode;
  selected: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  depth?: number;
  /** For folds: whether it's open (sets aria-expanded). */
  expanded?: boolean;
  /** A collapsed fold that holds the current view gets a faint fill. */
  hint?: boolean;
  count?: number;
  onContextMenu?: (e: React.MouseEvent) => void;
  /**
   * A ⋮ button at the row's right that opens its menu (as right-click
   * does), shown while the pointer is on the row (or the keyboard is on
   * it), in place of the count for that moment, as Gmail does. A selected
   * row keeps its count until the pointer comes (owner, 2026-11-29).
   */
  menu?: { label: string; onOpen: (button: HTMLElement) => void };
  /** Small marks after the name (a saved search's account, or its cloud). */
  badge?: React.ReactNode;
}) {
  const shown = countText(count);
  // The ⋮ button showing hides the count under it. Keyboard focus only:
  // a click focuses the row on Windows, which mustn't hide the count.
  const hideUnderMenu = "group-hover:invisible group-has-focus-visible:invisible";
  const countClass = menu ? hideUnderMenu : "";
  return (
    <div
      className={`group relative flex h-7 w-full items-center rounded-md pr-1 transition-colors duration-[120ms] ${
        selected
          ? "bg-selection-strong text-content"
          : hint
            ? "bg-selection-subtle text-content/80"
            : "text-content/75 hover:bg-selection hover:text-content"
      }`}
    >
      <button
        type="button"
        onClick={onClick}
        onContextMenu={onContextMenu}
        aria-expanded={expanded}
        aria-current={selected ? "page" : undefined}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch pr-1 text-left"
        style={{ paddingLeft: 8 + depth * 16 }}
      >
        <span
          className={`flex w-4 shrink-0 justify-center ${selected ? "text-content" : "text-content/55"}`}
        >
          {icon}
        </span>
        <span className="truncate">{title}</span>
        {badge && (
          // Stays while the ⋮ shows, so its tooltip can be read: the
          // count's slot after it keeps the ⋮ clear of it.
          <span
            data-row-badge
            className="ml-auto flex shrink-0 items-center gap-1.5 text-content/40"
          >
            {badge}
          </span>
        )}
        {badge && menu ? (
          // Three digits wide, so the marks before it line up from row to
          // row whatever the count (only "999+" pushes them over).
          <span
            className={`ml-1.5 min-w-[3ch] shrink-0 text-right text-xs tabular-nums ${hideUnderMenu} ${
              selected ? "text-content/70" : "text-content/45"
            }`}
          >
            {shown}
          </span>
        ) : (
          shown && (
            <span
              className={`${badge ? "ml-1.5" : "ml-auto"} shrink-0 text-xs tabular-nums ${countClass} ${selected ? "text-content/70" : "text-content/45"}`}
            >
              {shown}
            </span>
          )
        )}
      </button>
      {menu && (
        <button
          type="button"
          aria-label={menu.label}
          aria-haspopup="menu"
          title={menu.label}
          onClick={(e) => menu.onOpen(e.currentTarget)}
          className="absolute right-1 flex h-5 w-5 items-center justify-center rounded text-content/60 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 hover:bg-selection-strong hover:text-content"
        >
          <MoreVerticalIcon size={14} />
        </button>
      )}
    </div>
  );
}

export function ViewItem({ icon: Icon, ...rest }: { icon: Icon } & Omit<RowProps, "icon">) {
  return <Row {...rest} icon={<Icon size={15} />} />;
}
type RowProps = Parameters<typeof Row>[0];

/** A fold's chevron, turning down when open. */
export function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronIcon
      size={13}
      className={`transition-transform duration-[160ms] ease-out ${open ? "rotate-90" : ""}`}
    />
  );
}

/** Height-animated container for a fold's rows. */
export function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-[180ms] ease-out ${
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      }`}
      inert={!open}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * The account's mark, as on list rows: a hollow ring in a softened account
 * colour, so it never reads as an unread dot.
 */
export function AccountRing({
  account,
  title = account.email,
}: {
  account: Pick<Account, "color" | "email">;
  /** Its tooltip: the address, unless a wrapper says more. */
  title?: string;
}) {
  return (
    <span
      className="h-2 w-2 shrink-0 rounded-full"
      style={{ border: `1.5px solid color-mix(in srgb, ${account.color} 75%, transparent)` }}
      title={title}
    />
  );
}

/**
 * A label's colour dot, only for labels given a colour in Gmail (the grey
 * dots on every other label were noise). No outline: the owner found it
 * unattractive, even though very dark Gmail colours fade on the glass.
 */
function LabelDot({ color }: { color: string | null }) {
  if (!color) return null;
  return <span className="h-2 w-2 rounded-full" style={{ background: color }} />;
}

/** An account's labels as rows, groups folding open. */
export function LabelRows({
  tree,
  depth = 0,
  foldPrefix,
  countFor,
  selection,
  onSelect,
  isOpen,
  toggle,
  onLabelMenu,
}: {
  tree: LabelNode[];
  depth?: number;
  /** Keeps fold keys apart between accounts. */
  foldPrefix: string;
  countFor: CountFor;
  selection: Selection;
  onSelect: (s: Selection) => void;
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
  /** A label's menu (Rename, Color, …): right-click, or its ⋮ button. */
  onLabelMenu?: (label: Label, at: MenuAnchor) => void;
}) {
  const menuFor = (label: Label | null) =>
    label && onLabelMenu
      ? (e: React.MouseEvent) => {
          e.preventDefault();
          onLabelMenu(label, { x: e.clientX, y: e.clientY });
        }
      : undefined;
  const buttonFor = (label: Label | null) =>
    label && onLabelMenu
      ? {
          label: `${label.name}: label options`,
          onOpen: (button: HTMLElement) => onLabelMenu(label, anchorBelow(button)),
        }
      : undefined;
  const selectedLabel = selection.view.kind === "userLabel" ? selection.view.labelId : null;
  const countOf = (label: Label | null) =>
    label ? countFor({ kind: "userLabel", labelId: label.id }, { kind: "all" }) : 0;
  const render = (node: LabelNode, d: number): React.ReactNode => {
    if (node.children.length === 0 && node.label) {
      const s = labelSelection(node.label);
      return (
        <Row
          key={node.key}
          title={node.name}
          depth={d}
          icon={<LabelDot color={node.label.colorBg} />}
          count={countOf(node.label)}
          selected={sameSelection(selection, s)}
          onClick={() => onSelect(s)}
          onContextMenu={menuFor(node.label)}
          menu={buttonFor(node.label)}
        />
      );
    }
    const key = `${foldPrefix}:label:${node.key}`;
    const groupOpen = isOpen(key);
    const own = node.label ? labelSelection(node.label) : null;
    return (
      <div key={node.key}>
        <Row
          title={node.name}
          depth={d}
          icon={<Chevron open={groupOpen} />}
          expanded={groupOpen}
          count={countOf(node.label)}
          selected={own !== null && sameSelection(selection, own)}
          hint={!groupOpen && selectedLabel !== null && containsLabel(node, selectedLabel)}
          onContextMenu={menuFor(node.label)}
          menu={buttonFor(node.label)}
          onClick={() => {
            // A group that is also a label opens its mail and the fold.
            if (own) onSelect(own);
            if (!own || !groupOpen) toggle(key);
          }}
        />
        <Fold open={groupOpen}>{node.children.map((c) => render(c, d + 1))}</Fold>
      </div>
    );
  };
  return <>{tree.map((node) => render(node, depth))}</>;
}

/**
 * Only problems you can act on get a line; syncing and retrying stay on
 * the avatar so the list never jumps. A sign-out has none: its red dot
 * and menu (Sign in again) and the top-right notice say it.
 */
export function AccountProblem({
  state,
  name,
}: {
  state: AccountSyncState | undefined;
  /** Named when the line isn't already under the account's own header. */
  name?: string;
}) {
  const badge = syncBadge(state);
  const update = !!state && updateRequired([state]);
  if (!update && (badge.tone !== "error" || state?.status === "authError")) return null;
  return (
    <div
      className={`flex items-start gap-1.5 px-2 pb-1 text-xs ${update ? "text-warn-ink" : "text-danger"}`}
    >
      <AlertIcon size={13} className="mt-px shrink-0" />
      {name && <span className="shrink-0">{name}:</span>}
      <span className="selectable">{badge.label}</span>
    </div>
  );
}
