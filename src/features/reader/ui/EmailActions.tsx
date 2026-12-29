import type { Unsubscribe } from "../../../platform/tauri/bindings";
import {
  CalendarIcon,
  ForwardIcon,
  type IconProps,
  LabelIcon,
  MarkUnreadIcon,
  MoreIcon,
  MoveToInboxIcon,
  PrintIcon,
  ReactIcon,
  ReplyAllIcon,
  ReplyIcon,
  SourceIcon,
  TaskIcon,
  TranslateIcon,
  TrashIcon,
  UnsubscribeIcon,
} from "../../../shared/ui/icons";
import { Menu, type MenuAnchor, MenuItem, MenuSeparator } from "../../../shared/ui/Menu";
import { useAppSettings } from "../../../shared/lib/queries";
import {
  EMAIL_BUTTONS,
  EMAIL_MENU,
  type EmailAction,
  emailActionApplies,
  emailActionTitle,
} from "../model/emailActions";

/** Each action's icon, in the menu, its buttons and ⌘K. */
export const EMAIL_ACTION_ICONS: Record<EmailAction, (props: IconProps) => React.ReactNode> = {
  react: ReactIcon,
  reply: ReplyIcon,
  replyAll: ReplyAllIcon,
  forward: ForwardIcon,
  task: TaskIcon,
  event: CalendarIcon,
  print: PrintIcon,
  translate: TranslateIcon,
  original: SourceIcon,
  unsubscribe: UnsubscribeIcon,
  unreadFromHere: MarkUnreadIcon,
  label: LabelIcon,
  delete: TrashIcon,
  toInbox: MoveToInboxIcon,
};

/** Marks the ⋯ button, so a test (or a key) can find an email's menu. */
export const EMAIL_MORE_ATTR = "data-email-more";
/** Marks its React button, which the emojis open under. */
export const EMAIL_REACT_ATTR = "data-email-react";

const BUTTON =
  "flex h-7 w-7 items-center justify-center rounded-md text-content/55 hover:bg-selection hover:text-content aria-expanded:bg-selection aria-expanded:text-content";

/**
 * React, Reply, Reply all, Forward and ⋯ for one email, shown in place of its
 * date while its header is hovered (or the keyboard is in it, or its menu
 * is open). Not a part of the header's own button, which a button can't
 * hold; the header makes room for them only while they show, so its
 * snippet keeps its full width the rest of the time (owner, 2026-12-05).
 * They cross-fade with the date, after a short wait on hover (owner,
 * 2026-12-06); the CSS is `.email-head` in index.css.
 */
export function EmailButtons({
  sender,
  menuOpen,
  canReact,
  reactOpen,
  onAction,
  onReact,
  onMore,
  className,
}: {
  /** Whose email, for screen readers ("Reply to Maya Chen"). */
  sender: string;
  menuOpen: boolean;
  canReact: boolean;
  /** Its emojis are open. */
  reactOpen: boolean;
  onAction: (action: EmailAction) => void;
  onReact: (button: HTMLElement) => void;
  onMore: (button: HTMLElement) => void;
  className: string;
}) {
  return (
    <div className={`items-center gap-0.5 ${className}`}>
      {EMAIL_BUTTONS.filter((id) => id !== "react" || canReact).map((id) => {
        const Icon = EMAIL_ACTION_ICONS[id];
        const title = emailActionTitle(id).replace("…", "");
        const opens = id === "react";
        return (
          <button
            key={id}
            type="button"
            className={BUTTON}
            title={title}
            aria-label={`${title}: ${sender}’s email`}
            {...(opens && {
              [EMAIL_REACT_ATTR]: "",
              "aria-haspopup": "dialog" as const,
              "aria-expanded": reactOpen,
            })}
            onClick={(e) => (opens ? onReact(e.currentTarget) : onAction(id))}
          >
            <Icon size={16} />
          </button>
        );
      })}
      <button
        type="button"
        className={BUTTON}
        title="More actions for this email"
        aria-label={`More actions for ${sender}’s email`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        {...{ [EMAIL_MORE_ATTR]: "" }}
        onClick={(e) => onMore(e.currentTarget)}
      >
        <MoreIcon size={16} />
      </button>
    </div>
  );
}

/** One email's menu: its ⋯, or a right-click on its header. */
export function EmailMenu({
  anchor,
  trigger,
  email,
  onAction,
  onClose,
}: {
  anchor: MenuAnchor;
  /** The ⋯ that opened it, if one did (not a right-click). */
  trigger?: Element | null;
  /** What decides which actions apply (`emailActionApplies`). */
  email: { trashed: boolean; unsubscribe: Unsubscribe; canReact: boolean };
  onAction: (action: EmailAction) => void;
  onClose: () => void;
}) {
  const tasks = useAppSettings().data?.taskApp != null;
  // A separator only between two groups that both still have an item.
  const items = EMAIL_MENU.filter(
    (a) => a === null || emailActionApplies(a.id, email, tasks),
  ).filter((a, i, all) => a !== null || (i > 0 && all[i - 1] !== null && i < all.length - 1));
  return (
    <Menu
      anchor={anchor}
      trigger={trigger}
      onClose={onClose}
      label="This email"
      kind="email-actions"
    >
      {items.map((a, i) =>
        a === null ? (
          // Each separator is known by the action after it.
          <MenuSeparator key={`before-${items[i + 1]?.id}`} />
        ) : (
          <MenuItem
            key={a.id}
            icon={EMAIL_ACTION_ICONS[a.id]}
            onSelect={() => {
              onClose();
              onAction(a.id);
            }}
          >
            {a.title}
          </MenuItem>
        ),
      )}
    </Menu>
  );
}
