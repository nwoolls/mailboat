import { APP_NAME } from "../../../shared/lib/brand";
import { MutedIcon } from "../../../shared/ui/icons";
import { ConversationNotice } from "./ConversationNotice";

/**
 * Above a muted conversation (`mail_core::mute`): what Mute does, and that
 * it works only while the app runs, which a row's bell can't say. Unmute
 * takes the label off and leaves the conversation where it is.
 */
export function MuteBanner({ onUnmute }: { onUnmute?: () => void }) {
  return (
    <ConversationNotice icon={MutedIcon} action="Unmute" onAction={onUnmute}>
      Muted. While {APP_NAME} is open, new replies skip the Inbox and don’t notify. Gmail’s phone
      app still notifies.
    </ConversationNotice>
  );
}
