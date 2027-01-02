/**
 * Mounts real the app components in a browser for Playwright (tests/browser),
 * with the Rust side faked by Tauri's own `mockIPC`, answering with demo
 * mode's made-up mail (`demo/mail.json`, through `demoMail.ts`). Picked by
 * the URL:
 *
 *   ?mode=card&spot=bottom-left   a new message in the floating card
 *   ?mode=unread                  Maya's "Lisbon in May?", five emails,
 *                                 the last two unread, in the reader
 *   &recipients=many              (the default reader) an email to nine people
 *                                 and four more in Cc, and a Bcc not known
 *                                 yet (`message_bcc` answers two people;
 *                                 `&bcc=known` has them cached already,
 *                                 `&bcc=fail` makes asking fail)
 *   &colors=1                     (reader modes) the email's colors can be
 *                                 switched, and its images were shown
 *   &colors=2                     the same, with no images
 *   ?mode=signedout               the sidebar and the top-right notice for an
 *                                account Google has signed out
 *   ?mode=updates&update=found    Settings → About and the update notice;
 *                                 `update=none` or `update=error` is what a
 *                                 check finds, `&install=fail` makes
 *                                 installing fail, `&download=held` holds
 *                                 the download; `&draft=1` has a message
 *                                 being written, and `&draftsave=fail` makes
 *                                 saving it fail. The order the commands were
 *                                 called in is in `window.__order`;
 *                                 `&link=fail` makes opening a link fail;
 *                                 the What's new page is `fixtures/whats-new.html`,
 *                                 `&page=missing` has none, `&page=fail` can't
 *                                 be reached, `&page=failonce` can't the first time
 *   ?mode=toybox                  Settings → Toybox
 *   ?mode=settings&section=…&width=…  a Settings section in its page, the
 *                                 panel that wide (px); in General,
 *                                 `&notices=missing|fail` for a build
 *                                 without the licenses, or one that can't
 *                                 read them (`notices.ts`); in Rules,
 *                                 `&rules=<n>` for that many rules (one
 *                                 without it), enough for the pager
 *   ?mode=shortcuts               the `?` keyboard shortcuts sheet
 *   ?mode=menu                    a pop-up menu with a very long item
 *   ?mode=menu&items=N            a menu and a submenu of N items each
 *   ?mode=inline                  a conversation's inline reply, in a
 *                                 scrolled reader with mail above it
 *   ?mode=original                Show original for a conversation of
 *                                 five emails, each with a long source
 *   ?mode=list&density=…&lines=…  the demo's Inbox, with Settings →
 *                                 List's density and preview lines
 *   ?mode=empty&toy=…             an empty Inbox with a Toybox toy
 *     &glow=pixel|ascii            the glow (a toy), in that Toybox style
 *     &style=pixel|ascii           the Toybox style without the glow
 *   &toy=…                        (any mode) the Toybox toy, as above
 *   &hour=…                       the Sky toy's hour of day (0–24)
 *   &strict=0                     (any mode) without React's StrictMode,
 *                                 as in a release build
 *   ?mode=palette                 ⌘K over a search box, with "Search mail"
 *   &ai=none                      (card, inline) no AI set up
 *   &outside=work                 (card) the account is a Workspace account
 *                                 at its own domain, with sam@okafor.example
 *                                 in its contacts, so other addresses are
 *                                 marked as outside; `&settings=accounts`
 *                                 shows Settings → Accounts beside the card;
 *                                 `window.__outsideRuleAsked` is set once
 *                                 the rule is asked for
 *   &ideas=held                   (inline) the reply ideas wait until the
 *                                 test calls `window.__releaseIdeas()`,
 *                                 not 800 ms
 *   &summary=live                 (inline) the AI summary above the
 *                                 conversation, as in the app: it answers
 *                                 a moment after it's asked, and a draft
 *                                 save is a "mail changed" event (drafts
 *                                 only). `window.__mailChanged()` sends
 *                                 one for other mail, as a sync does. The
 *                                 summary requests are counted in
 *                                 `window.__summaries`
 *   ?mode=onboarding&stage=…     first-launch onboarding at a stage
 *     &path=…&done=a,b&accounts=0|1&configured=1
 *     &paid                       a build with the paid option, no license
 *                                 yet; a key with UNKNOWN in it isn't
 *                                 recognized, one with LIMIT can't be used
 *                                 here, one with OFFLINE can't reach Freemius,
 *                                 any other is accepted. `&checkout=0`: a
 *                                 build without the checkout's address.
 *                                 `&price`: a build that knows the price.
 *                                 Sign-ins are recorded in `__order`
 *                                 (`account_add:true` for paid, `false` for own, `null` unchosen)
 *     &route=paid|own             the route already chosen
 *     &retired                    Google no longer accepts this copy: the
 *                                 sign-in says so, as syncing and saving a
 *                                 draft do in the shell
 *     &signIn=held                the sign-in waits for `__releaseSignIn()`
 *     &browser=0                  Freemius's pages can't be opened
 *     &browser=held               opening one waits for `__releaseBrowser(n)`
 *   ?mode=shell                   the whole window (`Shell`) with one account
 *                                 (`&rows=1`: the demo's Inbox listed in every
 *                                 view and search),
 *                                 `&accounts=0` for none; removing the
 *                                 account (`account_remove`) empties the list
 *     &vacation=on                (shell) the vacation responder is on, so
 *                                 its banner shows above the list
 *     &license=<state>             (shell) the account is on the paid route,
 *                                 its license in that state (see
 *                                 `harnessLicense`)
 *                                 A search for `from:maya subject:launch`
 *                                 finds nothing until Gmail is searched for
 *                                 it; `window.__holdGmailSearch()` holds
 *                                 Gmail's answer to any search until
 *                                 `__releaseGmailSearch()`
 *   &categories=1                 (shell) Inbox categories on, every one
 *                                 shown, the demo's Inbox sorted into them;
 *                                 `=primary-empty` or `=inbox-empty` with
 *                                 nothing in Primary, or anywhere;
 *                                 `&countsDelay=ms` / `&settingsDelay=ms`:
 *                                 the category counts or the settings
 *                                 answer late; the plain Inbox answers
 *                                 with all its mail, unsplit
 *   &codes                        (shell, with `&rows=1`) the demo's
 *                                 sign-in code shows in its row, and
 *                                 `window.__arriveCode()` brings its notice
 *   &nudges=1                     (shell, with `&rows=1`) one conversation
 *                                 needs a reply and one waits for an answer;
 *                                 `=snippet`: the first until its email opens
 *   &suspicion=imitates|link      (shell) the reader's last email has a
 *                                 warning above it, until dismissed;
 *                                 `=long`: one with long addresses,
 *                                 `=none`: asked, and nothing found.
 *                                 `window.__refuseSuspicion = true`: the
 *                                 next Dismiss or Undo isn't saved;
 *                                 `__knownSender = true`: you've written
 *                                 to the sender since;
 *                                 `__holdSuspicion = true`: its answers
 *                                 wait for `__releaseSuspicion()`
 *   &from=alias                   (shell, with `&rows=1&alias=1`) you wrote
 *                                 the first row's email, and every one in
 *                                 the reader, from your second address
 *                                 (the reader's went to it too)
 *   &openDelay=ms                 (any mode) each email's text answers
 *                                 late, as on a busy machine: the reader
 *                                 shows its cards with the text still
 *                                 loading
 *   &saved=1                      (shell) two saved searches: "Travel",
 *                                 and "Attachments", which asks Gmail
 *                                 (with `&accounts=2`, a second account's
 *                                 only)
 *   &saved=marks                  (shell, with `&accounts=2`) five saved
 *                                 searches: one account's with a
 *                                 three-digit count, with a two-digit one
 *                                 and with a cloud, then every account's
 *                                 with a count and with a cloud
 *   &bcc=unknown                  (shell) Send again couldn't read Bcc
 *                                 (Send again needs `&conversation=all`,
 *                                 whose emails include yours)
 *   &find=1                       (shell, with `&conversation=all`) short
 *                                 emails to find text in, as Rust gives
 *                                 them (`findable` below)
 *   ?mode=window                  a conversation in a window of its own: the
 *                                 five emails of `?mode=unread`. The test
 *                                 sends it events (`window.__emit(name,
 *                                 payload)`), as it can the shell with
 *                                 `&windowEvents`. What either asks of the
 *                                 windows is in `window.__windowCommands`
 *   ?mode=search                  the title bar's search, with three recent
 *                                 searches saved
 *   ?mode=sizes                   the reader with an email of images sized by
 *                                 only a height, only a width, both or neither
 *   ?mode=trackers&images=1|0     the reader with an email full of trackers,
 *                                 as the Rust sanitizer gave it (images
 *                                 loading or held back), `fixtures/`
 */
import "./slowMachine";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import settingsDefaults from "./settingsDefaults.json";
import type {
  EmailTask,
  NewEmailTask,
  RefusedEmailTask,
  EmailEvent,
  EventFields,
  NewEmailEvent,
  RefusedEmailEvent,
  TaskApp,
  TaskFields,
} from "../../src/platform/tauri/bindings";

/** Whether this page is a Settings section (`?mode=settings`). */
const settingsMode = () => new URLSearchParams(location.search).get("mode") === "settings";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../src/styles/index.css";

import {
  account,
  conversation,
  identity as demoIdentity,
  me,
  messagesOf,
  threadOf,
  inbox,
  inboxByCategory,
  notifyPeople as demoNotifyPeople,
  templates as demoTemplates,
} from "./demoMail";
import trackers from "./fixtures/trackers.json";
import imageSizes from "./fixtures/image-sizes.json";
import { sameEmail } from "../../src/features/compose/model/addresses";
import { NOTICES } from "./notices";

// Demo mode's made-up mail (`demo/mail.json`): Maya's "Lisbon in May?",
// five emails, as conversation 7 with emails 10 to 14.
const lisbon = conversation("Lisbon in May?");
const emails = messagesOf(lisbon, 7, 10);
if (emails.length !== 5) throw new Error("the harness expects five emails in Lisbon in May?");
const newest = emails.at(-1)!;
const maya = newest.from;
// No signature: tests check the editors' exact text. `&signature=1`: one,
// shown under the reply in a frame of its own.
const identity = {
  ...demoIdentity,
  signature: new URLSearchParams(location.search).has("signature")
    ? "<p>Maya Chen<br>555-0142</p>"
    : null,
};
// `settingsHtml` in session storage: the signature and the vacation reply
// Gmail has, for tests of what their editors read and save. It outlives a
// reload, so a test can open the saved one afresh.
const settingsHtml = () => sessionStorage.getItem("settingsHtml");
const thread = { ...threadOf(lisbon, 7), unread: false, messageCount: 1 };
const message = { ...newest, unread: false };
/** An email's text as paragraphs, repeated so the reader scrolls as with long mail. */
const longBody = (text: string) => {
  const paragraphs = text.split(/\n\s*\n/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`);
  return Array.from({ length: 60 }, (_, i) => paragraphs[i % paragraphs.length]).join("");
};
/**
 * `&find=1`: what each email says about a deposit. The first, closed, has an
 * image (nothing may ask for it until the email opens). The second's only
 * mention is one its own style sheet hides. The last is long, with one
 * mention at its end, in a part folded away, and one off to the right.
 */
const findable: Record<number, string> = {
  10: `<p>The owner wants a <b>dep</b>osit by Friday.</p><img src="https://images.x.example/cabin.png" width="40" height="40">`,
  11: `<style>.pre{display:none}</style><p class="pre">About the deposit</p><p>Count me in.</p><p>The kayak rack</p><p class="pre">kayak</p><p>My kayak</p>`,
  12: `<p>Is there parking? Tomás asked.</p>`,
  13: `<style>@media(max-width:400px){.wide{display:none}}</style><p>I can pay the Deposit tonight.</p><p class="wide">Map of the lake</p>${"<p>We can settle up later.</p>".repeat(60)}`,
  14: `<p>Everyone owes Priya for the deposit.</p>${"<p>See you there.</p>".repeat(60)}<details><summary>Small print</summary><p>The DEPOSIT comes back.</p></details><p style="width:3000px;text-align:right">deposit paid</p>`,
};
const findableDocument = (id: number) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https:"><style>html{overflow-y:hidden;overflow-x:auto}html,body{margin:0}body{font:14px/1.5 sans-serif}</style></head><body>${findable[id] ?? ""}</body></html>`;
const harnessMode = new URLSearchParams(location.search).get("mode");
/** (shell) A search only Gmail can answer: the cache finds nothing for it. */
const GMAIL_ONLY = "from:maya subject:launch";
// `&labels=1` (with `?mode=shell&rows=1`): the account has user labels, one
// hidden and one set not to show on conversations, and the first rows carry
// some of them.
const withLabels = new URLSearchParams(location.search).get("labels") === "1";
// `&inboxRows` (shell): the Inbox lists only what's in it, as Rust's does,
// rather than every row whatever the app changed.
const inboxRows = new URLSearchParams(location.search).has("inboxRows");

// `&trashedRows=1,2`: those rows of the demo's Inbox (by position) are
// wholly in the Trash, as Rust lists one: in the Trash, out of the Inbox.
const trashedRows = new Set(
  (new URLSearchParams(location.search).get("trashedRows") ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number),
);
// `&workRows=1,2` (with `&accounts=2`): those rows of the demo's Inbox (by
// position) belong to the second account, in the list and when opened.
const workRows = new Set(
  (new URLSearchParams(location.search).get("workRows") ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number),
);
const accountOfRow = (i: number) => (workRows.has(i) ? 2 : 1);
/** `&from=alias`: who wrote the first row's email and the reader's. */
const aliasSender =
  new URLSearchParams(location.search).get("from") === "alias"
    ? { name: "Alex Rivera", email: "alex@northwind.example" }
    : null;
const userLabel = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  accountId: 1,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user" as const,
  colorBg: null as string | null,
  colorFg: null as string | null,
  sidebar: "show" as "show" | "showIfUnread" | "hide",
  onConversations: true,
  ...over,
});
const harnessLabels = [
  userLabel(101, "Clients", { colorBg: "#16a766", colorFg: "#ffffff" }),
  userLabel(102, "Receipts"),
  userLabel(103, "Travel", { colorBg: "#fad165", colorFg: "#000000" }),
  userLabel(104, "Archive box", { sidebar: "hide" }),
  userLabel(105, "Quiet", { onConversations: false }),
];
// Row 1: three labels to show (two chips and "+1"); row 2: one shown and
// one that isn't shown on conversations.
const rowLabelIds = [
  [101, 102, 103],
  [103, 105],
];
/** `&contacts=demo`: who compose suggests, and those taken out (newest first). */
const demoContacts = [
  { name: "Priya Raman", email: "priya@x.example", wrote: true },
  { name: "Priya R.", email: "priya.r@y.example", wrote: false },
  { name: "Jordan Park", email: "jordan@x.example", wrote: true },
];
let hiddenContacts: string[] = [];
// Demo mode's templates; `window.__templatesUsed` lists the ones used.
/** `?mode=shell&accounts=2`: a second account, as the demo's work one. */
const workAccount = {
  ...account,
  id: 2,
  email: "alex@northwind.example",
  displayName: "Alex Rivera",
  color: "#e8710a",
};

/** Saved searches (`saved_searches_*`); `&saved=1` starts with two. */
let savedSearches: {
  id: number;
  name: string;
  query: string;
  account: number | null;
  count: "unread" | "all" | "none";
  position: number;
  local: boolean;
}[] =
  new URLSearchParams(location.search).get("saved") === "1"
    ? [
        {
          id: 1,
          name: "Travel",
          query: "in:inbox label:Travel",
          account: null,
          count: "unread",
          position: 1,
          local: true,
        },
        {
          id: 2,
          name: "Attachments",
          query: "has:attachment",
          // With `&accounts=2`, the second account's only: a ring and a cloud.
          account: new URLSearchParams(location.search).get("accounts") === "2" ? 2 : null,
          count: "unread",
          position: 2,
          local: false,
        },
      ]
    : new URLSearchParams(location.search).get("saved") === "marks"
      ? [
          ["Receipts", 2, true],
          ["Follow up", 1, true],
          ["Attachments", 2, false],
          ["Travel", null, true],
          ["Shipping", null, false],
        ].map(([name, owner, local], i) => ({
          id: i + 1,
          name: name as string,
          query: local ? `label:${i + 1}` : `has:attachment label:${i + 1}`,
          account: owner as number | null,
          count: "unread" as const,
          position: i + 1,
          local: local as boolean,
        }))
      : [];
/**
 * Saved searches' counts: 2 each, but for `&saved=marks`, whose first
 * ones have counts of different widths (one saved later gets 2 too).
 */
const savedCounts = new Map<number, number>(
  new URLSearchParams(location.search).get("saved") === "marks"
    ? [
        [1, 248],
        [2, 26],
        [4, 7],
      ]
    : [],
);
let templates = structuredClone(demoTemplates);
/** `?mode=shell`: stars and read states changed by the app, by conversation. */
const shellChanges = new Map<
  number,
  {
    starred?: boolean;
    important?: boolean;
    muted?: boolean;
    unread?: boolean;
    inInbox?: boolean;
    inTrash?: boolean;
    inSpam?: boolean;
  }
>();
/** `?mode=shell`: conversations moved to a label (`threads_move_to_label`),
 * gone from the lists until Undo. */
const movedThreads = new Set<number>();
/** Your reactions sent so far (`message_react`), in the conversation from then on. */
const sentReactions: { on: number; emoji: string }[] = [];

/** A few of the emojis the picker lists, twenty in the first group. */
const EMOJIS = [
  {
    name: "Smileys and emotion",
    emojis: [..."😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙"].map((emoji, i) => ({
      emoji,
      name: `smiley ${i + 1}`,
      words: [],
    })),
  },
  {
    name: "Animals and nature",
    emojis: [
      { emoji: "🦖", name: "T-Rex", words: ["t rex"] },
      { emoji: "🦊", name: "fox", words: ["fox face"] },
    ],
  },
  { name: "Activities", emojis: [{ emoji: "🎉", name: "party popper", words: ["tada"] }] },
];

/** The conversation the app last asked for (`thread_get`). */
let openedThread: number | null = null;
/**
 * The conversation shown in the reader, which a reply, a draft or a
 * summary there belongs to: each conversation asked for is answered with
 * its own ID (`thread_get`), as in the app.
 */
const shownThread = () => openedThread ?? thread.id;
/**
 * `?mode=shell`: emails changed one at a time (an email's own menu), by
 * email, so the conversation asked for again shows it, as Rust's would.
 */
const emailChanges = new Map<
  number,
  {
    unread?: boolean;
    trashed?: boolean;
    inInbox?: boolean;
    labelIds?: number[];
    unsubscribe?: { state: string; kind?: string; at?: number };
  }
>();
/**
 * `&unsubscribe=oneClick|email|website` (with `?mode=shell`): the
 * conversation's newest email is from a mailing list that offers that kind;
 * `unknown`: it was cached before the app kept list headers, and
 * `message_unsubscribe_fill` answers one-click. `&unsubscribeFail=1`: the
 * first try fails. `&unsubscribeFill=held`: the fill keeps its answer
 * (kept at once, as Rust keeps it) until the test calls
 * `window.__releaseFill()`. `window.__setUnsubscribe(id, state)` changes an
 * email's state, as a move to Spam does (then `window.__invalidateAll()`).
 */
const unsubscribeParam = new URLSearchParams(location.search).get("unsubscribe");
let unsubscribeFailed = false;
(
  window as unknown as {
    __setUnsubscribe?: (id: number, state: { state: string }) => void;
  }
).__setUnsubscribe = (id, state) =>
  emailChanges.set(id, { ...emailChanges.get(id), unsubscribe: state });
function withUnsubscribe<T extends { id: number }>(messages: T[]): T[] {
  if (!unsubscribeParam) return messages;
  const last = messages.at(-1)?.id;
  const offer =
    unsubscribeParam === "unknown"
      ? { state: "unknown" }
      : { state: "offered", kind: unsubscribeParam };
  return messages.map((m) => (m.id === last ? { ...m, unsubscribe: offer } : m));
}
// `&conversation=all` (with `?mode=shell`): the conversation has all five emails.
const unreadMode =
  harnessMode === "unread" ||
  harnessMode === "window" ||
  harnessMode === "original" ||
  new URLSearchParams(location.search).get("conversation") === "all";
const colorsMode = new URLSearchParams(location.search).get("colors");
// `&recipients=many`: an email you sent, to a long list (the reader's
// addressing line cuts it off; Details shows everyone).
const recipientsMode = new URLSearchParams(location.search).get("recipients");
const manyPeople = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `${prefix} Person ${i + 1}`,
    email: `${prefix.toLowerCase()}${i + 1}@x.example`,
  }));
// The Bcc of `&recipients=many`'s email, as Gmail keeps it on your sent copy.
const bccPeople = manyPeople("Bcc", 2);
const detail = unreadMode
  ? {
      thread: { ...thread, unread: true, messageCount: 5 },
      // The first three read (and folded), the last two not.
      messages: emails.map((m, i) => ({ ...m, unread: i >= 3 })),
      labels: [],
    }
  : {
      thread,
      messages: [
        recipientsMode === "many"
          ? {
              ...message,
              to: manyPeople("To", 9),
              cc: manyPeople("Cc", 4),
              bcc: new URLSearchParams(location.search).get("bcc") === "known" ? bccPeople : null,
            }
          : message,
      ],
      labels: [],
    };

const onboardingParams = new URLSearchParams(location.search);
/** The made-up Todoist (`todoist_connect` and the `email_task` commands). */
let taskApp: TaskApp | null = onboardingParams.has("todoist") ? "todoist" : null;
const emailTasks: (EmailTask & { messageId: number })[] = [];
/** The ones it didn't take, until their forms are sent again or closed. */
let refusedTasks: RefusedEmailTask[] = [];
const sentTasks = new Map<number, NewEmailTask>();
let leftAsked = false;
/** The made-up calendar, for events made from emails, the same way. */
const emailEvents: (EmailEvent & { messageId: number })[] = [];
let refusedEvents: RefusedEmailEvent[] = [];
const sentEvents = new Map<number, NewEmailEvent>();
let calendarGranted = onboardingParams.get("calendar") !== "0";
const currentSettings = () => answer("settings_get", {}) as object;
/** `?mode=shell`: whether the account was removed (the fake list then answers empty). */
let shellAccountRemoved = false;
const onboardingAccounts =
  harnessMode === "onboarding" ? Number(onboardingParams.get("accounts") ?? 0) : 1;

/**
 * The Subscriptions view (`?mode=shell`): `subscriptions_list` answers these
 * made-up lists, less the ones left (through `message_unsubscribe`, by
 * their newest email), in the accounts asked for. `&subscriptions=0`: none
 * until a fill-in has reported progress. `&subscriptionsFill=1`: a fill-in
 * is under way in account 1, at 0 of 120 emails;
 * `window.__fillStep(done, failed)` reports progress as Rust would.
 * `&subscriptionsFill=error`: starting the fill-in fails.
 * `&readerList=1`: any other email that is unsubscribed from is the first
 * list's (one open in the reader, say).
 */
const subscriptionLists = [
  {
    accountId: 1,
    key: "weekly.paperleaf.example",
    name: "Paperleaf",
    address: "news@news.paperleaf.example",
    count: 23,
    kind: "oneClick",
    messageId: 9101,
  },
  {
    accountId: 2,
    key: "climbers@lists.riverside.example",
    name: "Riverside Climbers",
    address: "climbers@lists.riverside.example",
    count: 7,
    kind: "email",
    messageId: 9102,
  },
  {
    accountId: 1,
    key: "hello@northwindbooks.example",
    name: "Northwind Books",
    address: "hello@northwindbooks.example",
    count: 3,
    kind: "website",
    messageId: 9103,
  },
];
const subscriptionsLeft = new Set<number>();
let subscriptionsFound = false;
const subscriptionsParams = new URLSearchParams(location.search);
const subscriptionsFillEvents = subscriptionsParams.get("subscriptionsFill") === "1";
if (subscriptionsFillEvents)
  (
    window as unknown as {
      __fillStep: (done: number, failed?: boolean) => Promise<void>;
    }
  ).__fillStep = (done, failed = false) => {
    subscriptionsFound = true;
    return emit("subscriptions-fill-event", {
      accountId: 1,
      done,
      total: 120,
      failed,
    });
  };

/** The commands that matter to a test, in the order they were called. */
function record(name: string) {
  const w = window as unknown as { __order?: string[] };
  (w.__order ??= []).push(name);
}

/**
 * File → Import Mail… (`features/import`): a made-up export, and the import
 * it starts. `import_start` records its request as `import_start <json>`; a
 * test moves the import on with `window.__importProgress(patch)`, which
 * sends Rust's progress event with the patch applied (`&importEvents`).
 */
const importEvents = new URLSearchParams(location.search).has("importEvents");
type HarnessImport = Record<string, unknown> & { id: number; state: string };
let importNow: HarnessImport | null = null;
/** The email with no sender was imported anyway (`&importNoSender`). */
let importedAnyway = false;
const IMPORT_MAILBOXES = [
  {
    path: ["Inbox"],
    name: "Inbox",
    emails: 40,
    bytes: 52_000_000,
    tooLarge: 0,
    nestedLabel: null,
    flatLabel: null,
    part: null,
    topInbox: true,
  },
  {
    path: ["Inbox", "Receipts"],
    name: "Receipts",
    emails: 12,
    bytes: 190_000_000,
    tooLarge: 1,
    nestedLabel: "Receipts",
    flatLabel: "Receipts",
    part: null,
    topInbox: false,
  },
  {
    path: ["Inbox", "Clients"],
    name: "Clients",
    emails: 6,
    bytes: 8_000_000,
    tooLarge: 0,
    nestedLabel: "Clients",
    flatLabel: "Clients",
    part: null,
    topInbox: false,
  },
  {
    path: ["Inbox", "Clients", "Fernhill"],
    name: "Fernhill",
    emails: 3,
    bytes: 2_000_000,
    tooLarge: 0,
    nestedLabel: "Clients/Fernhill",
    flatLabel: "Fernhill",
    part: null,
    topInbox: false,
  },
];
/** An import of the chosen mailboxes, just begun. */
function harnessImport(accountId: number, mailboxes: string[][]): HarnessImport {
  const chosen = IMPORT_MAILBOXES.filter((m) =>
    mailboxes.some((p) => p.join("/") === m.path.join("/")),
  );
  return {
    id: 1,
    accountId,
    sourceName: "Exported Mail",
    state: "running",
    pauseReason: null,
    pauseDetail: null,
    waiting: false,
    emails: chosen.reduce((n, m) => n + m.emails, 0),
    done: 0,
    inGmail: 0,
    skipped: 0,
    bytes: 100_000_000,
    bytesDone: 0,
    current: {
      subject: "Your order is on its way",
      from: "Priya Raman",
      date: 1_551_690_000_000,
      bytes: 40_000,
      sent: 0,
    },
    mailboxes: chosen.map((m) => ({
      path: m.path,
      label: m.nestedLabel,
      emails: m.emails,
      done: 0,
      skipped: 0,
    })),
    preparedBytes: 0,
    prepared: true,
    startedAt: Date.now(),
    finishedAt: null,
    // `&importStoredTestRun`: the import is a test run (as kept with it)
    // though the app wasn't started for one.
    testRun: ["importTestRun", "importStoredTestRun"].some((k) =>
      new URLSearchParams(location.search).has(k),
    ),
  };
}
/**
 * `&importHeld=status`, `=start` or `=preview`: that answer, as it stood
 * when asked, waits for `window.__releaseImport()`; `import_status
 * answered` (or `import_start answered`, `import_preview answered`) is
 * recorded once it's given.
 */
function heldImport<T>(name: "status" | "start" | "preview", answer: T): T | Promise<T> {
  if (new URLSearchParams(location.search).get("importHeld") !== name) return answer;
  return new Promise((done) => {
    (window as unknown as { __releaseImport: () => void }).__releaseImport = () => {
      done(answer);
      record(`import_${name} answered`);
    };
  });
}
/** What `import_preview` finds in `source`, by the test's URL. */
function importPreview(source: string) {
  // `&importTooLarge`: a mailbox whose every email is over Gmail's limit.
  if (new URLSearchParams(location.search).has("importTooLarge"))
    return {
      name: "Exported Mail",
      mailboxes: [
        {
          path: ["Inbox", "Scans"],
          name: "Scans",
          emails: 2,
          bytes: 400_000_000,
          tooLarge: 2,
          nestedLabel: "Scans",
          flatLabel: "Scans",
          part: null,
          topInbox: false,
        },
      ],
      stillExporting: 0,
      beside: null,
    };
  // `&importMany`: more mailboxes than the sheet has room for.
  if (new URLSearchParams(location.search).has("importMany"))
    return {
      name: "Exported Mail",
      mailboxes: [
        IMPORT_MAILBOXES[0],
        ...Array.from({ length: 60 }, (_, i) => ({
          ...IMPORT_MAILBOXES[2],
          path: ["Inbox", `Folder ${i + 1}`],
          name: `Folder ${i + 1}`,
          nestedLabel: `Folder ${i + 1}`,
          flatLabel: `Folder ${i + 1}`,
        })),
      ],
      stillExporting: 0,
      beside: null,
    };
  // `&importParts`: one picked mailbox, split by Mail into parts, with
  // other exports beside it and one still being written.
  if (new URLSearchParams(location.search).has("importParts")) {
    // Add all: the folder the picked mailbox is in, with its other exports.
    if (source === "/Users/x/Desktop/Exported Mail")
      return {
        name: "Exported Mail",
        mailboxes: IMPORT_MAILBOXES,
        stillExporting: 0,
        beside: null,
      };
    return {
      name: "Inbox.mbox",
      mailboxes: [
        { ...IMPORT_MAILBOXES[0], path: ["Inbox"] },
        { ...IMPORT_MAILBOXES[0], path: ["Inbox 2"], name: "Inbox", emails: 30, part: 2 },
      ],
      stillExporting: 1,
      beside: { folder: "/Users/x/Desktop/Exported Mail", count: 2 },
    };
  }
  return {
    name: "Exported Mail",
    mailboxes: IMPORT_MAILBOXES,
    stillExporting: 0,
    beside: null,
  };
}

/** The import last closed with Done, for a test's late event about it. */
let importClosed: HarnessImport | null = null;
function sendImport(patch: Record<string, unknown>) {
  const base = importNow ?? importClosed;
  if (!base) return Promise.resolve();
  // As Rust: emails in Gmail follow the done ones unless the patch says
  // otherwise (copies of one email counted once).
  const next = { ...base, ...patch, inGmail: patch.inGmail ?? patch.done ?? base.inGmail };
  if (importNow) importNow = next;
  return emit("import-progress-event", next);
}
(window as unknown as { __importProgress: typeof sendImport }).__importProgress = sendImport;
// `&importRunning`: an import is under way when the app starts.
if (new URLSearchParams(location.search).has("importRunning"))
  importNow = harnessImport(
    1,
    IMPORT_MAILBOXES.map((m) => m.path),
  );

/** `&summary=live`: the AI summary and mail events behave as in the app. */
const summaryLive = new URLSearchParams(location.search).get("summary") === "live";
const mailtoLate = new URLSearchParams(location.search).get("mailto") === "late";
/**
 * `&syncEvents`: the test sends sync status events (`window.__syncStatus`)
 * and presses new-mail notifications (`window.__openNotified`).
 */
const syncEvents = new URLSearchParams(location.search).has("syncEvents");
/** `&syncEvents`, `window.__menuCommand(id)`: a menu bar item chosen, or its
 *  shortcut. */
(window as unknown as { __menuCommand: (id: string) => Promise<void> }).__menuCommand = (id) =>
  emit("menu-command-event", id);
/** `&offerEvents=1` (updates): `window.__offerUpdate(version)` sends Rust's
 *  "update available" event, as a look nobody asked for does. */
const offerEvents = new URLSearchParams(location.search).has("offerEvents");
if (offerEvents)
  (window as unknown as { __offerUpdate?: (v: string) => Promise<void> }).__offerUpdate = (
    version,
  ) => emit("update-available-event", { version });

/**
 * `&codes`: the demo's sign-in code email shows its code in the list, and
 * `window.__arriveCode()` sends that code as new mail does, so its notice
 * shows. Both Copy buttons go through `code_copy`.
 */
const withCodes = new URLSearchParams(location.search).has("codes");
const DEMO_CODE = "482913";
const isCodeEmail = (subject: string) => subject.includes("sign-in code");
if (withCodes)
  (window as unknown as { __arriveCode: () => Promise<void> }).__arriveCode = () => {
    const t = inbox().find((row) => isCodeEmail(row.subject))!;
    return emit("sign-in-code-event", {
      messageId: t.id,
      threadId: t.id,
      accountId: t.accountId,
      code: DEMO_CODE,
      sender: t.senders[0]?.name ?? "",
      subject: t.subject,
    });
  };
/** Made up, about the demo's Lisbon conversation: several lines tall. */
const SUMMARY = [
  "- Maya suggests a long weekend in Lisbon in May and asks who can come.",
  "- Priya can join from the Thursday; Jordan is still checking flights.",
  "- They lean toward an apartment in Alfama over a hotel near the river.",
  "- Maya will book once everyone confirms their dates by Friday.",
].join("\n");

if (summaryLive)
  (window as unknown as { __mailChanged: () => Promise<void> }).__mailChanged = () =>
    emit("mail-changed-event", { accountId: 1, draftsOnly: false });

/**
 * Mail changed elsewhere (an email moved to Spam, say): what quotes and
 * reopened drafts follow is read again, with no change in the editor.
 */
(window as unknown as { __mailMoved: () => Promise<void> }).__mailMoved = () =>
  emit("mail-changed-event", { accountId: 1, draftsOnly: false });

/**
 * The account's sync status changes, as Rust reports it
 * (`&syncEvents`, then `window.__syncStatus("authError")`): Google signing
 * it out, and a sync pass working again after sign-in.
 */
(window as unknown as { __syncStatus: (status: string) => Promise<void> }).__syncStatus = (
  status,
) =>
  emit("sync-status-event", {
    accountId: 1,
    status,
    errorKind: status === "authError" ? "auth" : null,
    errorMessage: null,
    lastSyncAt: Date.now(),
  });

/**
 * A notification is clicked, or its Reply button pressed (`&syncEvents`):
 * it waits in `window.__notificationWaiting` for `notification_opened_take`,
 * as in Rust. A test sets that before the page loads for one that started
 * the app.
 */
type Notified = { threadId: number; reply: boolean; order: number };
let notifiedPresses = 0;
const notifiedWindow = window as unknown as {
  __notificationWaiting?: Notified | null;
  __holdNotified?: boolean;
  __releaseNotified?: () => void;
  __openNotified: (threadId: number, reply?: boolean) => Promise<void>;
};
notifiedWindow.__openNotified = (threadId, reply = false) => {
  notifiedWindow.__notificationWaiting = { threadId, reply, order: ++notifiedPresses };
  return emit("notification-opened-event");
};

/** The saved reply's email (`window.__savedReply`). */
const SAVED_REPLY = 99_002;

/** What Rust says once Google no longer accepts this copy's client. */
const RETIRED = {
  kind: "client_retired",
  message: "An update is required to keep signing in to Google.",
};

const keptRows = (): Record<string, string> =>
  JSON.parse(sessionStorage.getItem("kept") ?? "{}") as Record<string, string>;

type FakeImageRule = {
  policy: string;
  sender: { email: string; name: string | null } | null;
};

/**
 * The image rule the fake Rust side answers for quotes and reopened
 * drafts. For an email: `window.__imageRule`, or images loading by default
 * for Maya. For none (the email isn't here): the default in Settings,
 * `window.__defaultImageRule`, or loading.
 */
const imageRule = (source: number | null): FakeImageRule => {
  const w = window as unknown as {
    __imageRule?: FakeImageRule;
    __defaultImageRule?: FakeImageRule;
  };
  if (source === null) return w.__defaultImageRule ?? { policy: "loadedByDefault", sender: null };
  return (
    w.__imageRule ?? {
      policy: "loadedByDefault",
      sender: { email: maya.email, name: maya.name },
    }
  );
};
const ruleLoads = (rule: FakeImageRule) =>
  rule.policy === "loadedByDefault" || rule.policy === "loadedForSender";

/** The fake Rust side's answer to each command. */

/** (shell) The demo's Inbox rows, with what the app changed. */
const shellRows = () => shellRowsPlain().map((t) => ({ ...t, nudge: nudgeOf(t.id) }));

/**
 * `&nudges=1` (with `&rows=1`): the second conversation needs a reply, and
 * the third waits for an answer, until dismissed (`nudge_dismiss`) or
 * turned off (`settings_set`). `=snippet`: the first is only so by Gmail's
 * snippet, and ends once its email's text is read (`message_open`).
 */
let nudgesOn = { reply: true, waiting: true };
let nudgeTextRead = false;
// One moment, as an email's date is the same each time it's read.
const nudgesFrom = Date.now();
const nudgesDismissed = new Set<number>();
/** `&suspicion=…`: the warnings dismissed. */
const suspicionsDismissed = new Set<number>();
const nudgeOf = (id: number) => {
  const at = inbox().findIndex((t) => t.id === id);
  // The reader's own email, so opening it is reading the nudge's text.
  const messageId = at === 1 ? detail.messages.at(-1)!.id : id * 1000 + 1;
  if (at === 1 ? !nudgesOn.reply || nudgeTextRead : !nudgesOn.waiting) return null;
  if (!onboardingParams.has("nudges") || (at !== 1 && at !== 2) || nudgesDismissed.has(messageId))
    return null;
  const kind = at === 1 ? ("reply" as const) : ("waiting" as const);
  return { kind, messageId, at: nudgesFrom - (at === 1 ? 3.5 : 5.5) * 86_400_000 };
};

const shellRowsPlain = () =>
  inbox().map((t, i) => ({
    ...t,
    ...(withLabels ? { labelIds: rowLabelIds[i] ?? [] } : {}),
    ...(withCodes && isCodeEmail(t.subject) ? { signInCode: DEMO_CODE } : {}),
    ...(trashedRows.has(i) ? { inTrash: true, inInbox: false } : {}),
    ...(aliasSender && i === 0 ? { senders: [{ ...aliasSender, unread: t.unread }] } : {}),
    accountId: accountOfRow(i),
    ...shellChanges.get(t.id),
  }));

/**
 * Rust's answer to a change to conversations (`ThreadsChanged`).
 * `window.__refuseThreads = [ids]`: Gmail refuses those conversations, each
 * once, and takes the rest, as it can when it takes each on its own; with
 * every one refused, the change fails, as Rust's does. A request refuses
 * only its own (each account sends its own). `window.__threadsSent`
 * records each change (`what`, the flag it sets) and the conversations it
 * changed: `archived=true:3,5` (none for a change refused outright).
 * `before` is each one as the faked Rust side has it now, so a command asks
 * this first and changes it after.
 */
function threadsChanged(ids: number[], what: string) {
  const w = window as unknown as {
    __refuseThreads?: number[];
    __threadsSent?: string[];
  };
  const refused = ids.filter((id) => w.__refuseThreads?.includes(id));
  w.__refuseThreads = w.__refuseThreads?.filter((id) => !refused.includes(id));
  const changed = ids.filter((id) => !refused.includes(id));
  const error = { kind: "network", message: "Gmail refused the change" };
  if (refused.length > 0 && changed.length === 0) throw error;
  (w.__threadsSent ??= []).push(`${what}:${changed.join(",")}`);
  return {
    changed,
    refused,
    error: refused.length > 0 ? error : null,
    before: shellRows()
      .filter((t) => ids.includes(t.id))
      .map(({ id, unread, starred, inInbox, inTrash, inSpam, muted, important }) => ({
        thread: id,
        unread,
        starred,
        inInbox,
        inTrash,
        inSpam,
        muted,
        important,
      })),
    labels: [],
    moved: [],
  };
}

/**
 * `&paid`: the license as the onboarding sees it, changed by activating.
 * `&license=<state>` (shell): a paid build whose account signed in on the
 * paid route, with its license in that state (`active`, `unverified`,
 * `refused`, `ended`, `endedRefused` or `none`); `&deactivate=fails`:
 * removing this computer fails; `&freeAccounts`: the accounts
 * are on the free route (the user's own client); `&limit=<n>|none`: the computers the license
 * covers (5 by default); `&licenseUnread`: reading the license fails; `&activate=held`: an accepted key waits for
 * `window.__releaseActivate()`; `&paused`: the account's sync stopped for
 * want of a license.
 */
const shellLicense = onboardingParams.get("license");
const shellLimit = onboardingParams.get("limit");
const DAY = 86_400_000;
let harnessLicense = {
  available: onboardingParams.has("paid") || shellLicense !== null,
  state: shellLicense ?? "none",
  until:
    shellLicense === "unverified" || shellLicense === "refused"
      ? Date.now() + 3 * DAY
      : (null as number | null),
  displayKey: shellLicense && shellLicense !== "none" ? "****1F37" : (null as string | null),
  // Freemius doesn't give the buyer's address.
  email: null,
  deviceLimit:
    shellLicense && shellLicense !== "none" && shellLimit !== "none"
      ? Number(shellLimit ?? 5)
      : (null as number | null),
  checkedAt: shellLicense && shellLicense !== "none" ? Date.now() : (null as number | null),
  checkout: onboardingParams.get("checkout") !== "0",
  price: onboardingParams.has("price") ? { monthly: "$3", yearly: "$30" } : null,
  portal: true,
};

// Switching route (`route_switch`): the client the shell's accounts are on
// (`&freeAccounts`: the user's own), and those waiting to sign in on it.
// `&switch=fails`: leaving the license fails.
let shellClient = onboardingParams.has("freeAccounts") ? "default" : "paid";
const movingIds = new Set<number>();
/** A made-up picture: a square of one color, as a `data:` URL. */
function squarePicture(fill: string): string {
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${fill}"/></svg>`,
    )
  );
}
/** The personal account's profile picture with `&photos=demo`. */
const OWN_PICTURE = squarePicture("#e76f51");

/** Accounts whose notifications are off (`account_set_notifications`). */
const silencedIds = new Set<number>();
/**
 * What each account notifies about (`account_set_notify_about`), and the
 * people who notify. `&notify=people`: the second account is on People, as
 * in demo mode, with the demo's people listed. (`&notify=1`: every account on
 * the Inbox, and no one listed.) With `&wrote=maya`, you've written to Maya.
 */
const notifyAbout = new Map<number, string>(
  onboardingParams.get("notify") === "people" ? [[workAccount.id, "people"]] : [],
);
let notifyPeople = {
  writtenTo: true,
  people: onboardingParams.get("notify") === "people" ? demoNotifyPeople : [],
};
/** Accounts left out of All accounts (`account_set_in_all`). */
const leftOutIds = new Set<number>();
/** Accounts turned off (`account_set_active`). */
const offIds = new Set<number>();

const shellAccounts = () => {
  const list =
    shellAccountRemoved || onboardingParams.get("accounts") === "0"
      ? []
      : onboardingParams.get("accounts") === "2"
        ? [account, workAccount]
        : [account];
  // `&photos=demo`: the personal account has a Google profile picture.
  const pictured = (
    onboardingParams.get("photos") === "demo"
      ? list.map((a) => (a.id === account.id ? { ...a, avatarUrl: OWN_PICTURE } : a))
      : list
  ).map((a) => ({
    ...a,
    notifications: !silencedIds.has(a.id),
    notifyAbout: notifyAbout.get(a.id) ?? "inbox",
    inAll: !leftOutIds.has(a.id),
    active: !offIds.has(a.id),
  }));
  // `&calendar=0`, until an account signs in again.
  const allowed = calendarGranted
    ? pictured
    : pictured.map((a) => ({ ...a, missingPermissions: ["calendar" as const] }));
  return shellLicense === null
    ? allowed
    : allowed.map((a) => ({
        ...a,
        oauthClient: shellClient,
        moving: movingIds.has(a.id),
      }));
};

// `window.__setLicenseState(state)`: a check changed the license's state
// (then `window.__invalidateAll()`).
(window as unknown as { __setLicenseState: (state: string) => void }).__setLicenseState = (
  state,
) => {
  harnessLicense = { ...harnessLicense, state };
};

const answer = (cmd: string, args: unknown): unknown => {
  switch (cmd) {
    case "license_status":
      if (onboardingParams.has("licenseUnread")) throw { kind: "database", message: "locked" };
      return harnessLicense;
    case "license_activate": {
      const key = String((args as { key: string }).key);
      if (key.includes("UNKNOWN"))
        throw {
          kind: "license",
          message: "This license key wasn't recognized. Check that it was copied in full.",
        };
      if (key.includes("LIMIT"))
        throw {
          kind: "license",
          message:
            "This license can't be used on this computer. It may already be in use on as many computers as it allows, or it may no longer be active.",
        };
      if (key.includes("OFFLINE")) throw { kind: "network", message: "network error" };
      const accept = () => {
        harnessLicense = {
          ...harnessLicense,
          state: "active",
          until: Date.now() + 7 * 86_400_000,
          displayKey: "****0001",
          deviceLimit: 3,
          checkedAt: Date.now(),
        };
        return harnessLicense;
      };
      if (onboardingParams.get("activate") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseActivate?: () => void }).__releaseActivate = () =>
            done(accept());
        });
      return accept();
    }
    case "license_deactivate":
      record("license_deactivate");
      if (onboardingParams.get("deactivate") === "fails")
        throw { kind: "database", message: "database error" };
      harnessLicense = {
        ...harnessLicense,
        state: "none",
        until: null,
        displayKey: null,
        email: null,
        deviceLimit: null,
        checkedAt: null,
      };
      return harnessLicense;
    case "sync_now":
      record(`sync_now:${JSON.stringify((args as { accountIds: unknown }).accountIds)}`);
      return null;
    case "account_add": {
      const { paid, loginHint } = args as {
        paid: boolean | null;
        loginHint: string | null;
      };
      record(`account_add:${String(paid)}`);
      if (onboardingParams.has("retired")) throw RETIRED;
      // An account waiting to move signs in on the new route.
      const moved = () => {
        const found = shellAccounts().find((a) => a.email === loginHint && a.moving);
        if (!found) return null;
        record(`moved:${found.email}`);
        movingIds.delete(found.id);
        return { ...found, moving: false };
      };
      // `&signIn=held`: the browser sign-in stays open until the test calls
      // `window.__releaseSignIn()`.
      if (onboardingParams.get("signIn") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseSignIn?: () => void }).__releaseSignIn = () =>
            done(moved());
        });
      // Only a sign-in to that account covers its calendar.
      if (loginHint === account.email) calendarGranted = true;
      return moved() ?? shellAccounts().find((a) => a.email === loginHint) ?? null;
    }
    case "account_add_cancel":
      record("account_add_cancel");
      return null;
    case "route_switch": {
      const paid = (args as { paid: boolean }).paid;
      record(`route_switch:${paid}`);
      if (paid && !["active", "unverified", "refused"].includes(harnessLicense.state))
        throw {
          kind: "license",
          message: "Activate a license key on this computer before signing in this way.",
        };
      if (!paid) {
        if (onboardingParams.get("switch") === "fails")
          throw { kind: "database", message: "database error" };
        harnessLicense = {
          ...harnessLicense,
          state: "none",
          displayKey: null,
          email: null,
        };
      }
      shellClient = paid ? "paid" : "default";
      for (const a of shellAccounts()) movingIds.add(a.id);
      return shellAccounts();
    }
    case "license_renew": {
      record("license_renew");
      if (onboardingParams.get("browser") === "0")
        return Promise.reject({ kind: "other", message: "could not open the browser" });
      // `&renew=checkout`: the license has ended, so its own checkout opens.
      // `&renew=nothing`: the store says it's good again. Otherwise the portal.
      // `&renew=held`: the portal, once the test calls `__releaseRenew()`.
      const renew = onboardingParams.get("renew") ?? "portal";
      if (renew === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseRenew: () => void }).__releaseRenew = () =>
            done("portal");
        });
      return renew;
    }
    case "license_open":
      record(`license_open:${String((args as { page: string }).page)}`);
      // `&browser=0`: the browser can't be opened.
      if (onboardingParams.get("browser") === "0")
        return Promise.reject({
          kind: "other",
          message: "could not open the browser",
        });
      // `&browser=held`: each answer waits for `__releaseBrowser(n)`, the
      // nth call's (from 0), in whatever order the test picks. With `false`
      // too, that call couldn't open the browser.
      if (onboardingParams.get("browser") === "held") {
        const w = window as unknown as {
          __browserHeld?: ((opened: boolean) => void)[];
          __releaseBrowser?: (n: number, opened?: boolean) => void;
        };
        const held = (w.__browserHeld ??= []);
        w.__releaseBrowser = (n, opened = true) => held[n]?.(opened);
        return new Promise((done, fail) =>
          held.push((opened) =>
            opened ? done(null) : fail({ kind: "other", message: "could not open the browser" }),
          ),
        );
      }
      return null;
    case "oauth_setup":
      return {
        configured: onboardingParams.has("configured"),
        clientFilePath: "/Users/you/Library/Application Support/app/google-oauth-client.json",
        problem: null,
      };
    case "oauth_client_save":
      record("oauth_client_save");
      // As Rust's check: a Web client is refused, with the reason.
      if (String((args as { text: string }).text).includes('"web"'))
        throw {
          kind: "invalid",
          message: 'This is a "Web application" client.',
        };
      return {
        clientId: "1234-abc.apps.googleusercontent.com",
        projectId: "mail-k3x9qa",
      };
    case "sync_status_list": {
      const signedOutHere = harnessMode === "signedout" || onboardingParams.has("signedOut");
      // `window.__synced = true`: the first sync finishes mid-test (then
      // `window.__invalidateAll()`).
      const synced =
        onboardingParams.has("synced") || !!(window as unknown as { __synced?: boolean }).__synced;
      // `&paused`: the paid route stopped for want of a license, as Rust
      // reports it.
      if (onboardingParams.has("paused"))
        return [
          {
            accountId: account.id,
            status: "error",
            errorKind: "license",
            errorMessage: "The paid option's license has ended on this computer.",
            lastSyncAt: Date.now(),
          },
        ];
      // `&retired`: Google no longer accepts this copy's client.
      if (onboardingParams.has("retired") && shellAccounts().length > 0)
        return [
          {
            accountId: account.id,
            status: "error",
            errorKind: "client_retired",
            errorMessage: RETIRED.message,
            lastSyncAt: Date.now(),
          },
        ];
      return [
        {
          accountId: account.id,
          // `?mode=signedout`, or `&signedOut` in the shell: Google ended
          // this account's sign-in.
          // `&synced=1`: its first sync is done, so empty views say what
          // they are ("All caught up"), not "Getting your mail…".
          status: signedOutHere ? "authError" : synced ? "idle" : "syncing",
          errorKind: signedOutHere ? "auth" : null,
          errorMessage: null,
          lastSyncAt: synced ? Date.now() : null,
        },
      ];
    }
    case "app_info": {
      const info = {
        iconChoices: [],
        version: "0.1.0",
        // Settings → Accounts' color choices (made-up colors).
        accountColors: settingsMode()
          ? ["#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6"]
          : [],
      };
      // `&appInfo=held`: the answer waits for `window.__releaseAppInfo()`.
      if (new URLSearchParams(location.search).get("appInfo") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseAppInfo?: () => void }).__releaseAppInfo = () =>
            done(info);
        });
      return info;
    }
    case "third_party_notices": {
      // `&notices=missing`: a build without the file; `&notices=fail`: it can't be read.
      const notices = new URLSearchParams(location.search).get("notices");
      if (notices === "missing") return null;
      if (notices === "fail") throw { kind: "other", message: "Permission denied (os error 13)" };
      return NOTICES;
    }
    case "update_check": {
      const found = new URLSearchParams(location.search).get("update");
      if (found === "error")
        throw {
          kind: "other",
          message: "Couldn’t reach the update server. Check your connection and try again.",
        };
      if (found === "none") return null;
      // `window.__holdCheck = true`: the look waits for `__releaseCheck()`.
      const h = window as unknown as {
        __holdCheck?: boolean;
        __releaseCheck?: () => void;
      };
      if (h.__holdCheck)
        return new Promise((done) => (h.__releaseCheck = () => done({ version: "0.2.0" })));
      return new Promise((done) => setTimeout(() => done({ version: "0.2.0" }), 150));
    }
    case "import_status":
      return heldImport("status", importNow);
    case "import_choose":
      // `&importParts`: one mailbox picked, inside the export's folder.
      return new URLSearchParams(location.search).has("importParts")
        ? "/Users/x/Desktop/Exported Mail/Inbox.mbox"
        : "/Users/x/Desktop/Exported Mail";
    case "import_test_run":
      // `&importTestRun`: the app was started for test runs.
      return new URLSearchParams(location.search).has("importTestRun");
    case "import_preview": {
      const { source } = args as { source: string };
      record(`import_preview ${source}`);
      return heldImport("preview", importPreview(source));
    }
    case "import_start": {
      const { request } = args as {
        request: { accountId: number; mailboxes: string[][]; options: unknown };
      };
      record(
        `import_start ${JSON.stringify({ accountId: request.accountId, mailboxes: request.mailboxes, options: request.options })}`,
      );
      importNow = harnessImport(request.accountId, request.mailboxes);
      // `&importEarly`: the import's first event comes before this answer,
      // which then says where it stood when it began (older).
      if (new URLSearchParams(location.search).has("importEarly")) {
        const first = importNow;
        return sendImport({ done: 3, bytesDone: 9_000_000 }).then(() => first);
      }
      return heldImport("start", importNow);
    }
    case "import_pause":
      record("import_pause");
      void sendImport({ state: "paused", pauseReason: "asked" });
      return null;
    case "import_resume":
      record("import_resume");
      void sendImport({ state: "running", pauseReason: null });
      return null;
    case "import_stop":
      record("import_stop");
      // As Rust: a paused import has no run to send the event; the stop is
      // only written, for `import_status` to say.
      if (importNow?.state === "paused")
        importNow = { ...importNow, state: "stopped", finishedAt: Date.now(), current: null };
      else void sendImport({ state: "stopped", finishedAt: Date.now(), current: null });
      return null;
    case "import_dismiss":
      record("import_dismiss");
      importClosed = importNow;
      importNow = null;
      return null;
    case "import_skipped":
      return [
        {
          id: 7,
          mailbox: ["Inbox", "Receipts"],
          subject: "Scans from the open house",
          from: "Jordan Park",
          date: 1_551_690_000_000,
          bytes: 180_000_000,
          reason: "tooLarge",
          detail: null,
        },
        // `&importNoSender`: one more, with no From line, until it's
        // imported anyway.
        ...(new URLSearchParams(location.search).has("importNoSender") && !importedAnyway
          ? [
              {
                id: 8,
                mailbox: ["Inbox"],
                subject: "Minutes from Tuesday",
                from: null,
                date: 1_551_690_000_000,
                bytes: 12_000,
                reason: "noSender",
                detail: null,
              },
            ]
          : []),
      ];
    case "import_with_stand_in":
      record(`import_with_stand_in ${(args as { item: number }).item}`);
      importedAnyway = true;
      void sendImport({ state: "running", finishedAt: null });
      return 1;
    case "import_save_email":
      record(`import_save_email ${(args as { item: number }).item}`);
      return "Scans from the open house.eml";
    case "whats_new_page": {
      const { version } = args as { version: string };
      record(`whats_new_page ${version}`);
      const how = new URLSearchParams(location.search).get("page");
      const asked = ((window as unknown as { __pageAsked?: number }).__pageAsked =
        ((window as unknown as { __pageAsked?: number }).__pageAsked ?? 0) + 1);
      if (how === "missing") return null;
      if (how === "fail" || (how === "failonce" && asked === 1))
        throw { kind: "network", message: "error sending request" };
      return "/tests/browser/fixtures/whats-new.html";
    }
    case "whats_new_at_start": {
      // `&start=page`: this start owes the page and found it; `&start=held`:
      // the answer waits for `window.__releaseStart()`. As the app does, every
      // ask gets the page until `whats_new_shown`.
      record("whats_new_at_start");
      const how = new URLSearchParams(location.search).get("start");
      const w = window as unknown as { __startShown?: boolean; __releaseStart?: () => void };
      if (!how || w.__startShown) return null;
      const url = "/tests/browser/fixtures/whats-new.html";
      if (how === "held") return new Promise((done) => (w.__releaseStart = () => done(url)));
      return url;
    }
    case "whats_new_shown":
      // Noted with whether the sheet was on screen when it was said.
      (window as unknown as { __startShown?: boolean }).__startShown = true;
      record(`whats_new_shown ${document.querySelector("dialog[open]") ? "open" : "closed"}`);
      return null;
    case "link_open":
      // `&link=fail`: the system couldn't open it.
      if (new URLSearchParams(location.search).get("link") === "fail")
        throw { kind: "other", message: "could not open the link" };
      // Opened in the browser in the app; here only noted, in order.
      record(`link_open ${(args as { url: string }).url}`);
      return null;
    case "update_download":
      record("update_download");
      // `&download=held`: it waits for `__releaseDownload()`.
      if (new URLSearchParams(location.search).get("download") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseDownload: () => void }).__releaseDownload = () =>
            done(null);
        });
      return null;
    case "update_install":
      record("update_install");
      if (new URLSearchParams(location.search).get("install") === "fail")
        throw { kind: "other", message: "The update failed." };
      // The real app restarts here, so this never answers.
      return new Promise(() => {});
    case "identities_list":
      // `&alias=1`: a second address on the account, as demo mode's
      // templates send from (`alex@northwind.example`).
      if (new URLSearchParams(location.search).has("alias"))
        return [
          identity,
          {
            ...identity,
            email: "alex@northwind.example",
            isPrimary: false,
            isDefault: false,
            signature: "<p>Alex Rivera, Northwind</p>",
          },
        ];
      // `&workAddress=1` (with `&accounts=2`): the second account's address too.
      if (onboardingParams.has("workAddress"))
        return [identity, { ...identity, accountId: workAccount.id, email: workAccount.email }];
      // `&ownServer`: the address sends through a mail server of its own.
      return [
        {
          ...identity,
          signature: settingsHtml() ?? identity.signature,
          smtp: onboardingParams.has("ownServer"),
        },
      ];
    case "signature_set": {
      const { html } = args as { html: string };
      sessionStorage.setItem("settingsHtml", html);
      return html;
    }
    case "contacts_list":
      // `&contacts=demo`: the demo's people, less those taken out.
      if (new URLSearchParams(location.search).get("contacts") === "demo")
        return demoContacts.filter((c) => !hiddenContacts.includes(c.email.toLowerCase()));
      return [];
    case "contact_photos":
      // `&photos=demo`: Maya has a photo in the personal account; nobody
      // else has one.
      if (new URLSearchParams(location.search).get("photos") === "demo")
        return [{ id: 1, accountId: account.id, email: "maya@chen.example" }];
      return [];
    case "contact_photo":
      // A made-up picture: a teal square, drawn round by the app.
      return (args as { id: number }).id === 1 ? squarePicture("#2a9d8f") : null;
    case "contacts_hide":
    case "contacts_unhide": {
      // `&contacts-save=fail`: the database refuses the change.
      if (new URLSearchParams(location.search).get("contacts-save") === "fail")
        throw { kind: "db", message: "database is full" };
      // By address in lower case, as Rust keeps them.
      const email = (args as { email: string }).email.trim().toLowerCase();
      hiddenContacts = hiddenContacts.filter((e) => e !== email);
      if (cmd === "contacts_hide") hiddenContacts.unshift(email);
      return null;
    }
    case "contacts_hidden":
      return hiddenContacts;
    case "templates_list":
      return templates.toSorted((a, b) => a.name.localeCompare(b.name));
    case "template_used": {
      const id = (args as { id: number }).id;
      record(`template_used ${id}`);
      templates = templates.map((t) => (t.id === id ? { ...t, usedAt: Date.now() } : t));
      return null;
    }
    case "template_create":
    case "template_update": {
      const { id, input } = args as {
        id?: number;
        input: (typeof templates)[number];
      };
      const saved = {
        ...input,
        id: id ?? Math.max(0, ...templates.map((t) => t.id)) + 1,
        usedAt: null,
      };
      templates = [...templates.filter((t) => t.id !== saved.id), saved];
      // What was saved, for a test to read (`__savedTemplate`).
      (window as unknown as { __savedTemplate?: unknown }).__savedTemplate = input;
      return saved;
    }
    // Saved searches, kept here as Rust keeps them. `&saved=1` (shell)
    // starts with one, for every account. A search is "local" (answered
    // from the cache) unless it uses `has:`, as Rust decides for real.
    case "saved_searches_list":
      return savedSearches.toSorted((a, b) => a.position - b.position);
    case "saved_search_counts":
      // `window.__holdCounts`: counts asked for from then on never come.
      if ((window as unknown as { __holdCounts?: boolean }).__holdCounts)
        return new Promise(() => {});
      return savedSearches
        .filter((f) => f.local)
        .map((f) => ({ id: f.id, count: savedCounts.get(f.id) ?? 2 }));
    case "nudge_counts": {
      const kinds = shellRows().map((t) => t.nudge?.kind);
      return [
        {
          accountId: 1,
          reply: kinds.filter((k) => k === "reply").length,
          waiting: kinds.filter((k) => k === "waiting").length,
        },
      ];
    }
    case "nudge_dismiss": {
      const a = args as { messageId: number; dismissed: boolean };
      record(`nudge_dismiss:${a.dismissed}`);
      // `window.__refuseNudge = true`: the next one fails to save.
      const w = window as unknown as { __refuseNudge?: boolean };
      if (w.__refuseNudge) {
        w.__refuseNudge = false;
        throw { kind: "db", message: "database is locked" };
      }
      if (a.dismissed) nudgesDismissed.add(a.messageId);
      else nudgesDismissed.delete(a.messageId);
      return null;
    }
    case "message_suspicion": {
      const id = (args as { messageId: number }).messageId;
      const kind = new URLSearchParams(location.search).get("suspicion");
      if (!kind) return null;
      record(`message_suspicion:${id}`);
      const w = window as unknown as {
        __knownSender?: boolean;
        __holdSuspicion?: boolean;
        __releaseSuspicion?: () => void;
      };
      if (w.__holdSuspicion && id === detail.messages.at(-1)!.id) {
        // What it was when asked, as a slow answer would be.
        w.__holdSuspicion = false;
        const old = answer(cmd, args);
        w.__holdSuspicion = true;
        const before = w.__releaseSuspicion;
        return new Promise((done) => {
          w.__releaseSuspicion = () => {
            w.__holdSuspicion = false;
            before?.();
            done(old);
          };
        });
      }
      if (w.__knownSender) return null;
      if (kind === "none" || id !== detail.messages.at(-1)!.id || suspicionsDismissed.has(id))
        return null;
      if (kind === "imitates")
        return { kind, domain: "harb0rbank.example", known: "harborbank.example" };
      // Links aren't judged until the list headers are known.
      if (unsubscribeParam === "unknown" && !emailChanges.get(id)?.unsubscribe) return null;
      return kind === "link"
        ? { kind, shown: "harborbank.example", goesTo: "signin-check.example" }
        : {
            kind: "link",
            shown: `${"customer-account-services-".repeat(2)}north.example`,
            goesTo: `${"secure-sign-in-verification-".repeat(2)}desk.example`,
          };
    }
    case "message_suspicion_dismiss": {
      const a = args as { messageId: number; dismissed: boolean };
      record(`message_suspicion_dismiss:${a.messageId}:${a.dismissed}`);
      const w = window as unknown as { __refuseSuspicion?: boolean };
      if (w.__refuseSuspicion) {
        w.__refuseSuspicion = false;
        throw { kind: "db", message: "database is locked" };
      }
      if (a.dismissed) suspicionsDismissed.add(a.messageId);
      else suspicionsDismissed.delete(a.messageId);
      return null;
    }
    case "search_is_local":
      return !(args as { query: string }).query.includes("has:");
    case "saved_search_rename":
    case "saved_search_set_search": {
      // Rust's own check: a search longer than 1000 characters is refused.
      const a = args as {
        id: number;
        name?: string;
        query?: string;
        account?: number | null;
      };
      if ((a.query?.length ?? 0) > 1000)
        throw { kind: "invalid", message: "That search is too long." };
      const old = savedSearches.find((f) => f.id === a.id)!;
      const saved =
        cmd === "saved_search_rename"
          ? { ...old, name: a.name!.trim() }
          : {
              ...old,
              query: a.query!.trim(),
              account: a.account ?? null,
              local: !a.query!.includes("has:"),
            };
      savedSearches = savedSearches.map((f) => (f.id === a.id ? saved : f));
      return saved;
    }
    case "saved_search_create": {
      const { id, input } = args as {
        id?: number;
        input: { name: string; query: string; account: number | null };
      };
      const old = savedSearches.find((f) => f.id === id);
      const saved = {
        id: id ?? Math.max(0, ...savedSearches.map((f) => f.id)) + 1,
        name: input.name.trim(),
        query: input.query.trim(),
        account: input.account,
        count: old?.count ?? ("unread" as const),
        position: old?.position ?? savedSearches.length + 1,
        local: !input.query.includes("has:"),
      };
      savedSearches = [...savedSearches.filter((f) => f.id !== saved.id), saved];
      return saved;
    }
    case "saved_search_delete": {
      const id = (args as { id: number }).id;
      const gone = savedSearches.find((f) => f.id === id);
      savedSearches = savedSearches.filter((f) => f.id !== id);
      return gone;
    }
    case "saved_search_restore": {
      const { folder } = args as { folder: (typeof savedSearches)[number] };
      savedSearches = [...savedSearches, folder];
      return null;
    }
    case "template_delete":
      templates = templates.filter((t) => t.id !== (args as { id: number }).id);
      return null;
    case "compose_outside_rule": {
      // So a test can tell the rule was asked for (and has an answer).
      (window as unknown as { __outsideRuleAsked?: boolean }).__outsideRuleAsked = true;
      const work = new URLSearchParams(location.search).get("outside") === "work";
      return {
        workspace: work,
        domains: [account.email.split("@")[1]!.toLowerCase()],
        known: work ? ["sam@okafor.example"] : [],
      };
    }
    case "accounts_list":
      if (harnessMode === "shell" || harnessMode === "window") return shellAccounts();
      return onboardingAccounts || onboardingParams.get("settings") === "accounts" ? [account] : [];
    case "account_set_notifications": {
      const { accountId, on } = args as { accountId: number; on: boolean };
      record(`account_set_notifications:${accountId}:${on}`);
      if (on) silencedIds.delete(accountId);
      else silencedIds.add(accountId);
      return shellAccounts().find((a) => a.id === accountId);
    }
    case "account_set_notify_about": {
      const { accountId, about } = args as { accountId: number; about: string };
      record(`account_set_notify_about:${accountId}:${about}`);
      notifyAbout.set(accountId, about);
      return shellAccounts().find((a) => a.id === accountId);
    }
    case "accounts_set_notify_about":
      record(`accounts_set_notify_about:${(args as { about: string }).about}`);
      for (const a of [account, workAccount])
        notifyAbout.set(a.id, (args as { about: string }).about);
      return null;
    case "notify_about_defaults":
      record("notify_about_defaults");
      notifyAbout.clear();
      notifyPeople = { ...notifyPeople, writtenTo: true };
      return null;
    case "notify_people_get":
      return notifyPeople;
    case "notify_people_add": {
      const { person } = args as { person: { name: string | null; email: string } };
      const others = notifyPeople.people.filter((p) => !sameEmail(p.email, person.email));
      return (notifyPeople = { ...notifyPeople, people: [...others, person] });
    }
    case "notify_people_remove": {
      const { email } = args as { email: string };
      const people = notifyPeople.people.filter((p) => !sameEmail(p.email, email));
      return (notifyPeople = { ...notifyPeople, people });
    }
    case "notify_people_set_written_to":
      return (notifyPeople = { ...notifyPeople, writtenTo: (args as { on: boolean }).on });
    case "wrote_to":
      return (
        onboardingParams.get("wrote") === "maya" &&
        (args as { email: string }).email === "maya@chen.example"
      );
    case "account_set_in_all": {
      const { accountId, on } = args as { accountId: number; on: boolean };
      record(`account_set_in_all:${accountId}:${on}`);
      if (on) leftOutIds.delete(accountId);
      else leftOutIds.add(accountId);
      return shellAccounts().find((a) => a.id === accountId);
    }
    case "account_set_active": {
      const { accountId, on } = args as { accountId: number; on: boolean };
      // `window.__failSwitch = true`: refused, as Rust refuses the only one on.
      if ((window as unknown as { __failSwitch?: boolean }).__failSwitch)
        throw { kind: "invalid", message: "At least one account has to stay on" };
      record(`account_set_active:${accountId}:${on}`);
      if (on) offIds.delete(accountId);
      else offIds.add(accountId);
      return shellAccounts().find((a) => a.id === accountId);
    }
    case "account_remove":
      record("account_remove");
      shellAccountRemoved = true;
      return { revoked: true };
    case "category_counts": {
      if (!categoriesMode) return [];
      // `&countsDelay=ms`: the counts answer late, as on a slow start.
      const delay = Number(new URLSearchParams(location.search).get("countsDelay") ?? 0);
      if (delay) return new Promise((done) => setTimeout(() => done(categoryCounts()), delay));
      return categoryCounts();
    }
    case "threads_list":
      // A saved search's list (by its ID) or a draft's (by its text) is
      // recorded with its accounts, so a test can tell what it asked for
      // (`window.__order`). A text with `from:maya` lists only Maya's
      // conversations, so a test can see the list follow the text.
      {
        const q = (
          args as {
            query: ListArgs & { accounts: { kind: string; ids?: number[] } };
          }
        ).query;
        const v = q.view as unknown as {
          kind: string;
          query?: string;
          id?: number;
          text?: string;
        };
        // A search for exactly `no-results` finds nothing (until a test
        // sets `window.__noResultsFound`: then Maya's conversations, as if
        // mail arrived), and one for exactly `from:maya` only Maya's
        // conversations (search-keys.spec).
        if (v.kind === "search" && harnessMode === "shell" && v.text === "no-results")
          return {
            threads: (window as unknown as { __noResultsFound?: boolean }).__noResultsFound
              ? inbox().filter((t) =>
                  t.senders.some((s: { name?: string | null }) => s.name?.startsWith("Maya")),
                )
              : [],
            nextCursor: null,
          };
        // One for `from:maya subject:launch` finds nothing in the cache
        // (`subject:` is Gmail's to answer), then Maya's conversations
        // once Gmail has been searched for it (`threads_load_older`).
        if (v.kind === "search" && harnessMode === "shell" && v.text === GMAIL_ONLY)
          return {
            threads: (window as unknown as { __gmailFound?: boolean }).__gmailFound
              ? inbox().filter((t) =>
                  t.senders.some((s: { name?: string | null }) => s.name?.startsWith("Maya")),
                )
              : [],
            nextCursor: null,
          };
        if (v.kind === "search" && harnessMode === "shell" && v.text === "from:maya")
          return {
            threads: inbox().filter((t) =>
              t.senders.some((s: { name?: string | null }) => s.name?.startsWith("Maya")),
            ),
            nextCursor: null,
          };
        const scope = q.accounts.ids?.join(",") ?? "all";
        const text =
          v.kind === "savedSearch"
            ? savedSearches.find((f) => f.id === v.id)?.query
            : v.kind === "savedSearchDraft"
              ? v.query
              : undefined;
        if (v.kind === "search") record(`threads_list search:${v.text} ${scope}`);
        if (v.kind === "savedSearch") record(`threads_list savedSearch:${v.id} ${scope}`);
        if (v.kind === "savedSearchDraft")
          record(`threads_list savedSearchDraft:${v.query} ${scope}`);
        // `is:unread`: only the rows still unread, as the app marks them
        // (and with `in:inbox`, only those still in the Inbox).
        if (text?.includes("is:unread") && harnessMode === "shell")
          return {
            threads: inbox()
              .map((t) => ({ ...t, ...shellChanges.get(t.id) }))
              .filter((t) => t.unread && (!text.includes("in:inbox") || t.inInbox !== false)),
            nextCursor: null,
          };
        if (text?.includes("from:maya") && harnessMode === "shell")
          return {
            threads: inbox().filter((t) =>
              t.senders.some((s: { name?: string | null }) => s.name?.startsWith("Maya")),
            ),
            nextCursor: null,
          };
      }
      // `&categories=…`: a category of the Inbox lists its own mail, and
      // the plain Inbox all of it (unsplit), so a flash of it would show.
      // Each list asked for is recorded (`window.__order`).
      if (categoriesMode) {
        const view = (args as { query: ListArgs }).query.view;
        record(`threads_list ${view.kind}:${view.category ?? view.label ?? ""}`);
        if (view.kind === "inboxCategory")
          return { threads: inCategory(view.category!), nextCursor: null };
        if (view.kind === "system" && view.label === "inbox")
          return {
            threads: categorized().map((c) => c.thread),
            nextCursor: null,
          };
      }
      // `?mode=shell&rows=1`: the demo's Inbox, for every view and search.
      // `window.__rows = true` turns them on mid-test, as if mail arrived;
      // `window.__rowsIn = ["archive", …]` only in those views (a system
      // label, or the view's kind).
      if (
        harnessMode === "shell" &&
        (onboardingParams.has("rows") ||
          (window as unknown as { __rows?: boolean }).__rows ||
          inRowsView(args))
      ) {
        const view = (args as { query: ListArgs }).query.view;
        const inInboxOnly = inboxRows && view.kind === "system" && view.label === "inbox";
        // One the app reported as spam is only in Spam, as in Rust's lists.
        const spamToo = view.kind === "search" || (view.kind === "system" && view.label === "spam");
        return {
          threads: shellRows().filter(
            (t) =>
              !movedThreads.has(t.id) &&
              (!inInboxOnly || t.inInbox !== false) &&
              (view.kind !== "toReply" || t.nudge?.kind === "reply") &&
              (view.kind !== "waiting" || t.nudge?.kind === "waiting") &&
              (spamToo || !shellChanges.get(t.id)?.inSpam),
          ),
          nextCursor: null,
        };
      }
      return { threads: [], nextCursor: null };
    case "threads_kept": {
      // The rows a list kept after they were read, as they are now: the
      // demo's Inbox with what the app changed, not those in the Trash.
      const ids = new Set((args as { ids: number[] }).ids);
      return inbox()
        .filter((t) => ids.has(t.id))
        .map((t) => ({ ...t, ...shellChanges.get(t.id) }))
        .filter((t) => !t.inTrash);
    }
    case "threads_set_trashed":
    case "threads_set_spam": {
      const { threadIds, ...flag } = args as { threadIds: number[] } & Record<string, unknown>;
      const what = Object.entries(flag)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",");
      const result = threadsChanged(threadIds, what);
      // As Rust: Trash and Spam leave the Inbox; only Not spam goes back.
      for (const id of result.changed) {
        const now = shellChanges.get(id) ?? {};
        if (typeof flag["trashed"] === "boolean") {
          now.inTrash = flag["trashed"];
          if (flag["trashed"]) now.inInbox = false;
        }
        if (typeof flag["spam"] === "boolean") {
          now.inSpam = flag["spam"];
          now.inInbox = !flag["spam"];
        }
        shellChanges.set(id, now);
      }
      if (flag["spam"] !== true) return result;
      // An email a conversation, with what the report changed on it.
      const rows = new Map(shellRows().map((t) => [t.id, t]));
      return {
        ...result,
        moved: result.before
          .filter((b) => result.changed.includes(b.thread))
          .map((b) => ({
            thread: b.thread,
            account: rows.get(b.thread)?.accountId ?? 1,
            gmailMessageId: `m${b.thread * 1000 + 1}`,
            added: b.inSpam ? [] : ["SPAM"],
            removed: b.inInbox === false ? [] : ["INBOX"],
          })),
      };
    }
    case "threads_set_starred":
    case "threads_set_important":
    case "threads_set_archived":
    case "threads_set_muted":
    case "threads_set_read": {
      // Kept, so the list asked for again shows the change, as Rust's would.
      const a = args as {
        threadIds: number[];
        starred?: boolean;
        important?: boolean;
        read?: boolean;
        archived?: boolean;
        muted?: boolean;
      };
      if (a.read !== undefined) record(`threads_set_read:${a.threadIds.join(",")}:${a.read}`);
      if (a.archived !== undefined)
        record(`threads_set_archived:${a.threadIds.join(",")}:${a.archived}`);
      // `window.__refuseThreadChange = true`: Gmail refuses the next change
      // to conversations, and nothing changes (Rust has put its cache back).
      const refuse = window as unknown as { __refuseThreadChange?: boolean };
      if (refuse.__refuseThreadChange) {
        refuse.__refuseThreadChange = false;
        throw { kind: "network", message: "Gmail refused the change" };
      }
      const result = threadsChanged(
        a.threadIds,
        Object.entries({
          starred: a.starred,
          important: a.important,
          read: a.read,
          archived: a.archived,
          muted: a.muted,
        })
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(","),
      );
      for (const id of result.changed) {
        const now = shellChanges.get(id) ?? {};
        if (a.starred !== undefined) now.starred = a.starred;
        if (a.important !== undefined) now.important = a.important;
        if (a.read !== undefined) now.unread = !a.read;
        if (a.archived !== undefined) now.inInbox = !a.archived;
        if (a.muted !== undefined) now.muted = a.muted;
        // Mute archives too, as Rust's `set_muted` does.
        if (a.muted) now.inInbox = false;
        // Move to Inbox takes a conversation wholly in the Trash out of it,
        // as Rust's `set_archived` does (`&trashedRows`).
        if (a.archived === false && trashedRows.has(inbox().findIndex((t) => t.id === id)))
          now.inTrash = false;
        shellChanges.set(id, now);
      }
      return result;
    }
    case "threads_change_labels": {
      // As Rust: each label goes on (or off) every email of the
      // conversation, and the answer names the emails that changed, for
      // Undo. The conversation last opened has the demo's emails, with the
      // labels the app gave them; any other has two emails of its own
      // (its ID times 1000, plus 1 and 2), so Undo's changes to it show.
      const a = args as {
        threadIds: number[];
        add: number[];
        remove: number[];
      };
      record(`threads_change_labels:${a.threadIds.join(",")}`);
      // Which labels, for the label picker's tests.
      const w = window as unknown as { __labelsChanged?: number[] };
      (w.__labelsChanged ??= []).push(...a.add, ...a.remove);
      const result = threadsChanged(a.threadIds, "labels");
      const changed: {
        thread: number;
        label: number;
        added: boolean;
        messages: number[];
        alreadyOn: boolean;
      }[] = [];
      for (const id of result.changed) {
        const ids: number[] =
          id === openedThread
            ? detail.messages.map((m: { id: number }) => m.id)
            : [id * 1000 + 1, id * 1000 + 2];
        const has = (m: number, l: number) => (emailChanges.get(m)?.labelIds ?? []).includes(l);
        for (const label of a.add) {
          const messages = ids.filter((m) => !has(m, label));
          const alreadyOn = messages.length < ids.length;
          if (messages.length)
            changed.push({
              thread: id,
              label,
              added: true,
              messages,
              alreadyOn,
            });
        }
        for (const label of a.remove) {
          const messages = ids.filter((m) => has(m, label));
          if (messages.length)
            changed.push({
              thread: id,
              label,
              added: false,
              messages,
              alreadyOn: false,
            });
        }
        for (const m of ids) {
          const now = emailChanges.get(m) ?? {};
          const own = (now.labelIds ?? []).filter((l) => !a.remove.includes(l));
          now.labelIds = [...own, ...a.add.filter((l) => !own.includes(l))];
          emailChanges.set(m, now);
        }
      }
      return { ...result, labels: changed };
    }
    case "label_create": {
      const { accountId, name } = args as { accountId: number; name: string };
      record(`label_create ${name}`);
      return {
        id: 900,
        accountId,
        gmailLabelId: "Label_900",
        name,
        kind: "user",
        colorBg: null,
        colorFg: null,
        sidebar: "show",
        onConversations: true,
      };
    }
    case "threads_move_to_label": {
      // Two emails a conversation.
      const a = args as { threadIds: number[]; label: number };
      const result = threadsChanged(a.threadIds, `moved=${a.label}`);
      for (const id of result.changed) movedThreads.add(id);
      return {
        ...result,
        moved: result.changed.flatMap((id) =>
          [1, 2].map((n) => ({
            thread: id,
            account: 1,
            gmailMessageId: `m${id * 1000 + n}`,
            added: [`Label_${a.label}`],
            removed: ["INBOX"],
          })),
        ),
      };
    }
    case "threads_undo_move": {
      // `window.__refuseThreadChange = true`: Gmail refuses this one.
      const refuse = window as unknown as { __refuseThreadChange?: boolean };
      if (refuse.__refuseThreadChange) {
        refuse.__refuseThreadChange = false;
        throw { kind: "network", message: "Gmail refused the change" };
      }
      const { moved } = args as {
        moved: { thread: number; gmailMessageId: string; added: string[]; removed: string[] }[];
      };
      record(`threads_undo_move:${moved.map((m) => m.gmailMessageId).join(",")}`);
      for (const m of moved) {
        movedThreads.delete(m.thread);
        const now = shellChanges.get(m.thread) ?? {};
        if (m.added.includes("SPAM")) now.inSpam = false;
        if (m.removed.includes("INBOX")) now.inInbox = true;
        shellChanges.set(m.thread, now);
      }
      return null;
    }
    case "messages_set_read":
    case "messages_set_trashed":
    case "messages_change_labels": {
      const a = args as {
        messageIds: number[];
        read?: boolean;
        trashed?: boolean;
        toInbox?: boolean;
        add?: number[];
        remove?: number[];
      };
      record(
        `${cmd}:${a.messageIds.join(",")}` +
          (a.trashed === undefined ? "" : `:trashed=${a.trashed},inbox=${a.toInbox}`),
      );
      // `window.__refuseEmailChange = true`: Gmail refuses the next email
      // change, and nothing changes (Rust has put its cache back).
      const refuse = window as unknown as { __refuseEmailChange?: boolean };
      if (refuse.__refuseEmailChange) {
        refuse.__refuseEmailChange = false;
        throw { kind: "network", message: "Gmail refused the change" };
      }
      for (const id of a.messageIds) {
        const now = emailChanges.get(id) ?? {};
        if (a.read !== undefined) now.unread = !a.read;
        if (a.trashed !== undefined) {
          now.trashed = a.trashed;
          if (a.trashed) now.inInbox = false;
          else if (a.toInbox) now.inInbox = true;
        }
        if (a.add || a.remove) {
          const own = (now.labelIds ?? []).filter((l) => !a.remove?.includes(l));
          now.labelIds = [...own, ...(a.add ?? []).filter((l) => !own.includes(l))];
        }
        emailChanges.set(id, now);
      }
      return null;
    }
    case "threads_load_older": {
      // As Rust with no account to ask: nothing older, and not an error.
      // `window.__olderFailsIn = ["draft", …]`: in those views Gmail fails,
      // and the list shows "Try again".
      const fails = (window as unknown as { __olderFailsIn?: string[] }).__olderFailsIn;
      const view = (args as { view?: { kind: string; label?: string; query?: string } }).view;
      // What Gmail is asked for, for a test to read (`window.__order`).
      if (view?.kind === "savedSearchDraft" || view?.kind === "savedSearch")
        record(`threads_load_older ${view.kind}:${view.query ?? ""}`);
      if (fails && view && fails.includes(view.label ?? view.kind))
        return { added: 0, exhausted: false, failed: 1 };
      // Gmail's search for `GMAIL_ONLY` finds Maya's conversations, and
      // for any other text nothing. `window.__holdGmailSearch()` holds a
      // search's answer until the test calls `window.__releaseGmailSearch()`.
      if (view?.kind === "search") {
        const g = window as unknown as {
          __gmailHeld?: (() => void)[];
          __gmailFound?: boolean;
        };
        const gmailAnswer = () => {
          if ((view as { text?: string }).text !== GMAIL_ONLY)
            return { added: 0, exhausted: true, failed: 0 };
          g.__gmailFound = true;
          return { added: 2, exhausted: true, failed: 0 };
        };
        const held = g.__gmailHeld;
        if (held) return new Promise((done) => held.push(() => done(gmailAnswer())));
        return gmailAnswer();
      }
      return { added: 0, exhausted: true, failed: 0 };
    }
    case "text_copy":
      record(`text_copy:${(args as { text: string }).text}`);
      return null;
    case "page_selection_set":
      record(`page_selection_set:${(args as { selected: boolean }).selected}`);
      return null;
    case "code_copy":
      record(`code_copy:${(args as { code: string }).code}`);
      return null;
    case "notification_opened_take": {
      const waiting = notifiedWindow.__notificationWaiting ?? null;
      notifiedWindow.__notificationWaiting = null;
      // `window.__holdNotified = true`: the next one taken arrives only when
      // the test calls `window.__releaseNotified()`.
      if (notifiedWindow.__holdNotified) {
        notifiedWindow.__holdNotified = false;
        return new Promise((done) => {
          notifiedWindow.__releaseNotified = () => done(waiting);
        });
      }
      return waiting;
    }
    case "mailto_take": {
      // `&mailto=late`: a link arrives just after the app's first take,
      // its event sent at once, before the app may be listening (Rust's
      // queue and event, as when a link comes in while the window starts).
      // Later takes hand it over.
      const w = window as unknown as { __mailtoQueue?: unknown[] };
      if (mailtoLate && !w.__mailtoQueue) {
        w.__mailtoQueue = [
          {
            to: ["maya@x.example"],
            cc: [],
            bcc: [],
            subject: "Sent from a link",
            body: "",
          },
        ];
        void emit("mailto-event", null);
        return [];
      }
      return w.__mailtoQueue?.splice(0) ?? [];
    }
    case "labels_list":
      return withLabels ? harnessLabels : [];
    case "label_palette":
      return ["#000000", "#4a86e8", "#16a766", "#fad165"];
    case "label_set_color":
    case "label_set_sidebar":
    case "label_set_on_conversations": {
      // Recorded with what it changed; the label changes as Rust's would.
      const a = args as {
        labelId: number;
        color?: string | null;
        sidebar?: string;
        show?: boolean;
      };
      record(`${cmd} ${a.labelId} ${JSON.stringify(a.color ?? a.sidebar ?? a.show ?? null)}`);
      const l = harnessLabels.find((x) => x.id === a.labelId)!;
      if (cmd === "label_set_color") {
        l.colorBg = a.color ?? null;
        l.colorFg = a.color ? "#ffffff" : null;
      }
      if (cmd === "label_set_sidebar") l.sidebar = a.sidebar as typeof l.sidebar;
      if (cmd === "label_set_on_conversations") l.onConversations = a.show!;
      return null;
    }
    case "vacation_set": {
      const { accountId, settings } = args as {
        accountId: number;
        settings: { enabled: boolean; bodyHtml: string };
      };
      sessionStorage.setItem("settingsHtml", settings.bodyHtml);
      return {
        accountId,
        state: {
          kind: "ready",
          settings,
          canLimitToDomain: false,
          active: settings.enabled,
        },
      };
    }
    case "vacation_list": {
      // `&vacation=on`: the responder is on, so the banner shows above the list.
      const on = new URLSearchParams(location.search).get("vacation") === "on";
      // A one-line reply, so most of the message box is empty.
      return [
        {
          accountId: account.id,
          state: {
            kind: "ready",
            settings: {
              enabled: on,
              subject: "Away",
              bodyHtml: settingsHtml() ?? "<p>Back Monday</p>",
              bodyText: "Back Monday",
              contactsOnly: false,
              domainOnly: false,
              start: null,
              end: null,
            },
            canLimitToDomain: false,
            active: on,
          },
        },
      ];
    }
    case "rules_list": {
      const count = Number(new URLSearchParams(location.search).get("rules") ?? 1);
      return [
        {
          accountId: account.id,
          state: {
            kind: "ready",
            rules: Array.from({ length: count }, (_, i) => ({
              accountId: account.id,
              filterId: `f${i + 1}`,
              criteria: {
                from: i === 0 ? "news@x.example" : `news${i + 1}@x.example`,
                to: "",
                subject: "",
                hasWords: "",
                doesntHave: "",
                hasAttachment: false,
                size: null,
              },
              actions: {
                skipInbox: true,
                markRead: true,
                star: false,
                labels: [],
                neverSpam: false,
                trash: false,
                importance: "leave",
              },
            })),
          },
        },
      ];
    }
    case "mcp_setup":
      return {
        program: "/Applications/Example.app/Contents/MacOS/example",
        claudeCodeCommand:
          "claude mcp add example -- /Applications/Example.app/Contents/MacOS/example --mcp",
        claudeCodeInstalled: true,
        claudeCodeConnected: false,
        claudeDesktopConnected: false,
      };
    case "settings_set":
      (window as unknown as { __savedSettings?: unknown }).__savedSettings = (
        args as { settings: unknown }
      ).settings;
      nudgesOn = (args as { settings: { nudges?: typeof nudgesOn } }).settings.nudges ?? nudgesOn;
      return null;
    case "settings_defaults":
      return settingsDefaults;
    case "settings_get":
      // The Settings pages need every setting: Rust's defaults, kept
      // current by a core test. Elsewhere only what the modes rely on.
      // `&keepRunning`: Windows' "Keep running when the window closes" on.
      if (settingsMode() || onboardingParams.has("nudges") || onboardingParams.has("notify"))
        return {
          ...settingsDefaults,
          taskApp,
          nudges: nudgesOn,
          keepRunning: onboardingParams.has("keepRunning"),
        };
      // `&categories=…`: Inbox categories on, every category shown;
      // `&settingsDelay=ms`: answered late, as on a slow start.
      if (categoriesMode) {
        const settings = {
          ai: { writingProvider: "apple" },
          inboxCategories: [
            {
              accountId: account.id,
              on: true,
              shown: ["promotions", "social", "updates", "forums"],
            },
          ],
        };
        const delay = Number(new URLSearchParams(location.search).get("settingsDelay") ?? 0);
        return delay ? new Promise((done) => setTimeout(() => done(settings), delay)) : settings;
      }
      return {
        taskApp,
        // `&fill=apple`: AI fills in a task's form.
        ai: { writingProvider: "apple", fillProvider: onboardingParams.get("fill") },
        // `&autoCheck=off`: looks for updates only when asked.
        autoCheckUpdates: onboardingParams.get("autoCheck") !== "off",
      };
    case "ai_status":
      // Settings pages: every kind of row (connected, not installed), so
      // their buttons are there to measure.
      if (settingsMode())
        return [
          { provider: "apple", state: "ready", account: null },
          { provider: "chatgpt", state: "ready", account: "maya@x.example" },
          { provider: "claude", state: "notInstalled" },
        ];
      // `&ai=none`: Windows with no AI set up (Apple Intelligence can't be there).
      return [
        {
          provider: "apple",
          state:
            new URLSearchParams(location.search).get("ai") === "none" ? "unsupported" : "ready",
          account: null,
        },
      ];
    case "ai_rewrite": {
      // Shouts the selection back, so a test can see what was sent.
      const text = (args as { text: string }).text.toUpperCase();
      return new Promise((done) => setTimeout(() => done({ text, html: `<p>${text}</p>` }), 300));
    }
    case "ai_write": {
      // A made-up answer, a moment later as from a model, so the panel
      // grows as it would with a real one.
      const text = "Hi Maya,\n\nSounds good, I'll confirm by Friday.\n\nThanks.";
      const html = "<p>Hi Maya,</p><p>Sounds good, I'll confirm by Friday.</p><p>Thanks.</p>";
      return new Promise((done) => setTimeout(() => done({ text, html, subject: null }), 600));
    }
    case "ai_translate": {
      // Marks the text with the language asked for.
      const { text, target } = args as { text: string; target: string };
      const out = `[${target}] ${text}`;
      return {
        text: out,
        html: `<p>${out}</p>`,
        source: "en",
        by: "Apple Translation",
      };
    }
    case "ai_translation_languages":
      // `&languages=many`: more than its menu shows at once.
      if (new URLSearchParams(location.search).get("languages") === "many")
        return ["ar", "da", "de", "el", "es", "fi", "fr", "it", "ja", "ko", "nl", "pl", "pt", "sv"];
      return ["de", "fr", "fr-CA"];
    // Todoist, made up (`&todoist=1` starts connected). What's asked of it is
    // recorded; `__failTask(kind, message)` refuses the next task sent, and
    // `&unsent=waiting` or `maybe` starts with one an earlier run left.
    case "todoist_connect":
      // `__failConnect`: the next one ends with this message.
      if ((window as unknown as { __failConnect?: string }).__failConnect) {
        const w = window as unknown as { __failConnect?: string };
        const refusal = { kind: "task_app", message: w.__failConnect };
        w.__failConnect = undefined;
        throw refusal;
      }
      taskApp = "todoist";
      return { ...currentSettings(), taskApp };
    case "todoist_disconnect":
      taskApp = null;
      return { ...currentSettings(), taskApp };
    case "todoist_connect_cancel":
      return null;
    case "email_task_add": {
      const { task, replaces } = args as { task: NewEmailTask; replaces: number | null };
      record(`email_task_add ${JSON.stringify(task)}`);
      refusedTasks = refusedTasks.filter((t) => t.id !== replaces);
      const { messageId, title, due } = task;
      const id = sentTasks.size + 1;
      sentTasks.set(id, task);
      emailTasks.push({ messageId, id, app: "todoist", title, due, canOpen: false });
      return emailTasks.at(-1);
    }
    case "email_task_undo": {
      const { id } = args as { id: number };
      record(`email_task_undo ${id}`);
      const at = emailTasks.findIndex((t) => t.id === id && !t.canOpen);
      if (at >= 0) emailTasks.splice(at, 1);
      return at >= 0;
    }
    case "email_task_send": {
      const { id } = args as { id: number };
      record(`email_task_send ${id}`);
      const at = emailTasks.findIndex((t) => t.id === id);
      const w = window as unknown as { __failTask?: { kind: string; message: string } };
      const refused = w.__failTask;
      if (refused) {
        w.__failTask = undefined;
        emailTasks.splice(at, 1);
        const task = sentTasks.get(id)!;
        refusedTasks.push({ id, task, threadId: openedThread ?? 1, error: refused.message });
        if (refused.kind === "task_app_signed_out") taskApp = null;
        throw refused;
      }
      if (at >= 0) emailTasks[at]!.canOpen = true;
      return null;
    }
    case "email_task_forget": {
      const { id } = args as { id: number };
      record(`email_task_forget ${id}`);
      refusedTasks = refusedTasks.filter((t) => t.id !== id);
      return null;
    }
    case "email_task_open":
      record(`email_task_open ${(args as { id: number }).id}`);
      return null;
    case "email_tasks": {
      const { messageId } = args as { messageId: number };
      return emailTasks
        .filter((t) => t.messageId === messageId)
        .map(({ id, app, title, due, canOpen }) => ({ id, app, title, due, canOpen }));
    }
    case "email_tasks_unsent": {
      const left = new URLSearchParams(location.search).get("unsent");
      if (left === "maybe" && !leftAsked) {
        leftAsked = true;
        const task = { messageId: 1, title: "Call Priya", due: null, notes: "At noon", link: true };
        const error = "This may already be in Todoist. Check there before adding it again.";
        refusedTasks.push({ id: 90, task, threadId: 1, error });
      }
      return { waiting: left === "waiting" ? [90] : [], refused: [...refusedTasks] };
    }
    // Events: `__failEvent` refuses the next one sent (`__failSignIn`: all
    // of them, for the account's sign-in), `&unsent=event` starts with one an earlier run left,
    // and `&calendar=0` is an account whose sign-in doesn't cover the
    // calendar. `&start=held`: the people and text the form starts with come
    // when the test calls `__startEvent()`. `&refused=held`: every event is
    // refused, and the first one's conversation loads when the test calls
    // `__releaseThreads()`.
    case "email_event_start": {
      const start = {
        guests: [
          { name: "Jordan Park", email: "jordan@x.example" },
          { name: null, email: "priya@x.example" },
        ],
        notes: "Let’s meet at the trailhead on Saturday at 10.",
      };
      if (new URLSearchParams(location.search).get("start") !== "held") return start;
      return new Promise((done) => {
        (window as unknown as { __startEvent?: () => void }).__startEvent = () => done(start);
      });
    }
    case "email_event_add": {
      const { event, replaces } = args as { event: NewEmailEvent; replaces: number | null };
      record(`email_event_add ${JSON.stringify(event)}`);
      refusedEvents = refusedEvents.filter((e) => e.id !== replaces);
      const { messageId, title, date, lastDate, hours, place } = event;
      const id = sentEvents.size + 1;
      sentEvents.set(id, event);
      emailEvents.push({ messageId, id, title, date, lastDate, hours, place, canOpen: false });
      return emailEvents.at(-1);
    }
    case "email_event_undo": {
      const { id } = args as { id: number };
      record(`email_event_undo ${id}`);
      const at = emailEvents.findIndex((e) => e.id === id && !e.canOpen);
      if (at >= 0) emailEvents.splice(at, 1);
      return at >= 0;
    }
    case "email_event_send": {
      const { id } = args as { id: number };
      record(`email_event_send ${id}`);
      const at = emailEvents.findIndex((e) => e.id === id);
      const w = window as unknown as {
        __failEvent?: string;
        __failSignIn?: boolean;
        __holdThreads?: boolean;
      };
      if (new URLSearchParams(location.search).get("refused") === "held") {
        w.__failEvent = "Couldn’t reach Google Calendar.";
        if (id === 1) w.__holdThreads = true;
      }
      if (w.__failSignIn) w.__failEvent ??= "Your Google sign-in has ended.";
      if (w.__failEvent) {
        const error = w.__failEvent;
        w.__failEvent = undefined;
        emailEvents.splice(at, 1);
        refusedEvents.push({
          id,
          event: sentEvents.get(id)!,
          threadId: openedThread ?? 1,
          error,
          needsSignIn: w.__failSignIn ?? false,
        });
        throw { kind: "network", message: error };
      }
      if (at >= 0) emailEvents[at]!.canOpen = true;
      return null;
    }
    case "email_event_forget": {
      const { id } = args as { id: number };
      record(`email_event_forget ${id}`);
      refusedEvents = refusedEvents.filter((e) => e.id !== id);
      return null;
    }
    case "email_event_open":
      record(`email_event_open ${(args as { id: number }).id}`);
      return null;
    case "email_events": {
      const { messageId } = args as { messageId: number };
      return emailEvents
        .filter((e) => e.messageId === messageId)
        .map(({ id, title, date, lastDate, hours, place, canOpen }) => ({
          id,
          title,
          date,
          lastDate,
          hours,
          place,
          canOpen,
        }));
    }
    case "email_events_unsent":
      return {
        waiting: new URLSearchParams(location.search).get("unsent") === "event" ? [90] : [],
        refused: [...refusedEvents],
      };
    case "ai_event_fields":
      record("ai_event_fields");
      return new Promise((done) => {
        (window as unknown as { __fillEvent?: (fields: EventFields) => void }).__fillEvent = done;
      });
    case "ai_cancel":
      record(`ai_cancel ${(args as { requestId: number }).requestId}`);
      return null;
    case "ai_task_fields":
      record("ai_task_fields");
      // Answers when the test says.
      return new Promise((done) => {
        (window as unknown as { __fillTask?: (fields: TaskFields) => void }).__fillTask = done;
      });
    case "ai_reply_ideas": {
      // A moment later, as from a model, so the stand-ins show first.
      const ideas = ["Say yes", "Ask for details"];
      // `&ideas=held`: when the test says, however long it takes to look.
      if (new URLSearchParams(location.search).get("ideas") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseIdeas?: () => void }).__releaseIdeas = () => done(ideas);
        });
      return new Promise((done) => setTimeout(() => done(ideas), 800));
    }
    case "thread_get": {
      openedThread = (args as { threadId: number }).threadId;
      ((window as unknown as { __askedThreads?: number[] }).__askedThreads ??= []).push(
        openedThread,
      );
      // `window.__holdThreads = true`: the next conversation asked for
      // answers only when the test calls `window.__releaseThreads()`, so the
      // last one stays up, dimmed, as while a slow one loads.
      const w = window as unknown as {
        __holdThreads?: boolean;
        __releaseThreads?: () => void;
      };
      if (w.__holdThreads) {
        w.__holdThreads = false;
        return new Promise((done) => {
          w.__releaseThreads = () => done(answer(cmd, args));
        });
      }
      // `window.__goneThreads = [id, …]`: those conversations are gone from
      // the cache, as after Clear the cache (then `window.__invalidateAll()`).
      const gone = (window as unknown as { __goneThreads?: number[] }).__goneThreads;
      if (gone?.includes((args as { threadId: number }).threadId))
        throw { kind: "not_found", message: "not found: thread" };
      // `window.__droppedMessages = [id, …]`: those emails are gone, as
      // after a sync deleted them elsewhere (then `window.__invalidateAll()`).
      const dropped = (window as unknown as { __droppedMessages?: number[] }).__droppedMessages;
      const kept = dropped
        ? {
            ...detail,
            messages: detail.messages.filter((m) => !dropped.includes(m.id)),
          }
        : detail;
      // `window.__newReply = true`: another email has come in since, unread.
      const last = kept.messages.at(-1)!;
      const came = (window as unknown as { __newReply?: boolean }).__newReply
        ? [{ ...last, id: 99_001, unread: true, draft: false }]
        : [];
      // `window.__savedReply = true`: a reply to it is saved in Drafts.
      const saved = (window as unknown as { __savedReply?: boolean }).__savedReply
        ? [{ ...last, id: SAVED_REPLY, unread: false, draft: true }]
        : [];
      const reacted = sentReactions
        .filter((r) => kept.messages.some((m) => m.id === r.on))
        .map((_, i) => ({ ...last, id: 99_100 + i, from: me, to: [last.from], unread: false }));
      const messages = withUnsubscribe([...kept.messages, ...came, ...reacted, ...saved]).map(
        (m) => ({
          ...m,
          ...(aliasSender
            ? {
                from: aliasSender,
                to: [{ name: "Maya Chen", email: "maya@chen.example" }, aliasSender],
              }
            : {}),
          ...emailChanges.get(m.id),
          // `window.__reactions = { [email]: { emoji, on } }`: that email is one
          // of Gmail's reactions, on the email `on`.
          reaction:
            (window as unknown as { __reactions?: Record<number, unknown> }).__reactions?.[m.id] ??
            sentReactions.filter((r) => kept.messages.some((e) => e.id === r.on))[m.id - 99_100] ??
            null,
        }),
      );
      const shown = {
        ...kept,
        messages,
        thread: { ...kept.thread, unread: messages.some((m) => m.unread) },
      };
      // Answered as the conversation asked for, so moving to another one
      // (j/k) shows a different conversation, and a change to an email
      // shows in the reader before Gmail answers, as in the app. Read or
      // unread as its row is, so opening an unread one marks it read
      // (Settings → Viewing), as in the app.
      const id = (args as { threadId: number }).threadId;
      const at = inbox().findIndex((t) => t.id === id);
      const row = inbox()[at];
      const accountId = at < 0 ? 1 : accountOfRow(at);
      // Its account is off: gone, as in Rust (`query::thread_detail`).
      if (offIds.has(accountId)) throw { kind: "not_found", message: "not found: thread" };
      const unread = shellChanges.get(id)?.unread ?? row?.unread ?? detail.thread.unread;
      return {
        ...shown,
        thread: {
          ...detail.thread,
          id,
          unread,
          nudge: nudgeOf(id),
          muted: shellChanges.get(id)?.muted ?? detail.thread.muted,
          inInbox: shellChanges.get(id)?.inInbox ?? row?.inInbox ?? detail.thread.inInbox,
          accountId,
        },
      };
    }
    case "message_unsubscribe_fill": {
      // Kept, as Rust keeps what Gmail said.
      const id = (args as { messageId: number }).messageId;
      record(`message_unsubscribe_fill:${id}`);
      const offer = { state: "offered", kind: "oneClick" };
      // Nothing is known until Gmail answers, unless a test has said (it
      // moved to Spam meanwhile).
      const known = () => emailChanges.set(id, { unsubscribe: offer, ...emailChanges.get(id) });
      if (new URLSearchParams(location.search).get("unsubscribeFill") === "held")
        return new Promise((done) => {
          (window as unknown as { __releaseFill?: () => void }).__releaseFill = () => {
            known();
            done(offer);
          };
        });
      known();
      return offer;
    }
    case "subscriptions_list": {
      record("subscriptions_list");
      const accounts = (args as { accounts: { kind: string; ids?: number[] } }).accounts;
      const listed = subscriptionLists.filter(
        (l) =>
          !subscriptionsLeft.has(l.messageId) &&
          (accounts.kind === "all" || (accounts.ids ?? []).includes(l.accountId)),
      );
      if (subscriptionsParams.get("subscriptions") === "0")
        return subscriptionsFound ? listed.slice(0, 1) : [];
      return listed;
    }
    case "subscriptions_fill":
      record("subscriptions_fill");
      if (subscriptionsParams.get("subscriptionsFill") === "error")
        throw { kind: "db", message: "database is locked" };
      return subscriptionsParams.get("subscriptionsFill") === "1"
        ? [{ accountId: 1, done: 0, total: 120, failed: false }]
        : [];
    case "message_unsubscribe": {
      const id = (args as { messageId: number }).messageId;
      record(`message_unsubscribe:${id}`);
      const params = new URLSearchParams(location.search);
      if (params.get("unsubscribeFail") === "1" && !unsubscribeFailed) {
        unsubscribeFailed = true;
        throw { kind: "network", message: "the list’s server didn’t answer" };
      }
      if (unsubscribeParam === "website") return "opened";
      const list =
        subscriptionLists.find((l) => l.messageId === id) ??
        (subscriptionsParams.get("readerList") === "1" ? subscriptionLists[0] : undefined);
      if (list?.kind === "website") return "opened";
      if (list) subscriptionsLeft.add(list.messageId);
      emailChanges.set(id, {
        ...emailChanges.get(id),
        unsubscribe: { state: "done", at: Date.UTC(2026, 11, 17, 12) },
      });
      return "unsubscribed";
    }
    case "message_bcc": {
      record("message_bcc");
      if (new URLSearchParams(location.search).get("bcc") === "fail")
        throw { kind: "network", message: "offline" };
      return bccPeople;
    }
    case "send_again_source": {
      // Send again on one of your emails in the conversation: as sent,
      // with its signature and one file. `&bcc=unknown`: Gmail couldn't be asked for Bcc.
      // The first of your emails, as Rust picks it (Gmail's SENT label).
      const m =
        detail.messages.find((x: { from: { email: string } }) => x.from.email === account.email) ??
        detail.messages[0]!;
      const params = new URLSearchParams(location.search);
      const unknown = params.get("bcc") === "unknown";
      return {
        accountId: account.id,
        from: m.from,
        fromStillYours: true,
        // `&to=none`: sent only to Bcc.
        to: params.get("to") === "none" ? [] : m.to,
        cc: params.get("to") === "none" ? [] : m.cc,
        bcc: unknown ? [] : [{ name: null, email: "books@rivera.example" }],
        bccUnknown: unknown,
        // The conversation's own subject, so two can be told apart.
        subject:
          inbox().find((t) => t.id === (args as { threadId: number }).threadId)?.subject ??
          m.subject,
        // As the app sends it: the signature in Gmail's wrapper after a
        // blank line.
        html: '<p>Sent once already.</p><div><br></div><div class="gmail_signature"><div>Alex Rivera</div></div>',
        text: "Sent once already.\n\nAlex Rivera",
        attachments: [
          {
            id: 501,
            messageId: m.id,
            filename: "Lisbon itinerary.pdf",
            mimeType: "application/pdf",
            size: 48_000,
          },
        ],
        imagesLeftOut: 0,
      };
    }
    case "message_text":
      // Which email was asked for shows in its text.
      return `Text of email ${(args as { messageId: number }).messageId}`;
    case "reply_source": {
      // `window.__holdReplySource = true`: the next reply's email answers
      // only when the test calls `window.__releaseReplySource()`, as one
      // that has to come from Gmail.
      const w = window as unknown as {
        __holdReplySource?: boolean;
        __releaseReplySource?: () => void;
      };
      if (w.__holdReplySource) {
        w.__holdReplySource = false;
        return new Promise((done) => {
          w.__releaseReplySource = () => done(answer(cmd, args));
        });
      }
      // Which email the reply answers, for a test to read (`window.__order`).
      record(`reply_source:${(args as { messageId: number }).messageId}`);
      (window as unknown as { __replySource?: number }).__replySource = message.id;
      return {
        messageId: message.id,
        accountId: 1,
        threadId: shownThread(),
        from: maya,
        // `&bccd`: Maya wrote to Jordan and Priya, and you were Bcc'd.
        ...(onboardingParams.has("bccd")
          ? {
              to: [{ name: "Jordan Park", email: "jordan@x.example" }],
              cc: [{ name: "Priya Raman", email: "priya@x.example" }],
              bccd: true,
            }
          : { to: [me], cc: [], bccd: false }),
        replyTo: [],
        subject: message.subject,
        date: message.internalDate,
        text: lisbon.messages.at(-1)!.text ?? "",
        html: null,
        attachments: [],
        inlineImages: [],
        reaction:
          (args as { messageId: number }).messageId in
          ((window as unknown as { __reactions?: Record<number, unknown> }).__reactions ?? {}),
      };
    }
    case "html_preview":
      return {
        document: "<p>signature</p>",
        blockedImages: 0,
        loadedImages: 0,
        trackersRemoved: 0,
        adaptive: true,
        recolorable: false,
      };
    // Addresses with their own mail server, kept for the page's life, so
    // Settings shows what it saved (`settings-smtp.spec.ts`).
    case "smtp_identities_list":
      return smtpSaved();
    case "smtp_identity_save": {
      const { input } = args as {
        input: { id: number | null; isDefault: boolean } & Record<string, unknown>;
      };
      const list = smtpSaved();
      const id = input.id ?? list.reduce((n, a) => Math.max(n, a.id), 0) + 1;
      const saved = { ...input, id };
      delete (saved as { password?: unknown }).password;
      const others = list
        .filter((a) => a.id !== id)
        .map((a) => (input.isDefault ? { ...a, isDefault: false } : a));
      (window as unknown as { __smtp: unknown[] }).__smtp = [...others, saved];
      return saved;
    }
    case "smtp_identity_remove": {
      const { id } = args as { id: number };
      (window as unknown as { __smtp: unknown[] }).__smtp = smtpSaved().filter((a) => a.id !== id);
      return null;
    }
    case "smtp_identity_test":
      return null;
    case "quote_preview": {
      // What each quote was for (the message it quotes), with
      // `window.__quoteImages` images loaded or hidden as its rule says.
      const w = window as unknown as {
        __previews?: (number | null)[];
        __quoteImages?: number;
      };
      const { messageId } = args as { messageId: number | null };
      (w.__previews ??= []).push(messageId);
      const rule = imageRule(messageId);
      const images = w.__quoteImages ?? 0;
      return {
        rule,
        document: "<p>quoted</p>",
        blockedImages: ruleLoads(rule) ? 0 : images,
        loadedImages: ruleLoads(rule) ? images : 0,
        trackersRemoved: 0,
        adaptive: true,
        recolorable: false,
      };
    }
    case "draft_image_rule": {
      // Which email each reopened draft's rule was asked for
      // (`window.__ruleAsked`): `window.__imageRule`'s, or held until Show
      // here when it has none, as in Rust.
      const { inReplyTo } = args as { inReplyTo: string | null };
      ((window as unknown as { __ruleAsked?: (string | null)[] }).__ruleAsked ??= []).push(
        inReplyTo,
      );
      return inReplyTo === null ? { policy: "blockedUntilShown", sender: null } : imageRule(1);
    }
    case "sender_allow_images": {
      record("sender_allow_images");
      // Saved, and the rule follows it (except in Spam), as in Rust.
      const choice = args as { senderEmail: string; allow: boolean };
      const w = window as unknown as {
        __senderChoices?: { email: string; allow: boolean }[];
        __imageRule?: FakeImageRule;
      };
      (w.__senderChoices ??= []).push({
        email: choice.senderEmail,
        allow: choice.allow,
      });
      const rule = w.__imageRule;
      if (rule?.sender?.email === choice.senderEmail && rule.policy !== "blockedInSpam")
        w.__imageRule = {
          ...rule,
          policy: choice.allow ? "loadedForSender" : "blockedForSender",
        };
      return null;
    }
    case "editor_images":
      // As Rust sorts them (`sanitize::editor_image`), for the made-up
      // hosts the tests use.
      return (args as { images: { src: string }[] }).images.map(({ src }) => {
        const s = src.trim().toLowerCase();
        if (s.startsWith("cid:") || s.startsWith("data:")) return { kind: "embedded" };
        if (s.includes("t.x.example")) return { kind: "tracker" };
        if (s.includes("192.168.")) return { kind: "local" };
        if (/^(https?:)?\/\//.test(s))
          return {
            kind: "remote",
            url: src.trim().replace(/^(https?:)?\/\//i, "https://"),
          };
        return { kind: "other" };
      });
    case "draft_open":
      // A saved draft reopened (`window.__resumeDraft`), its body from
      // `window.__draftHtml`: a new message, so it opens in the card.
      return {
        draft: 900,
        message: (args as { messageId: number }).messageId,
        accountId: 1,
        threadId: shownThread(),
        from: me,
        to: [maya],
        cc: [],
        bcc: [],
        subject: "Re: Lisbon in May?",
        html: (window as unknown as { __draftHtml?: string }).__draftHtml ?? "<p>Draft</p>",
        text: "Draft",
        replyingTo: (args as { messageId: number }).messageId === SAVED_REPLY ? message.id : null,
        // The email whose image rule it follows: `window.__draftInReplyTo`.
        inReplyTo:
          (window as unknown as { __draftInReplyTo?: string | null }).__draftInReplyTo ?? null,
        files: [],
        maybeSent: null,
      };
    // Messages kept on this computer, in the tab's own storage: loading the
    // page again stands for starting the app again.
    case "kept_draft_save": {
      const { id, draft } = args as { id: number | null; draft: string };
      const rows = keptRows();
      const last = Number(sessionStorage.getItem("keptLast") ?? 0);
      const keptId = id !== null && rows[id] !== undefined ? id : last + 1;
      sessionStorage.setItem("keptLast", String(Math.max(last, keptId)));
      sessionStorage.setItem("kept", JSON.stringify({ ...rows, [keptId]: draft }));
      record("kept_draft_save");
      return keptId;
    }
    case "kept_drafts_list":
      return Object.entries(keptRows()).map(([id, draft]) => ({
        id: Number(id),
        draft,
        refs: { saved: null, resumedFrom: null, replyingTo: null, parts: [] },
      }));
    case "kept_draft_delete": {
      const { [(args as { id: number }).id]: _gone, ...rest } = keptRows();
      sessionStorage.setItem("kept", JSON.stringify(rest));
      record("kept_draft_delete");
      return null;
    }
    case "message_send": {
      record("message_send");
      // `window.__failSend = "message"`: the next one isn't sent.
      const w = window as unknown as { __failSend?: string };
      const refusal = w.__failSend;
      w.__failSend = undefined;
      if (refusal) throw { kind: "network", message: refusal };
      return null;
    }
    case "message_react": {
      const { messageId, emoji } = args as { messageId: number; emoji: string };
      record(`message_react:${messageId}:${emoji}`);
      // `window.__failReact = "message"`: the next one isn't sent.
      const w = window as unknown as { __failReact?: string; __releaseReact?: () => void };
      const refusal = w.__failReact;
      w.__failReact = undefined;
      if (refusal) throw { kind: "network", message: refusal };
      const sent = () => {
        // `&react=late`: Gmail took it, but the conversation doesn't have it
        // until the test calls `__reactionSynced()`.
        const late = new URLSearchParams(location.search).get("react") === "late";
        const arrive = () => sentReactions.push({ on: messageId, emoji });
        if (late) (window as unknown as { __reactionSynced: () => void }).__reactionSynced = arrive;
        else arrive();
        (window as unknown as { __reactionDeleted: () => void }).__reactionDeleted = () =>
          void sentReactions.pop();
        // As Rust does.
        void emit("mail-changed-event", { accountId: 1, draftsOnly: false });
        return !late;
      };
      // `&react=held`: sent once the test calls `__releaseReact()`.
      if (new URLSearchParams(location.search).get("react") !== "held") return sent();
      return new Promise((done) => {
        w.__releaseReact = () => done(sent());
      });
    }
    case "reaction_emojis":
      return EMOJIS;
    case "draft_save":
      record("draft_save");
      // The body last saved, for tests of what a draft keeps.
      (window as unknown as { __savedHtml?: string | null }).__savedHtml = (
        args as { message: { html: string | null } }
      ).message.html;
      // `&draftsave=held`: each save waits for `__releaseSaves()`.
      if (new URLSearchParams(location.search).get("draftsave") === "held")
        return new Promise((done, fail) => {
          const w = window as unknown as { __releaseSaves?: () => void };
          const before = w.__releaseSaves;
          w.__releaseSaves = () => {
            before?.();
            if (onboardingParams.has("retired")) fail(RETIRED);
            else done(1);
          };
        });
      if (new URLSearchParams(location.search).has("retired")) throw RETIRED;
      if (new URLSearchParams(location.search).get("draftsave") === "fail")
        throw { kind: "network", message: "offline" };
      // As Rust: the saved draft is cached, and lists are told to refresh.
      if (summaryLive)
        setTimeout(() => void emit("mail-changed-event", { accountId: 1, draftsOnly: true }), 50);
      return 1;
    case "ai_thread_summary": {
      if (!summaryLive) return null;
      const w = window as unknown as { __summaries?: number };
      w.__summaries = (w.__summaries ?? 0) + 1;
      // From Rust's cache (the conversation hasn't changed), still a
      // moment's round trip.
      return new Promise((done) =>
        setTimeout(
          () =>
            done({
              threadId: shownThread(),
              text: SUMMARY,
              provider: "apple",
              createdAt: 0,
            }),
          250,
        ),
      );
    }
    case "message_original": {
      // Which email was asked for shows in its subject.
      const id = (args as { messageId: number }).messageId;
      return {
        messageId: `<m${id}@example.com>`,
        date: message.internalDate,
        from: `${maya.name} <${maya.email}>`,
        to: me.email,
        cc: null,
        subject: `Email ${id}`,
        checks: [
          { method: "SPF", result: "pass", detail: "example.com" },
          { method: "DMARC", result: "fail", detail: "example.com" },
        ],
        source: `Subject: Email ${id}\r\n\r\n${"A long line of the email's source. ".repeat(4000)}`,
        truncated: false,
        size: 140_000,
      };
    }
    case "message_print": {
      // As Rust gives it for paper: the email's text on white.
      const id = (args as { messageId: number }).messageId;
      record(`message_print ${id}`);
      const text = lisbon.messages[id - 10]?.text ?? "";
      const printed = {
        messageId: id,
        accountId: 1,
        senderEmail: maya.email,
        imagesAllowed: true,
        imagePolicy: "loadedByDefault",
        attachments: [],
        originalColors: false,
        shipment: null,
        // Email 13 has an image the print test serves late, so its frame
        // finishes loading well after its body arrives.
        document: `<!doctype html><html><body style="margin:0;padding:20px 24px;background:#fff;color:#1f1f1f;font:14px/1.5 sans-serif">${id === 13 ? '<img src="/print-slow-image.png" width="40" height="40">' : ""}${longBody(text)}</body></html>`,
        blockedImages: 0,
        loadedImages: 0,
        trackersRemoved: 0,
        adaptive: false,
        recolorable: false,
      };
      // One email answers late, so the dialog has something to wait for.
      if (id === 12) return new Promise((done) => setTimeout(() => done(printed), 400));
      return printed;
    }
    case "window_print": {
      // How many of the printout's frames had grown to their email when
      // the dialog was asked for.
      const frames = [...document.querySelectorAll<HTMLIFrameElement>(".print-root iframe")];
      const tall = frames.filter((f) => f.getBoundingClientRect().height > 100).length;
      record(`window_print ${tall}/${frames.length}`);
      return null;
    }
    case "message_search_document":
      return findableDocument((args as { messageId: number }).messageId);
    case "message_open": {
      if (
        onboardingParams.get("nudges") === "snippet" &&
        (args as { messageId: number }).messageId === detail.messages.at(-1)!.id
      )
        nudgeTextRead = true;
      // `?mode=sizes`: made-up images sized by only a height, only a width,
      // both and neither, as the Rust sanitizer gave them.
      if (harnessMode === "sizes") {
        return {
          messageId: (args as { messageId: number }).messageId,
          accountId: 1,
          senderEmail: maya.email,
          imagesAllowed: true,
          imagePolicy: "loadedByDefault",
          attachments: [],
          originalColors: false,
          shipment: null,
          ...imageSizes.loaded,
        };
      }
      if (harnessMode === "trackers") {
        const loading = new URLSearchParams(location.search).get("images") === "1";
        return {
          messageId: (args as { messageId: number }).messageId,
          accountId: 1,
          senderEmail: maya.email,
          imagesAllowed: loading,
          imagePolicy: "loadedByDefault",
          attachments: [],
          originalColors: false,
          shipment: null,
          ...(loading ? trackers.loaded : trackers.blocked),
        };
      }
      // The email's own text, made long, so the reader scrolls as with real mail.
      const id = (args as { messageId: number }).messageId;
      const text = lisbon.messages[id - 10]?.text ?? "";
      return {
        messageId: id,
        accountId: 1,
        senderEmail: emails[id - 10]?.from.email ?? maya.email,
        imagesAllowed: true,
        imagePolicy: "loadedByDefault",
        attachments: [],
        originalColors: false,
        shipment: null,
        document: new URLSearchParams(location.search).has("find")
          ? findableDocument(id)
          : `<!doctype html><html><body style="margin:0;font:14px/1.5 sans-serif">${
              // `&oneWord`: an email of a single word.
              new URLSearchParams(location.search).has("oneWord") ? "Lunch?" : longBody(text)
            }</body></html>`,
        blockedImages: 0,
        loadedImages: colorsMode === "1" ? 2 : 0,
        trackersRemoved: 0,
        adaptive: true,
        recolorable: colorsMode !== null,
      };
    }
    default:
      return null;
  }
};

function smtpSaved(): { id: number; isDefault: boolean }[] {
  const w = window as unknown as {
    __smtp?: { id: number; isDefault: boolean }[];
  };
  return (w.__smtp ??= []);
}

// The window's name, as the app's pages read it.
mockWindows(harnessMode === "window" ? `conversation-${detail.thread.id}` : "main");
const windowEvents =
  harnessMode === "window" || new URLSearchParams(location.search).has("windowEvents");
(window as unknown as { __emit: typeof emit }).__emit = emit;

mockIPC(
  (cmd, args) => {
    // `window.__windowCommands`: what was asked of the windows, in order.
    if (/^(conversation_window_|main_window_command|page_setting_share|menu_bar_update)/.test(cmd))
      ((window as unknown as { __windowCommands?: unknown[] }).__windowCommands ??= []).push([
        cmd,
        args,
      ]);
    if (cmd === "page_settings_shared") return {};
    // `window.__asked`: every command asked for, in order, so a test can
    // wait until one has been asked for rather than for a set time.
    ((window as unknown as { __asked?: string[] }).__asked ??= []).push(cmd);
    // `window.__listDelay = ms`: the next list answers late, as the real
    // app's query takes a moment (the instant mock never painted a stale
    // list in between).
    const w = window as unknown as { __listDelay?: number };
    // `&sourceGate=1`: Send again's source answers only when the test lets
    // it (`window.__releaseSource()`, oldest first, or `(-1)` for the
    // newest), so a test can act while it's on its way.
    if (cmd === "send_again_source" && new URLSearchParams(location.search).has("sourceGate")) {
      const g = window as unknown as {
        __sources?: (() => void)[];
        __releaseSource?: (i?: number) => void;
      };
      g.__sources ??= [];
      g.__releaseSource ??= (i = 0) => g.__sources!.splice(i, 1)[0]?.();
      return new Promise((done) => g.__sources!.push(() => done(answer(cmd, args))));
    }
    // `window.__holdChanges()`: from then on, every change to conversations
    // or emails waits until the test calls `window.__releaseChanges()`,
    // which answers them all, in order, and ends the hold, so a test can
    // press Undo while the change is on its way. `window.__changesWaiting`
    // names the ones waiting (the command and its first argument).
    if (/^(threads|messages)_(set|change|move|undo)_/.test(cmd)) {
      const g = window as unknown as {
        __changesHeld?: (() => void)[];
        __changesWaiting?: string[];
      };
      if (g.__changesHeld) {
        const held = g.__changesHeld;
        const flag = Object.entries(args as Record<string, unknown>)
          .filter(([k]) => !["threadIds", "messageIds", "moved"].includes(k))
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(",");
        g.__changesWaiting!.push(`${cmd}:${flag}`);
        // A refusal (`__refuseEmailChange`, `__refuseThreadChange`) fails
        // the held change, not the release.
        return new Promise((done, fail) =>
          held.push(() => {
            try {
              done(answer(cmd, args));
            } catch (e) {
              fail(e);
            }
          }),
        );
      }
    }
    // `window.__holdIdentities()`: from then on, every list of From
    // addresses waits until the test calls `window.__releaseIdentities()`,
    // which answers them all and ends the hold, so a test can act while a
    // new message waits for it (⌘K's template, say). Every request waits,
    // not just the next, so another one asked for meanwhile can't use the
    // hold up. `window.__identitiesWaiting` counts the requests waiting.
    if (cmd === "identities_list") {
      const g = window as unknown as {
        __identitiesHeld?: (() => void)[];
        __identitiesWaiting?: number;
      };
      if (g.__identitiesHeld) {
        const held = g.__identitiesHeld;
        g.__identitiesWaiting = held.length + 1;
        return new Promise((done) => held.push(() => done(answer(cmd, args))));
      }
    }
    // `window.__openedHeld = []`: from then on, each email's text waits in
    // it until the test calls it.
    const opened = (window as unknown as { __openedHeld?: (() => void)[] }).__openedHeld;
    if (cmd === "message_open" && opened)
      return new Promise((done) => opened.push(() => done(answer(cmd, args))));
    // `window.__searchFails = id`: that email's text can't be had for Find.
    if (cmd === "message_search_document") {
      const failing = (window as unknown as { __searchFails?: number }).__searchFails;
      if (failing === (args as { messageId: number }).messageId)
        return Promise.reject({ kind: "network", message: "offline" });
    }
    // `&openDelay=ms`: each email's text answers late.
    const openDelay = Number(new URLSearchParams(location.search).get("openDelay") ?? 0);
    if (cmd === "message_open" && openDelay > 0)
      return new Promise((done) => setTimeout(() => done(answer(cmd, args)), openDelay));
    // `window.__holdLists()`: from then on, every list waits until the
    // test calls `window.__releaseLists()`, which answers them all and ends
    // the hold, so a test can act while a list is on its way.
    if (cmd === "threads_list") {
      const g = window as unknown as { __listsHeld?: (() => void)[] };
      if (g.__listsHeld) {
        const held = g.__listsHeld;
        return new Promise((done) => held.push(() => done(answer(cmd, args))));
      }
    }
    // `window.__olderHeld = []`: each request for older mail waits until
    // the test calls one of the functions it pushes there; the answer is
    // made then, so `__olderFailsIn` at that moment decides it.
    if (cmd === "threads_load_older") {
      const held = (window as unknown as { __olderHeld?: (() => void)[] }).__olderHeld;
      if (held) return new Promise((done) => held.push(() => done(answer(cmd, args))));
    }
    if (cmd === "threads_list" && w.__listDelay) {
      const delay = w.__listDelay;
      w.__listDelay = 0;
      return new Promise((done) => setTimeout(() => done(answer(cmd, args)), delay));
    }
    return answer(cmd, args);
  },
  {
    shouldMockEvents:
      summaryLive ||
      withCodes ||
      mailtoLate ||
      syncEvents ||
      subscriptionsFillEvents ||
      offerEvents ||
      windowEvents ||
      importEvents,
  },
);

// Settings → List for the list mode, saved before the app first reads it.
if (harnessMode === "list") {
  const params = new URLSearchParams(location.search);
  localStorage.setItem(
    "prefs.list",
    JSON.stringify({
      density: params.get("density") ?? "default",
      previewLines: Number(params.get("lines") ?? 1),
    }),
  );
}

if (harnessMode === "onboarding") {
  const done = onboardingParams.get("done");
  localStorage.setItem(
    "onboarding",
    JSON.stringify({
      stage: onboardingParams.get("stage") ?? "welcome",
      path: onboardingParams.get("path"),
      done: done ? done.split(",") : [],
      projectId: "mail-k3x9qa",
      route: onboardingParams.get("route"),
    }),
  );
}

if (harnessMode === "search")
  localStorage.setItem(
    "prefs.searchHistory",
    JSON.stringify(["invoice march", "from:sam", "Invoice"]),
  );
// `&toy=…` works in other modes too (the shell, to switch views over it).
if (harnessMode === "empty" || new URLSearchParams(location.search).has("toy")) {
  const params = new URLSearchParams(location.search);
  // The glow is a toy: `&glow=pixel|ascii` chooses it, in that Toybox
  // style. No toy otherwise unless asked for (`&toy=…`), and no
  // screensaver unless asked for (`&screensaver`): only what's under test.
  const glow = params.get("glow");
  const toy = params.get("toy") ?? (glow ? "glow" : "none");
  localStorage.setItem("prefs.emptyToy", JSON.stringify(toy));
  localStorage.setItem(
    "prefs.featureFlags",
    JSON.stringify({ screensavers: params.has("screensaver") }),
  );
  localStorage.setItem("prefs.toyboxStyle", JSON.stringify(glow ?? params.get("style") ?? "pixel"));
}

// `&hour=…`: the Sky toy's time of day, so its look doesn't follow the clock.
const skyHour = new URLSearchParams(location.search).get("hour");
if (skyHour !== null) {
  const { setSkyHourOverride } = await import("../../src/features/emptyToys/model/sky");
  setSkyHourOverride(Number(skyHour));
}

/**
 * `?mode=shell&categories=1`: Inbox categories on for the account, with
 * every category shown, and the demo's Inbox sorted into them by its
 * `CATEGORY_*` labels. `=primary-empty`: nothing in Primary.
 * `=inbox-empty`: nothing anywhere (Inbox zero). Archiving takes a
 * conversation out, as Rust's would.
 */
const categoriesMode = new URLSearchParams(location.search).get("categories");
type ListArgs = { view: { kind: string; label?: string; category?: string } };
function categorized() {
  // `window.__inboxEmptied = true`: everything was archived elsewhere
  // (then `window.__invalidateAll()`), for Inbox zero arriving mid-test.
  const emptied = (window as unknown as { __inboxEmptied?: boolean }).__inboxEmptied;
  if (categoriesMode === "inbox-empty" || emptied) return [];
  return inboxByCategory()
    .filter(({ category }) => categoriesMode !== "primary-empty" || category !== "primary")
    .map((c) => ({
      thread: { ...c.thread, ...shellChanges.get(c.thread.id) },
      category: c.category,
    }))
    .filter((c) => c.thread.inInbox);
}
function inCategory(category: string) {
  return categorized()
    .filter((c) => c.category === category)
    .map((c) => c.thread);
}
function categoryCounts() {
  const counts = new Map<string, { total: number; unread: number }>();
  for (const c of categorized()) {
    const n = counts.get(c.category) ?? { total: 0, unread: 0 };
    n.total += 1;
    if (c.thread.unread) n.unread += 1;
    counts.set(c.category, n);
  }
  return [...counts].map(([category, n]) => ({
    accountId: account.id,
    category,
    ...n,
  }));
}

/** Whether the list asked for is one of `window.__rowsIn`'s views. */
function inRowsView(args: unknown): boolean {
  const views = (window as unknown as { __rowsIn?: string[] }).__rowsIn;
  const view = (args as { query?: { view?: { kind: string; label?: string } } }).query?.view;
  return !!views && !!view && views.includes(view.label ?? view.kind);
}

// Imported after the mock, so the app sees a Tauri window (IS_TAURI).
const { Harness } = await import("./HarnessApp");
// `&staleTime=app`: data stays fresh 30 s, as in the app (src/app/App.tsx);
// a view opened again within that isn't read again. Not the default here,
// where every view is read again. `&network=app`: offline, queries and
// mutations run as in the app (src/app/queryClient.ts) instead of pausing.
const appNetwork = new URLSearchParams(location.search).get("network") === "app";
const client = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      ...(new URLSearchParams(location.search).get("staleTime") === "app"
        ? { staleTime: 30_000, refetchOnWindowFocus: false }
        : {}),
      ...(appNetwork ? { networkMode: "offlineFirst" as const } : {}),
    },
    ...(appNetwork ? { mutations: { networkMode: "always" as const } } : {}),
  },
});
// Marks every list out of date, as the app does after an action moves mail.
(window as unknown as { __invalidateLists: () => Promise<void> }).__invalidateLists = () =>
  client.invalidateQueries({ queryKey: ["threads"] });
// Changes the templates the fake backend lists (call `__invalidateAll` after
// to have the app ask again).
(
  window as unknown as {
    __setTemplates: (f: (ts: typeof templates) => typeof templates) => void;
  }
).__setTemplates = (f) => {
  templates = f(templates);
};
// Starts and ends the hold on changes above.
{
  const g = window as unknown as {
    __changesHeld?: (() => void)[];
    __changesWaiting?: string[];
    __holdChanges: () => void;
    __releaseChanges: () => void;
    __releaseChange: (n?: number) => void;
  };
  g.__holdChanges = () => {
    g.__changesHeld = [];
    g.__changesWaiting = [];
  };
  g.__releaseChanges = () => {
    const held = g.__changesHeld ?? [];
    g.__changesHeld = undefined;
    g.__changesWaiting = [];
    for (const done of held) done();
  };
  // Answers only one change waiting, the first or the `n`th; the hold goes on.
  g.__releaseChange = (n = 0) => {
    g.__changesWaiting?.splice(n, 1);
    g.__changesHeld?.splice(n, 1)[0]?.();
  };
}
// Starts and ends the hold on `identities_list` above.
{
  const g = window as unknown as {
    __identitiesHeld?: (() => void)[];
    __identitiesWaiting?: number;
    __holdIdentities: () => void;
    __releaseIdentities: () => void;
  };
  g.__holdIdentities = () => {
    g.__identitiesHeld = [];
    g.__identitiesWaiting = 0;
  };
  g.__releaseIdentities = () => {
    const held = g.__identitiesHeld ?? [];
    g.__identitiesHeld = undefined;
    g.__identitiesWaiting = 0;
    for (const done of held) done();
  };
}
// Starts and ends the hold on `threads_list` above.
{
  const g = window as unknown as {
    __listsHeld?: (() => void)[];
    __holdLists: () => void;
    __releaseLists: () => void;
  };
  g.__holdLists = () => {
    g.__listsHeld ??= [];
  };
  g.__releaseLists = () => {
    const held = g.__listsHeld ?? [];
    g.__listsHeld = undefined;
    for (const done of held) done();
  };
}
{
  const g = window as unknown as {
    __gmailHeld?: (() => void)[];
    __holdGmailSearch: () => void;
    __releaseGmailSearch: () => void;
  };
  g.__holdGmailSearch = () => {
    g.__gmailHeld ??= [];
  };
  g.__releaseGmailSearch = () => {
    const held = g.__gmailHeld ?? [];
    g.__gmailHeld = undefined;
    for (const done of held) done();
  };
}
// Asks for the templates again (after `__setTemplates`), and nothing else,
// so an answer the test is holding isn't asked for again meanwhile.
(window as unknown as { __invalidateTemplates: () => Promise<void> }).__invalidateTemplates = () =>
  client.invalidateQueries({ queryKey: ["templates"] });
// Folds the open message into its tab, as opening Settings does. Loaded
// when called (the app's own copy by then): importing it up here changes
// the order the app's modules load in, and the harness stops working.
(window as unknown as { __minimizeOpenCard: () => Promise<void> }).__minimizeOpenCard = () =>
  import("../../src/features/compose/ui/useCompose").then((m) => m.minimizeOpenCard());
// Opens a saved draft, as clicking it in its conversation does (loaded
// when called, as above).
(window as unknown as { __resumeDraft: (id: number) => Promise<unknown> }).__resumeDraft = (id) =>
  import("../../src/features/compose/ui/useCompose").then((m) => m.resumeDraft(id as never));
// Marks everything out of date (after `window.__synced`, say).
(window as unknown as { __invalidateAll: () => Promise<void> }).__invalidateAll = () =>
  client.invalidateQueries();
// How many queries are asking the fake Rust side right now.
(window as unknown as { __fetching: () => number }).__fetching = () => client.isFetching();
// As the app does before its first paint (src/main.tsx).
if (windowEvents) {
  const { followPageSettings } = await import("../../src/shared/lib/pageSettings");
  await followPageSettings(harnessMode === "window");
}
const app = (
  <QueryClientProvider client={client}>
    <Harness account={account as never} identity={identity as never} detail={detail as never} />
  </QueryClientProvider>
);
createRoot(document.getElementById("root")!).render(
  // As in the app (src/main.tsx), so effects run twice on mount here too.
  // `&strict=0`: as in a release build, where they run once; StrictMode's
  // second run can hide an effect that runs too late.
  new URLSearchParams(location.search).get("strict") === "0" ? app : <StrictMode>{app}</StrictMode>,
);
