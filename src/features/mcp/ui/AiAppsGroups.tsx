import { useState } from "react";
import { commands, type AppSettings } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import {
  useAccounts,
  useAppSettings,
  useMcpConnect,
  useMcpLog,
  useMcpSetup,
  useSaveAppSettings,
} from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { AccountDot } from "../../../shared/ui/AccountDot";
import { Pager } from "../../../shared/ui/Pager";
import { formatListDate } from "../../mailbox/model/format";
import { Button, Group, Row, Toggle } from "../../settings/ui/controls";
import {
  clientName,
  describeRequest,
  mcpAccess,
  setAccess,
  type Permission,
} from "../model/access";

import { LOG_PAGE_SIZE, lastLogPage, logPageRange } from "../model/logPages";
import { APP_NAME } from "../../../shared/lib/brand";

/** The switches on each account's row: reading, and what needs it. */
const SWITCHES: {
  kind: "read" | Permission;
  text: string;
  label: (email: string) => string;
}[] = [
  { kind: "read", text: "Read mail", label: (e) => `AI apps can read ${e}` },
  { kind: "drafts", text: "Create drafts", label: (e) => `AI apps can save drafts in ${e}` },
  { kind: "labels", text: "Label", label: (e) => `AI apps can label conversations in ${e}` },
  { kind: "archive", text: "Archive", label: (e) => `AI apps can archive conversations in ${e}` },
];

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Settings → AI → AI apps: which accounts Claude Desktop, Claude Code and
 * other MCP apps may read (and save drafts in, label and archive),
 * connecting them, and what they asked for. Nothing is shared until an account is turned on here.
 */
export function AiAppsGroups() {
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  const accounts = useAccounts().data ?? [];
  const access = mcpAccess(settings?.mcp);
  const setup = useMcpSetup().data;
  const connect = useMcpConnect();
  // The page asked for, newest first, and the page shown: the one the
  // rows came from, which is the last page until the next one arrives.
  // Old requests can be forgotten while it's open (30 days), so when the
  // answer for the page asked for finds it past the end, it goes back to
  // the last page.
  const [wanted, setPage] = useState(0);
  const logQuery = useMcpLog(wanted, LOG_PAGE_SIZE);
  const logPage = logQuery.data;
  const page = logPage?.page ?? wanted;
  const log = logPage?.entries ?? [];
  const total = logPage?.total ?? 0;
  if (logPage && !logQuery.isPlaceholderData && page === wanted && page > lastLogPage(total))
    setPage(lastLogPage(total));

  const change = (next: typeof access) =>
    settings &&
    save.mutate({ ...settings, mcp: next } satisfies AppSettings, {
      onError: (e) => showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
    });
  const connectApp = (app: "code" | "desktop") =>
    connect.mutate(app, {
      onSuccess: () =>
        showToast({
          message:
            app === "code"
              ? `Claude Code can use ${APP_NAME} now (in new sessions).`
              : `Added to Claude Desktop. Quit and reopen Claude to see ${APP_NAME}.`,
        }),
      onError: (e) => showToast({ tone: "error", message: errorText(e) }),
    });
  const emailOf = (id: number | null) => accounts.find((a) => a.id === id)?.email;

  return (
    <>
      <Group
        title="AI apps"
        description={`Let Claude Desktop, Claude Code or another MCP app search and read your mail through ${APP_NAME}, while ${APP_NAME} is open. Off for every account until you turn it on. Each account can also let them save drafts, label conversations or archive them. Spam and Trash are never shared, and nothing is ever sent: drafts wait in Drafts for you.`}
      >
        {accounts.map((a) => (
          <Row
            key={a.id}
            label={
              <span className="flex items-center gap-2">
                <AccountDot account={a} />
                {a.email}
              </span>
            }
            description={
              access.read.includes(a.id)
                ? "Its mail is sent to the AI app (and its AI provider) when it asks."
                : undefined
            }
          >
            {SWITCHES.map(({ kind, text, label }, i) => (
              // Each word stays with its switch when the row wraps.
              <span key={kind} className={`flex items-center gap-2 ${i ? "ml-2" : ""}`}>
                <span className="text-[12px] text-content/55">{text}</span>
                <Toggle
                  label={label(a.email)}
                  on={access[kind].includes(a.id)}
                  disabled={!settings}
                  onChange={(on) => change(setAccess(access, a.id, kind, on))}
                />
              </span>
            ))}
          </Row>
        ))}
        <Row
          label="Claude Code"
          description={
            setup?.claudeCodeConnected
              ? `Connected: new Claude Code sessions can use ${APP_NAME}.`
              : setup?.claudeCodeInstalled === false
                ? "Not installed."
                : `Adds ${APP_NAME} to Claude Code for every project.`
          }
        >
          {setup?.claudeCodeInstalled && (
            <Button disabled={connect.isPending} onClick={() => connectApp("code")}>
              {setup.claudeCodeConnected ? "Connect again" : "Connect"}
            </Button>
          )}
        </Row>
        <Row
          label="Claude Desktop"
          description={
            setup?.claudeDesktopConnected
              ? `Connected. If ${APP_NAME}’s tools don’t show, quit and reopen Claude.`
              : `Adds ${APP_NAME} to Claude Desktop’s settings (a copy of the old file is kept).`
          }
        >
          <Button disabled={connect.isPending} onClick={() => connectApp("desktop")}>
            {setup?.claudeDesktopConnected ? "Connect again" : "Connect"}
          </Button>
        </Row>
        {setup && (
          <Row
            label="Other apps"
            description={
              <>
                Add an MCP server that runs this command:
                <br />
                <code className="selectable text-content/70">{setup.program} --mcp</code>
              </>
            }
          >
            <Button
              onClick={() =>
                void unwrap(commands.textCopy(`${setup.program} --mcp`)).then(
                  () => showToast({ message: "Copied" }),
                  (e: unknown) => showToast({ tone: "error", message: errorText(e) }),
                )
              }
            >
              Copy
            </Button>
          </Row>
        )}
      </Group>
      <Group
        title="What AI apps asked for"
        description="The last 30 days: what was searched and read, never the emails themselves."
      >
        {log.length === 0 ? (
          <Row label="Nothing yet" description="Requests from AI apps will show here." />
        ) : (
          log.map((e) => (
            <Row
              key={e.id}
              label={describeRequest(e)}
              description={[clientName(e.client), emailOf(e.accountId), formatListDate(e.at)]
                .filter(Boolean)
                .join(" · ")}
            />
          ))
        )}
        {total > LOG_PAGE_SIZE && log.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
            <span className="mr-auto text-[12px] text-muted tabular-nums">
              {logPageRange(page, log.length, total)}
            </span>
            <Pager
              label="Requests from AI apps"
              page={page}
              last={lastLogPage(total)}
              onChange={setPage}
            />
          </div>
        )}
      </Group>
    </>
  );
}
