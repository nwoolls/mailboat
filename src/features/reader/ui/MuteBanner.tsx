import { APP_NAME } from "../../../shared/lib/brand";
import { MutedIcon } from "../../../shared/ui/icons";

/**
 * Above a muted conversation (`mail_core::mute`): what Mute does, and that
 * it works only while the app runs, which a row's bell can't say. Unmute
 * takes the label off and leaves the conversation where it is.
 */
export function MuteBanner({ onUnmute }: { onUnmute: () => void }) {
  return (
    <div
      role="note"
      className="message-notice-strong mx-4 mb-3 flex items-center gap-3 rounded-lg px-3 py-1.5 text-xs text-content/70"
    >
      <MutedIcon size={14} strokeWidth={2} className="shrink-0 text-content/50" aria-hidden />
      <span className="min-w-0">
        Muted. While {APP_NAME} is open, new replies skip the Inbox and don’t notify. Gmail’s phone
        app still notifies.
      </span>
      <button
        type="button"
        className="ml-auto shrink-0 text-accent hover:underline"
        onClick={onUnmute}
      >
        Unmute
      </button>
    </div>
  );
}
