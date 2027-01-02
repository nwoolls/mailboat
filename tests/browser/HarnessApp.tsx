import { useEffect, useRef, useState } from "react";
import type { Account, Identity, ThreadDetail } from "../../src/platform/tauri/bindings";
import type { Spot } from "../../src/features/compose/model/snap";
import { ComposeCard } from "../../src/features/compose/ui/ComposeCard";
import { MinimizedTabs } from "../../src/features/compose/ui/MinimizedTabs";
import { ReplyArea } from "../../src/features/compose/ui/ReplyArea";
import { ThreadReader } from "../../src/features/reader/ui/ThreadReader";
import { pageReader, stepEmail } from "../../src/features/reader/ui/readerKeys";
import { Menu, MenuHeader, MenuItem, MenuSubmenu } from "../../src/shared/ui/Menu";
import { ShortcutsHelp } from "../../src/features/mailbox/ui/ShortcutsHelp";
import { ShowOriginalDialog } from "../../src/features/reader/ui/ShowOriginalDialog";
import { ThreadList } from "../../src/features/mailbox/ui/ThreadList";
import { EmptyState } from "../../src/features/mailbox/ui/EmptyState";
import { CommandPalette } from "../../src/features/palette/ui/CommandPalette";
import { TitleSearch } from "../../src/app/TitleSearch";
import { ArchiveIcon } from "../../src/shared/ui/icons";
import { inbox } from "./demoMail";
import {
  AccountsSection,
  ComposingSection,
  GeneralSection,
  ToyboxSection,
} from "../../src/features/settings/ui/SettingsSections";
import { Toasts } from "../../src/shared/ui/Toasts";

import { UpdateNotice } from "../../src/features/updates/ui/UpdateNotice";
import { WhatsNewSheet } from "../../src/features/updates/ui/WhatsNewSheet";
import { checkForUpdates, useUpdateEvents } from "../../src/features/updates/ui/updateStore";
import { SettingsPage } from "../../src/features/settings/ui/SettingsPage";
import type { SettingsSectionId } from "../../src/features/settings/model/sections";
import { Sidebar } from "../../src/features/accounts/ui/Sidebar";
import { useSignIn } from "../../src/features/accounts/ui/useSignIn";
import {
  SignedOutNotices,
  useSignedOutNotices,
} from "../../src/features/accounts/ui/SignedOutNotices";
import { systemSelection } from "../../src/features/mailbox/model/views";
import { Onboarding } from "../../src/features/onboarding/ui/Onboarding";
import { ConversationWindow } from "../../src/app/ConversationWindow";
import { Shell } from "../../src/app/Shell";
import {
  useAccounts,
  useMailEvents,
  useOAuthSetup,
  useSyncStates,
} from "../../src/shared/lib/queries";
import {
  setCardSpot,
  updateDraft,
  useComposeActions,
  useComposeState,
} from "../../src/features/compose/ui/useCompose";

/** The app's toast, as the shell shows it. */
function HarnessToast() {
  return <Toasts />;
}

const params = new URLSearchParams(location.search);

// The demo's Inbox (demo/mail.json), the rows whose first words fill two
// preview lines, so every preview-lines choice can be measured.
const listRows = inbox()
  .filter((t) => t.snippet.length >= 140)
  .slice(0, 5);

/** The components under test (harness.tsx sets up the fake Rust side). */
export function Harness(props: { account: Account; identity: Identity; detail: ThreadDetail }) {
  // Alone, without the listeners the other modes get here: the window has
  // to have its own.
  return params.get("mode") === "window" ? (
    <ConversationWindow threadId={props.detail.thread.id} />
  ) : (
    <Components {...props} />
  );
}

function Components({
  account,
  identity,
  detail,
}: {
  account: Account;
  identity: Identity;
  detail: ThreadDetail;
}) {
  const compose = useComposeState();
  const states = useSyncStates().data ?? [];
  const signIn = useSignIn();
  const notices = useSignedOutNotices([account], states);
  const actions = useComposeActions([account]);
  const mode = params.get("mode");
  // `&summary=live`: mail events refresh queries as Shell's do.
  useMailEvents();
  // Once: the actions object is new on every render.
  const started = useRef(false);
  useEffect(() => {
    if (mode !== "card" || started.current) return;
    started.current = true;
    setCardSpot((params.get("spot") as Spot | null) ?? "bottom-right");
    void actions.startNew(account.id);
  }, [mode, actions, account.id]);
  const card = compose.cards.find((c) => !c.minimized);
  // `&subject=…`: the card's subject set from outside once it's open, as a
  // reopened draft's or a `mailto:` link's is.
  const subjectSet = useRef(false);
  const startSubject = params.get("subject");
  useEffect(() => {
    if (!card || startSubject === null || subjectSet.current) return;
    subjectSet.current = true;
    updateDraft(card.draft.id, (d) => ({ ...d, subject: startSubject }));
  }, [card, startSubject]);
  // The reader's own keys, as Shell passes them on (it isn't mounted here).
  useEffect(() => {
    if (mode !== "unread") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "n" || e.key === "p") stepEmail(e.key === "n" ? "next" : "prev");
      else if (e.key === " " && pageReader(e.shiftKey ? -1 : 1)) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  // `?mode=updates&draft=1`: a message being written, so there is something to save.
  const draftStarted = useRef(false);
  useEffect(() => {
    if (mode !== "updates" || !params.has("draft") || draftStarted.current) return;
    draftStarted.current = true;
    void actions.startNew(account.id);
  }, [mode, actions, account.id]);
  const writing = compose.cards[0];
  useEffect(() => {
    if (mode === "updates" && params.has("draft") && writing && writing.draft.subject === "")
      updateDraft(writing.draft.id, (d) => ({ ...d, subject: "Lunch on Friday" }));
  }, [mode, writing]);

  if (mode === "onboarding") return <OnboardingHarness />;
  if (mode === "shell") return <Shell />;
  // Settings → About with the update row, and the update notice.
  if (mode === "updates")
    return (
      <div style={{ width: 720, padding: 16 }}>
        <GeneralSection />
        <div className="fixed top-12 right-3 z-50">
          <UpdateNotice />
        </div>
        <WhatsNewSheet />
        <UpdateEvents />
        <HarnessToast />
      </div>
    );
  // A Settings section, in the page as the app shows it, at a width:
  // `&section=<id>&width=<px>` (the panel's width; narrow windows and
  // larger fonts make it narrow).
  if (mode === "settings")
    return (
      <div style={{ display: "flex", height: 900, width: Number(params.get("width") ?? 720) }}>
        <SettingsPage
          section={(params.get("section") ?? "general") as SettingsSectionId}
          accounts={[account]}
          syncStates={states}
          onAccountRemoved={() => {}}
          // Recorded: where a link to another section goes.
          onSelect={(section) => {
            const w = window as unknown as { __order?: string[] };
            (w.__order ??= []).push(`settings_select:${section}`);
          }}
          // Recorded, so a test can tell Esc closed a sheet and not Settings.
          onClose={() => {
            const w = window as unknown as { __order?: string[] };
            (w.__order ??= []).push("settings_close");
          }}
        />
      </div>
    );
  // Settings → Toybox.
  if (mode === "toybox")
    return (
      <div style={{ width: 720, padding: 16 }}>
        <ToyboxSection />
      </div>
    );
  if (mode === "signedout")
    return (
      <div style={{ display: "flex", height: 600, width: 900 }}>
        <Sidebar
          accounts={[account]}
          width={240}
          syncStates={states}
          selection={systemSelection("inbox")}
          onSelect={() => {}}
          onAccountRemoved={() => {}}
          onOpenSettings={() => {}}
          signIn={signIn}
          errorInNotice={notices.list.some((a) => a.email === signIn.hint)}
          onEditSavedSearch={() => {}}
        />
        <div className="fixed top-12 right-3 z-50">
          <SignedOutNotices list={notices.list} onDismiss={notices.dismiss} signIn={signIn} />
        </div>
      </div>
    );
  if (mode === "shortcuts") return <ShortcutsHelp onClose={() => {}} />;
  if (mode === "palette") return <PaletteOverSearch />;
  if (mode === "search") return <SearchBar />;
  // The list card: a title row, then the empty view under it.
  if (mode === "empty")
    return (
      <div
        className="panel"
        style={{
          position: "relative",
          height: 600,
          width: 480,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <button type="button" data-card-title style={{ height: 40 }}>
          Inbox
        </button>
        <EmptyState state={{ icon: "caughtUp", title: "All caught up" }} swapKey="inbox" />
      </div>
    );
  if (mode === "list")
    return (
      <div style={{ height: 600, width: 420, display: "flex", flexDirection: "column" }}>
        <ThreadList
          viewKey="harness"
          view={{ kind: "system", label: "inbox" }}
          placeholder={false}
          threads={listRows as never}
          accounts={new Map([[account.id, account]])}
          showAccount
          selectedId={null}
          cursorId={null}
          keepInView={null}
          checked={new Set()}
          onSelect={() => {}}
          onClearSelection={() => {}}
          onRowMenu={() => {}}
          menuRowId={null}
          hasMore={false}
          loadMore={() => {}}
          loading={false}
          older={{ status: "idle", busy: false, retry: () => {} }}
          empty={null}
          onSwipe={() => {}}
        />
      </div>
    );
  if (mode === "original")
    return <ShowOriginalDialog threadId={detail.thread.id} onClose={() => {}} />;
  // `&items=N`: a heading, N items and a submenu of N more (or `&sub=N`),
  // opened halfway down the window, at `&x=`. `&more=first`: the submenu's
  // item comes before the others.
  const items = Number(params.get("items") ?? 0);
  if (mode === "menu" && items > 0)
    return <LongMenu items={items} sub={Number(params.get("sub") ?? items)} />;
  // A menu with one very long item (Bug Spike 2: it stretched the menu).
  if (mode === "menu")
    return (
      <Menu anchor={{ x: 100, y: 100 }} onClose={() => {}} label="Conversation">
        <MenuItem icon={ArchiveIcon} hint="e" onSelect={() => {}}>
          Archive
        </MenuItem>
        <MenuItem icon={ArchiveIcon} onSelect={() => {}}>
          {`Block ${"someone.with.a.very.long.name".repeat(4)}@example.com`}
        </MenuItem>
      </Menu>
    );
  if (mode === "card")
    return (
      <>
        {/* Minimized cards, to minimize and restore one. */}
        <MinimizedTabs
          entries={compose.cards.filter((c) => c.minimized)}
          accounts={[account]}
          besideCard={false}
        />
        {card && (
          <>
            <ComposeCard
              // `&maybeSent=1`: reopened after a send that may have gone.
              entry={
                params.has("maybeSent")
                  ? {
                      ...card,
                      maybeSent:
                        "The connection broke while the email was being sent, so it may have gone.",
                    }
                  : card
              }
              identities={
                // `&alias=1`: a second address on the account, as demo mode's
                // templates send from.
                params.has("alias")
                  ? [
                      identity,
                      {
                        ...identity,
                        email: "alex@northwind.example",
                        isPrimary: false,
                        isDefault: false,
                        signature: "<p>Alex Rivera, Northwind</p>",
                      },
                    ]
                  : [identity]
              }
              accounts={[account]}
              // Recorded, so a test can tell that nothing was sent.
              onSend={() => {
                const w = window as unknown as { __order?: string[]; __sentSubject?: string };
                (w.__order ??= []).push("message_send");
                w.__sentSubject = card.draft.subject;
              }}
              onSwitch={() => {}}
            />
            {/* `&settings=composing`: Settings → Composing beside it, and toasts. */}
            {params.get("settings") === "composing" && (
              <>
                <div style={{ width: 560, padding: 16 }}>
                  <ComposingSection />
                </div>
                <HarnessToast />
              </>
            )}
            {/* `&settings=accounts`: Settings → Accounts beside it. */}
            {params.get("settings") === "accounts" && (
              <div style={{ width: 560, padding: 16 }}>
                <AccountsSection syncStates={[]} onAccountRemoved={() => {}} header={() => null} />
              </div>
            )}
          </>
        )}
      </>
    );
  // The real reader: the conversation, then the reply at its foot.
  return (
    <div style={{ height: 640, width: 760, display: "flex", flexDirection: "column" }}>
      <ThreadReader
        threadId={detail.thread.id}
        accounts={new Map([[account.id, account]])}
        // A person's card: what it asked for, in `__order`.
        people={{
          write: (_, to) => harnessRecord(`write:${to.email}`),
          search: (text) => harnessRecord(`search:${text}`),
        }}
        // An email's own buttons and menu: what was asked for, in `__order`.
        onEmailAction={(action, e) => harnessRecord(`email:${action}:${e.messageId}`)}
        renderFooter={(d) => (
          <ReplyArea
            detail={d}
            identities={[identity]}
            accounts={[account]}
            onStart={(kind) => void actions.startReply(kind, d.thread.id)}
            onSwitch={() => {}}
            onSend={() => {}}
          />
        )}
      />
    </div>
  );
}

/** ⌘K open over a search box, as in the app; "Search mail" focuses the box. */
function PaletteOverSearch() {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <input id="search" aria-label="Search" />
      {open && (
        <CommandPalette
          onClose={() => setOpen(false)}
          items={[
            {
              id: "search",
              group: "Actions",
              title: "Search mail",
              run: () => document.getElementById("search")?.focus(),
            },
          ]}
        />
      )}
    </div>
  );
}

/** The title bar's search over a panel, as in the app. */
function SearchBar() {
  const [text, setText] = useState("");
  return (
    <div style={{ width: 900 }}>
      <header className="relative h-10">
        {/* Centered in the 900px bar at its widest, as the toolbar places it. */}
        <TitleSearch value={text} onChange={setText} placement={{ left: 230, width: 440 }} />
      </header>
      <div className="panel" style={{ position: "relative", height: 400 }}>
        <output aria-label="Searching for">{text}</output>
      </div>
    </div>
  );
}

/** Onboarding as Shell shows it, the account list and setup from the fake Rust. */
function OnboardingHarness() {
  const setup = useOAuthSetup().data;
  const accounts = useAccounts().data ?? [];
  return (
    <div style={{ height: "100vh" }}>
      <Onboarding setup={setup} accounts={accounts} />
    </div>
  );
}

/** One anchor for the menu's life: a new one would place it again. */
const HALFWAY = { x: Number(params.get("x") ?? 100), y: Math.round(window.innerHeight / 2) };

/** A menu too long for a short window, and its submenu (`?mode=menu&items=N`). */
function LongMenu({ items, sub }: { items: number; sub: number }) {
  const list = (name: string, length: number) =>
    Array.from({ length }, (_, i) => (
      <MenuItem key={i} icon={ArchiveIcon} onSelect={() => {}}>
        {`${name} ${i + 1}`}
      </MenuItem>
    ));
  const more = (
    <MenuSubmenu icon={ArchiveIcon} title="More" label="More">
      {list("Sub", sub)}
    </MenuSubmenu>
  );
  const first = params.get("more") === "first";
  return (
    <Menu anchor={HALFWAY} onClose={() => {}} label="Long">
      <MenuHeader>Heading</MenuHeader>
      {first && more}
      {list("Item", items)}
      {!first && more}
    </Menu>
  );
}

/** Adds to the commands a test reads back (`__order`, as `harness.tsx` keeps it). */
function harnessRecord(name: string) {
  const w = window as unknown as { __order?: string[] };
  (w.__order ??= []).push(name);
}

/** Rust's update events, as the Shell listens for them (`&offerEvents=1`). */
function UpdateEvents() {
  useUpdateEvents();
  return null;
}

// A look started while the sheet covers Settings' button.
(window as unknown as { __checkForUpdates?: () => Promise<void> }).__checkForUpdates =
  checkForUpdates;
