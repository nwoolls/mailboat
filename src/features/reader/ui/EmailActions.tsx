import {
  ForwardIcon,
  type IconProps,
  MoreIcon,
  PrintIcon,
  ReplyAllIcon,
  ReplyIcon,
  SourceIcon,
  TranslateIcon,
} from "../../../shared/ui/icons";
import { Menu, type MenuAnchor, MenuItem, MenuSeparator } from "../../../shared/ui/Menu";
import {
  EMAIL_BUTTONS,
  EMAIL_MENU,
  type EmailAction,
  emailActionTitle,
} from "../model/emailActions";

/** Each action's icon, in the menu, its buttons and ⌘K. */
export const EMAIL_ACTION_ICONS: Record<EmailAction, (props: IconProps) => React.ReactNode> = {
  reply: ReplyIcon,
  replyAll: ReplyAllIcon,
  forward: ForwardIcon,
  print: PrintIcon,
  translate: TranslateIcon,
  original: SourceIcon,
};

/** Marks the ⋯ button, so a test (or a key) can find an email's menu. */
export const EMAIL_MORE_ATTR = "data-email-more";

const BUTTON =
  "flex h-7 w-7 items-center justify-center rounded-md text-content/55 hover:bg-selection hover:text-content aria-expanded:bg-selection aria-expanded:text-content";

/**
 * Reply, Reply all, Forward and ⋯ for one email, shown in place of its
 * date while its header is hovered (or the keyboard is in it, or its menu
 * is open). Not a part of the header's own button, which a button can't
 * hold; the header makes room for them only while they show, so its
 * snippet keeps its full width the rest of the time (owner, 2026-12-05).
 */
export function EmailButtons({
  sender,
  menuOpen,
  onAction,
  onMore,
  className,
}: {
  /** Whose email, for screen readers ("Reply to Maya Chen"). */
  sender: string;
  menuOpen: boolean;
  onAction: (action: EmailAction) => void;
  onMore: (button: HTMLElement) => void;
  className: string;
}) {
  return (
    <div className={`items-center gap-0.5 ${className}`}>
      {EMAIL_BUTTONS.map((id) => {
        const Icon = EMAIL_ACTION_ICONS[id];
        const title = emailActionTitle(id);
        return (
          <button
            key={id}
            type="button"
            className={BUTTON}
            title={title}
            aria-label={`${title}: ${sender}’s email`}
            onClick={() => onAction(id)}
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
  onAction,
  onClose,
}: {
  anchor: MenuAnchor;
  /** The ⋯ that opened it, if one did (not a right-click). */
  trigger?: Element | null;
  onAction: (action: EmailAction) => void;
  onClose: () => void;
}) {
  return (
    <Menu
      anchor={anchor}
      trigger={trigger}
      onClose={onClose}
      label="This email"
      kind="email-actions"
    >
      {EMAIL_MENU.map((a, i) =>
        a === null ? (
          // Each separator is known by the action after it.
          <MenuSeparator key={`before-${EMAIL_MENU[i + 1]?.id}`} />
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
