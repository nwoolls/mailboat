import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { indexAccounts } from "../features/accounts/model/accounts";
import { translateInMessage } from "../features/ai/ui/translations";
import { aiChoices, canWrite } from "../features/ai/model/providers";
import {
  type Command,
  isCommandId,
  isReplyCommand,
  menuStates,
  runsInWindow,
  windowCommands,
} from "../features/commands/model/commands";
import { hasSeveral, newestToAnswer } from "../features/compose/model/replyTarget";
import { PinnedFoot, ReplyButtons } from "../features/compose/ui/ReplyButtons";
import { GO_TO_MS, goToView } from "../features/mailbox/model/shortcuts";
import { selectedInMessage } from "../features/reader/ui/MessageFrame";
import { PrintView } from "../features/reader/ui/PrintView";
import { focusReader, inConversation, readingKey } from "../features/reader/ui/readerKeys";
import { ShowOriginalDialog } from "../features/reader/ui/ShowOriginalDialog";
import { ThreadReader } from "../features/reader/ui/ThreadReader";
import { stepFind } from "../features/reader/ui/useFind";
import { commands, events, type ThreadId } from "../platform/tauri/bindings";
import { IS_TAURI, isNotFound, unwrap } from "../platform/tauri/ipc";
import { toThisWindow } from "../platform/tauri/thisWindow";
import { isEditable } from "../shared/lib/editable";
import { accelMatches, imeKey, IS_MAC } from "../shared/lib/platform";
import {
  readAgainWhenIdle,
  useAccounts,
  useAiStatus,
  useAppSettings,
  useMailEvents,
  useThread,
} from "../shared/lib/queries";
import { showToast } from "../shared/lib/toast";
import { anchorBelow, Menu, type MenuAnchor, MenuItem } from "../shared/ui/Menu";
import { MoreIcon } from "../shared/ui/icons";
import { Toasts } from "../shared/ui/Toasts";
import { commandIcon } from "./commandIcons";
import { ToolButton } from "./Toolbar";
import { usePageBasics } from "./usePageBasics";

/** What its More menu holds. */
const MORE = new Set<string>(["find", "original", "print"]);

/**
 * A conversation in a window of its own (`conversation_windows.rs`): the
 * main window's reader, for reading. A reply is written in the main window,
 * which comes forward, as does anything that isn't about the conversation
 * (New message, Search). It stays open when the conversation is moved, and
 * says so when it's gone for good.
 */
export function ConversationWindow({ threadId }: { threadId: ThreadId }) {
  useMailEvents();
  usePageBasics();
  const qc = useQueryClient();
  const accountList = useAccounts().data;
  const accounts = useMemo(() => indexAccounts(accountList ?? []), [accountList]);
  const thread = useThread(threadId);
  const gone = isNotFound(thread.error);
  const detail = gone ? undefined : thread.data;
  const settings = useAppSettings().data;
  const write = canWrite(aiChoices(settings), useAiStatus().data);
  // An account removed or turned off takes its conversations with it.
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisten = events.accountsChangedEvent.listen(() => readAgainWhenIdle(qc));
    // One removed just before this listened would be missed.
    void unlisten.then(() => readAgainWhenIdle(qc));
    return () => void unlisten.then((fn) => fn());
  }, [qc]);

  // Counts the ⌘F presses while Find is open (`FindBar`); 0 while closed.
  const [finding, setFinding] = useState(0);
  const [original, setOriginal] = useState(false);
  const [printing, setPrinting] = useState(0);
  const [more, setMore] = useState<MenuAnchor | null>(null);

  const list = windowCommands(detail?.thread ?? null, {
    write,
    hasAccounts: (accountList?.length ?? 0) > 0,
  });
  const run = (c: Command) => {
    if (!c.enabled) return;
    if (!runsInWindow(c.id)) {
      toMainWindow(c.id, isReplyCommand(c.id));
      return;
    }
    if (c.id === "find") setFinding((n) => n + 1);
    else if (c.id === "original") setOriginal(true);
    else if (c.id === "print") setPrinting((n) => n + 1);
    else {
      const selected = selectedInMessage();
      if (selected) void translateInMessage(selected.messageId, selected.text);
      else showToast({ message: "Select text in an email to translate it." });
    }
  };
  const runId = (id: string) => {
    const command = list.find((c) => c.id === id);
    if (command) run(command);
  };
  // For the listeners below, which are set once.
  const latest = useRef({ run, runId, list, finding });
  useEffect(() => {
    latest.current = { run, runId, list, finding };
  });

  // The menu bar shows this window's commands while it's in front.
  const states = JSON.stringify(menuStates(list));
  useEffect(() => {
    if (IS_TAURI && IS_MAC) void commands.menuBarUpdate(JSON.parse(states));
  }, [states]);
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisten = toThisWindow(events.menuCommandEvent).listen((e) => {
      if (document.querySelector("dialog[open]")) return;
      if (isCommandId(e.payload)) latest.current.runId(e.payload);
    });
    return () => void unlisten.then((fn) => fn());
  }, []);

  const goPending = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (imeKey(e)) return;
      const now = latest.current;
      // The window's own key wherever there's no menu bar to have it.
      if (!IS_MAC && accelMatches(e, "Cmd+W")) {
        e.preventDefault();
        void commands.conversationWindowClose();
        return;
      }
      // A menu or dialog handles its own keys.
      if (e.target instanceof Element && e.target.closest("[role=menu], [role=dialog], dialog"))
        return;
      if (document.querySelector("dialog[open]")) return;
      if (accelMatches(e, "Cmd+,") && !IS_MAC) {
        e.preventDefault();
        toMainWindow("settings", false);
        return;
      }
      // On a Mac the menu bar has these, except the ones the page sees first.
      const command = now.list.find((c) => c.accel && accelMatches(e, c.accel));
      if (command && (!IS_MAC || ["palette", "searchOptions", "find"].includes(command.id))) {
        e.preventDefault();
        now.run(command);
        return;
      }
      if (now.finding > 0 && (accelMatches(e, "Cmd+G") || accelMatches(e, "Shift+Cmd+G"))) {
        e.preventDefault();
        stepFind(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.key === "Escape" && now.finding > 0 && !e.defaultPrevented) {
        e.preventDefault();
        setFinding(0);
        return;
      }
      if (isEditable(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "g") {
        e.preventDefault();
        goPending.current = performance.now();
        return;
      }
      if (goPending.current && performance.now() - goPending.current < GO_TO_MS) {
        goPending.current = 0;
        if (goToView(e.key)) {
          e.preventDefault();
          now.runId(`go:${e.key}`);
          return;
        }
      }
      const id = KEYS[e.key];
      if (id) {
        e.preventDefault();
        now.runId(id);
        return;
      }
      if (readingKey(e)) return;
      // The conversation takes the keyboard, as from the main window's list.
      if (
        ["ArrowDown", "ArrowUp", "ArrowRight"].includes(e.key) &&
        !e.defaultPrevented &&
        !inConversation(e.target) &&
        focusReader()
      )
        e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="relative flex h-full flex-col bg-glass-sidebar">
      <div data-tauri-drag-region className="flex h-10 shrink-0 items-center justify-end pr-2">
        {detail && (
          <ToolButton
            icon={MoreIcon}
            label="More"
            onClick={(button) => setMore((open) => (open ? null : anchorBelow(button)))}
          />
        )}
      </div>
      {gone ? (
        <Gone />
      ) : (
        <div className="flex min-h-0 flex-1 px-2 pb-2">
          <main className="flex min-w-0 flex-1 flex-col">
            <ThreadReader
              threadId={threadId}
              accounts={accounts}
              readOnly
              finding={finding}
              onFindClose={() => setFinding(0)}
              renderFooter={(d) => {
                const last = newestToAnswer(d.messages);
                // A reply being written there is saved as it's typed, so it
                // shows here soon after; Reply goes on with it, or with one
                // left unfinished.
                if (last && d.messages.some((m) => m.draft))
                  return <ReplyElsewhere onShow={() => runId("reply")} />;
                return last ? (
                  <ReplyButtons several={hasSeveral(last)} ai={write} onStart={(id) => runId(id)} />
                ) : null;
              }}
            />
          </main>
        </div>
      )}
      {more && detail && (
        <Menu anchor={more} onClose={() => setMore(null)} label="More">
          {list
            .filter((c) => MORE.has(c.id))
            .map((c) => (
              <MenuItem
                key={c.id}
                icon={commandIcon(c) ?? MoreIcon}
                disabled={!c.enabled}
                hint={c.key}
                onSelect={() => {
                  setMore(null);
                  run(c);
                }}
              >
                {c.title}
              </MenuItem>
            ))}
        </Menu>
      )}
      {original && detail && (
        <ShowOriginalDialog threadId={threadId} onClose={() => setOriginal(false)} />
      )}
      {printing > 0 && detail && <PrintView key={printing} run={printing} threadId={threadId} />}
      <Toasts />
    </div>
  );
}

/** The main window's single keys that work here too. */
const KEYS: Record<string, string> = {
  c: "new",
  "/": "search",
  "?": "shortcuts",
  r: "reply",
  a: "replyAll",
  f: "forward",
};

/** Brings the main window forward to run a command there. */
function toMainWindow(command: string, aboutConversation: boolean) {
  void unwrap(commands.mainWindowCommand(command, aboutConversation)).catch(() => {});
}

/** The foot while a reply to the conversation is being written, or was left unfinished. */
function ReplyElsewhere({ onShow }: { onShow: () => void }) {
  return (
    <PinnedFoot className="flex items-center gap-2 px-1 py-2.5 text-xs text-content/50">
      A draft is saved in this conversation.
      <button
        type="button"
        onClick={onShow}
        className="rounded px-1.5 py-0.5 text-content/70 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
      >
        Show it
      </button>
    </PinnedFoot>
  );
}

/** The whole window once its conversation is gone for good. */
function Gone() {
  const close = useRef<HTMLButtonElement>(null);
  // The only thing to do here.
  useEffect(() => close.current?.focus(), []);
  return (
    <main role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 pb-10">
      <p className="text-[13px] text-content/60">This conversation is no longer here.</p>
      <button
        ref={close}
        type="button"
        onClick={() => void commands.conversationWindowClose()}
        className="h-8 rounded-lg px-3 text-[13px] text-content/75 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
      >
        Close window
      </button>
    </main>
  );
}
