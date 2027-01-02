import {
  AiIcon,
  ForwardIcon,
  type IconProps,
  ReplyAllIcon,
  ReplyIcon,
} from "../../../shared/ui/icons";
import { useStuck } from "../../../shared/ui/useStuck";
import type { ReplyCommandId } from "../../commands/model/commands";

/** The foot of a conversation nobody is writing a reply in. */
export function ReplyButtons({
  several,
  ai,
  onStart,
}: {
  /** Reply all only when there's someone else to include (`hasSeveral`). */
  several: boolean;
  /** The writing provider (Settings → AI) is ready. */
  ai: boolean;
  onStart: (id: ReplyCommandId) => void;
}) {
  return (
    <PinnedFoot className="flex gap-2 px-1 py-2.5">
      <ReplyButton icon={ReplyIcon} label="Reply" shortcut="r" onClick={() => onStart("reply")} />
      {several && (
        <ReplyButton
          icon={ReplyAllIcon}
          label="Reply all"
          shortcut="a"
          onClick={() => onStart("replyAll")}
        />
      )}
      <ReplyButton
        icon={ForwardIcon}
        label="Forward"
        shortcut="f"
        onClick={() => onStart("forward")}
      />
      {ai && (
        // A plain Reply with the writing assistant open (its kind menu
        // turns it into Reply all), so nobody extra is emailed by default.
        <ReplyButton icon={AiIcon} label="Reply with AI" onClick={() => onStart("replyAi")} />
      )}
    </PinnedFoot>
  );
}

/**
 * Stays at the bottom of the reader while the email scrolls under it, so
 * Reply and Forward are always at hand (see `.reader-foot`). Its padding
 * is the same above and below, so the buttons sit in the middle of the
 * bar when it's pinned (owner report: 16px below, 12px above looked off).
 */
export function PinnedFoot({
  className,
  children,
}: {
  className: string;
  children: React.ReactNode;
}) {
  const [marker, stuck] = useStuck();
  return (
    <>
      <div className={`reader-foot ${className}`} data-stuck={stuck || undefined}>
        {children}
      </div>
      <div ref={marker} aria-hidden className="h-px" />
    </>
  );
}

function ReplyButton({
  icon: Icon,
  label,
  shortcut,
  onClick,
}: {
  icon: (props: IconProps) => React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      onClick={onClick}
      className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-content/75 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
    >
      <Icon size={15} />
      {label}
    </button>
  );
}
