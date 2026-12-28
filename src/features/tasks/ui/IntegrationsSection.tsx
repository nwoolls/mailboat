import { APP_NAME } from "../../../shared/lib/brand";
import {
  useAppSettings,
  useTodoistConnect,
  useTodoistDisconnect,
} from "../../../shared/lib/queries";
import { Button, Group, Row } from "../../settings/ui/controls";

/** Settings → Integrations: the other apps this one works with, by kind. */
export function IntegrationsSection() {
  const settings = useAppSettings().data;
  const connected = settings?.taskApp === "todoist";
  const { waiting, connect, cancel } = useTodoistConnect();
  const disconnect = useTodoistDisconnect();
  return (
    <Group title="Tasks">
      <Row
        label="Todoist"
        description={
          connected
            ? "Connected. New tasks go to your Inbox."
            : `Turn emails into tasks. ${APP_NAME} can only add tasks, not read yours.`
        }
      >
        {waiting ? (
          <>
            <span className="text-xs text-content/50">Finish connecting in your browser…</span>
            <Button onClick={cancel}>Cancel</Button>
          </>
        ) : connected ? (
          <Button
            label="Disconnect Todoist"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </Button>
        ) : (
          <Button label="Connect Todoist" disabled={!settings} onClick={connect}>
            Connect…
          </Button>
        )}
      </Row>
    </Group>
  );
}
