import { commands, type MessageId } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useEmailEvents } from "../../../shared/lib/queries";
import { CalendarIcon } from "../../../shared/ui/icons";
import { MadeCard } from "../../emailForms/ui/MadeCard";
import { cardLine } from "../model/event";

/**
 * The events made from an email. What they say is what the form sent, not
 * what became of them on the calendar since.
 */
export function EventCards({ messageId }: { messageId: MessageId }) {
  const events = useEmailEvents(messageId).data;
  return events?.map((event) => (
    <MadeCard
      key={event.id}
      icon={<CalendarIcon size={16} />}
      title={event.title}
      line={cardLine(event)}
      openLabel="Open event"
      open={event.canOpen ? () => unwrap(commands.emailEventOpen(event.id)) : null}
    />
  ));
}
