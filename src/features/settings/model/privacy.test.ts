import { describe, expect, it } from "vitest";
import type {
  AiSettings,
  AppSettings_Serialize as AppSettings,
  LicenseInfo,
} from "../../../platform/tauri/bindings";
import {
  cloudUses,
  isCloudProvider,
  leavesRows,
  notificationsLine,
  storeUse,
  type StoreUse,
  staysOnThisComputer,
} from "./privacy";

// Only the fields the page reads; the rest of the settings don't matter here.
function settings(over: Partial<AppSettings> = {}): AppSettings {
  return {
    remoteImages: "load",
    imagePrefetch: true,
    imageCacheMb: 500,
    autoCheckUpdates: true,
    updateChannel: "stable",
    showWhatsNew: true,
    ai: {
      listSummaries: "apple",
      readerSummary: "auto",
      readerProvider: "apple",
      writingProvider: "apple",
    },
    mcp: { read: [], drafts: [] },
    ...over,
  } as AppSettings;
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const row = (s: AppSettings, id: string, accounts = 2) =>
  leavesRows(s, ids(accounts)).find((r) => r.id === id)!;

/** Each text on the page (a row's description, or its current choice), in every wording. */
function everyText(): string[] {
  const texts: string[] = [];
  const add = (s: AppSettings, servers: number | null, store: StoreUse) => {
    for (const r of leavesRows(s, ids(12), servers, store, true)) {
      texts.push(r.gets, ...(r.now ? [r.now] : []));
    }
    for (const l of staysOnThisComputer(s, store)) texts.push(l.text);
  };
  for (const remoteImages of ["load", "correspondents", "block"] as const) {
    add(settings({ remoteImages }), 0, "none");
  }
  for (const servers of [null, 1, 12]) add(settings(), servers, "used");
  add(settings(), 0, "unread");
  for (const notificationContent of ["everything", "sender", "nothing"] as const) {
    add(settings({ newMailNotifications: true, notificationContent }), 0, "none");
  }
  const providers = ["apple", "claude", "chatgpt"] as const;
  for (const listSummaries of providers) {
    for (const readerProvider of providers) {
      for (const writingProvider of providers) {
        const fillProvider = writingProvider;
        const ai = {
          listSummaries,
          readerProvider,
          writingProvider,
          fillProvider,
          keepSummaries: false,
        };
        add(settings({ ai: ai as AiSettings }), 0, "none");
      }
    }
  }
  add(
    settings({
      autoCheckUpdates: false,
      imageCacheMb: 10_000,
      mcp: { read: ids(12), drafts: ids(12) } as AppSettings["mcp"],
    }),
    0,
    "none",
  );
  return texts;
}

// The page had grown a sentence with nearly every change to the app (owner,
// 2026-12-26). When this fails, reword or generalize the row; the details go
// in a comment in `privacy.ts`. Don't raise the limits.
it("keeps every text to two short sentences", () => {
  for (const text of everyText()) {
    expect(text.length, text).toBeLessThanOrEqual(130);
    expect(text.match(/[.!?](\s|$)/g)?.length, text).toBeLessThanOrEqual(2);
  }
});

describe("what leaves the computer", () => {
  it("says an account that's off isn't synced, only when one is", () => {
    const google = (off: boolean) => leavesRows(settings(), ids(1), 0, "none", off)[0]!;
    expect(google(false)).toMatchObject({ id: "google", now: null });
    expect(google(true).now).toContain("off isn’t synced");
  });
  it("lists the eight places, in order", () => {
    expect(leavesRows(settings(), ids(2)).map((r) => r.id)).toEqual([
      "google",
      "mailServers",
      "images",
      "unsubscribe",
      "tasks",
      "updates",
      "cloudAi",
      "aiApps",
    ]);
  });

  it("says nothing goes to a cloud model when everything runs on the Mac", () => {
    const r = row(settings(), "cloudAi");
    // Writing help reads the conversation being answered too ("Mail").
    expect(r.gets).toBe(
      "Mail, drafts and instructions used for AI. The provider may keep or train on this data.",
    );
    expect(r.now).toBe("Nothing is set to use a cloud provider.");
  });

  it("names each part of AI that is set to Claude or ChatGPT", () => {
    const ai = {
      listSummaries: "claude",
      readerSummary: "button",
      readerProvider: "chatgpt",
      writingProvider: "claude",
      fillProvider: "chatgpt",
    } as AiSettings;
    expect(cloudUses(ai)).toEqual([
      "list summaries (Claude)",
      "conversation summaries (ChatGPT)",
      "writing and translation (Claude)",
      "tasks and events (ChatGPT)",
    ]);
    expect(row(settings({ ai }), "cloudAi").now).toBe(
      "Used in list summaries (Claude), conversation summaries (ChatGPT), writing and translation (Claude), tasks and events (ChatGPT).",
    );
  });

  it("says whether tasks can go to Todoist", () => {
    expect(row(settings(), "tasks").now).toBe("Not connected.");
    expect(row(settings({ taskApp: "todoist" }), "tasks").now).toBe("Connected.");
  });

  it("leaves out a summary that is off, even with a cloud provider chosen", () => {
    const ai = {
      listSummaries: null,
      readerSummary: "off",
      readerProvider: "claude",
      writingProvider: "apple",
    } as AiSettings;
    expect(cloudUses(ai)).toEqual([]);
  });

  it("takes anything but Apple Intelligence as a cloud provider, so a new one is disclosed", () => {
    expect(isCloudProvider("claude")).toBe(true);
    expect(isCloudProvider("chatgpt")).toBe(true);
    expect(isCloudProvider("some-new-provider")).toBe(true);
    expect(isCloudProvider("apple")).toBe(false);
    expect(isCloudProvider(null)).toBe(false);
    expect(isCloudProvider(undefined)).toBe(false);
  });

  it("treats a missing reader mode as automatic, the default", () => {
    const ai = { readerProvider: "claude", writingProvider: "apple" } as AiSettings;
    expect(cloudUses(ai)).toEqual(["conversation summaries (Claude)"]);
  });

  it("says what the image setting does, without promising it has no exceptions", () => {
    expect(row(settings(), "images").gets).toBe(
      "Loading an email's images can tell the sender the email arrived or was opened.",
    );
    const now = (remoteImages: AppSettings["remoteImages"]) =>
      row(settings({ remoteImages }), "images").now;
    expect(now("load")).toBe("Images usually load. Spam and Trash are stricter.");
    expect(now("correspondents")).toBe("Images usually load only for people you've written to.");
    expect(now("block")).toBe("Images are blocked until you allow them. Spam never loads them.");
  });

  it("says a search can reach Google, and that updates carry no mail", () => {
    expect(row(settings(), "google").gets).toBe(
      "Your mail, contacts, calendar events and searches.",
    );
    expect(row(settings(), "updates").gets).toBe(
      "Requests for updates and What's new. Nothing from your mail.",
    );
  });

  it("follows the update setting", () => {
    expect(row(settings(), "updates").now).toBe("Checks for updates automatically.");
    expect(row(settings({ autoCheckUpdates: false }), "updates").now).toBe(
      "Checks for updates only when you ask.",
    );
  });

  it("says a list is contacted only when you unsubscribe from it", () => {
    // `mail_core::unsubscribe::run`, from the reader's confirmed dialog.
    expect(row(settings(), "unsubscribe").gets).toBe("An unsubscribe request, only when you ask.");
  });

  it("counts only existing accounts, and drafts only where mail can also be read", () => {
    const odd = settings({ mcp: { read: [1, 9], drafts: [2, 1, 9] } as AppSettings["mcp"] });
    expect(row(odd, "aiApps", 2).now).toBe("Can read 1 of 2 accounts, and save drafts for 1.");
    const noRead = settings({ mcp: { read: [1], drafts: [2] } as AppSettings["mcp"] });
    expect(row(noRead, "aiApps", 2).now).toBe("Can read 1 of 2 accounts, and save drafts for 0.");
    const gone = settings({ mcp: { read: [7], drafts: [7] } as AppSettings["mcp"] });
    expect(row(gone, "aiApps", 0).now).toBe("Off for every account.");
  });

  it("counts the accounts AI apps may read", () => {
    expect(row(settings(), "aiApps").now).toBe("Off for every account.");
    const on = settings({ mcp: { read: [1, 2], drafts: [2] } as AppSettings["mcp"] });
    expect(row(on, "aiApps", 3).now).toBe("Can read 2 of 3 accounts, and save drafts for 1.");
  });

  it("counts the addresses sent through their own mail server", () => {
    const now = (n: number | null) =>
      leavesRows(settings(), ids(1), n).find((r) => r.id === "mailServers")!.now;
    expect(now(0)).toBe("No address uses its own mail server.");
    expect(now(1)).toBe("1 address uses its own mail server.");
    expect(now(2)).toBe("2 addresses use their own mail servers.");
    // Unknown (the list couldn't be read): no claim that there are none.
    expect(now(null)).toBe("Your mail servers couldn't be read.");
  });

  it("points each row with a choice at the section where it is changed", () => {
    const where = Object.fromEntries(
      leavesRows(settings(), ids(1)).map((r) => [r.id, r.change?.section ?? null]),
    );
    expect(where).toEqual({
      // Nothing changes it: mail always goes through Google.
      google: null,
      mailServers: "accounts",
      images: "viewing",
      // Nothing changes it: it happens only when you ask.
      unsubscribe: null,
      tasks: "integrations",
      updates: "general",
      cloudAi: "ai",
      aiApps: "ai",
    });
  });
});

describe("Freemius, on the paid route", () => {
  const license = (over: Partial<LicenseInfo>) =>
    ({ available: true, state: "none", ...over }) as LicenseInfo;
  const own = [{ oauthClient: "default" }];
  const paid = [{ oauthClient: "paid" }];

  it("is in touch with the app only on that route, or with a license here", () => {
    expect(storeUse(license({}), [], false)).toBe("none");
    expect(storeUse(license({}), own, false)).toBe("none");
    expect(storeUse(license({}), paid, false)).toBe("used");
    // A key entered, the switch left undone: Freemius is still asked daily.
    expect(storeUse(license({ state: "active" }), own, false)).toBe("used");
    expect(storeUse(license({ state: "endedRefused" }), paid, false)).toBe("used");
    // A build without the paid option never asks, whatever the accounts say.
    expect(storeUse(license({ available: false }), paid, false)).toBe("none");
  });

  it("isn't left out when the license can't be read", () => {
    expect(storeUse(undefined, own, true)).toBe("unread");
    expect(storeUse(undefined, paid, false)).toBe("unread");
    expect(storeUse(undefined, own, false)).toBe("none");
    // Read before, then a later read failed: what was read still counts.
    expect(storeUse(license({}), own, true)).toBe("none");
    const store = leavesRows(settings(), ids(1), 0, "unread").find((r) => r.id === "store")!;
    expect(store.now).toContain("couldn't be read");
    // Subscription isn't listed then, so there's nowhere to go.
    expect(store.change).toBeNull();
  });

  it("adds its row, and the license key to what the keychain keeps", () => {
    const without = leavesRows(settings(), ids(1), 0, "none");
    const rows = leavesRows(settings(), ids(1), 0, "used");
    expect(JSON.stringify(without)).not.toContain("Freemius");
    expect(rows.map((r) => r.id)).toEqual([
      "google",
      "store",
      ...without.slice(1).map((r) => r.id),
    ]);
    const store = rows[1]!;
    expect(store.gets).toBe(
      "Your license key and type of computer, to check your subscription. Nothing from your Google accounts.",
    );
    expect(store.now).toBeNull();
    expect(store.change?.section).toBe("subscription");

    const kept = (use: StoreUse) =>
      staysOnThisComputer(settings(), use).find((l) => l.text.includes("keychain"))?.title;
    expect(kept("used")).toBe("Passwords, sign-ins and license key");
    expect(kept("none")).toBe("Passwords and sign-ins");
  });
});

describe("what stays on the computer", () => {
  const lines = (over: Partial<AppSettings> = {}) =>
    staysOnThisComputer({
      ...settings(),
      notificationContent: "everything",
      newMailNotifications: true,
      ...over,
    } as AppSettings);
  const text = (title: string, over: Partial<AppSettings> = {}) =>
    lines(over).find((l) => l.title === title)?.text;

  it("gives every line a title, as the rows above have", () => {
    expect(lines().map((l) => l.title)).toEqual([
      "Stored mail",
      "Passwords and sign-ins",
      "Sign-in codes and tracking numbers",
      "Copied sign-in codes",
      "Apple Intelligence",
      "Saved summaries and translations",
      "Templates, searches, tasks, events and choices",
      "New-mail notifications",
      "App accounts, analytics and crash reports",
    ]);
  });

  // The cache is encrypted since 0.4.0 (mail_core::db::cache, mail_core::sealed),
  // and the page says so, with the one exception: the copy another app opens.
  it("says the cache is encrypted, how many images it keeps, and that an opened copy isn't", () => {
    expect(text("Stored mail", { imageCacheMb: 1000 })).toBe(
      "Your mail, attachments, contact photos and up to 1000 MB of images, encrypted. Copies opened in other apps are not encrypted.",
    );
  });

  it("says how long saved summaries and translations stay, by the Keep saved summaries switch", () => {
    const title = "Saved summaries and translations";
    const { ai } = settings();
    expect(text(title)).toBe("Kept with your mail.");
    expect(text(title, { ai: { ...ai, keepSummaries: true } })).toBe("Kept with your mail.");
    expect(text(title, { ai: { ...ai, keepSummaries: false } })).toBe("Kept only until you quit.");
  });

  it("doesn't say a tracking number never leaves", () => {
    // `mail::shipment` finds it here, but an email summarized by a cloud
    // provider has the number in it.
    expect(text("Sign-in codes and tracking numbers")).toBe(
      "Found on this computer. Track package opens a page in your browser.",
    );
  });

  it("says a copied sign-in code is marked for clipboard history, not for sync", () => {
    // `email_menu::copy_text`: a mark that a clipboard manager may ignore.
    expect(text("Copied sign-in codes")).toBe(
      "Marked as private for clipboard histories. Clipboard sync may still send codes.",
    );
  });

  it("says what removes templates, searches and choices", () => {
    // Not "until you remove the account": templates, removed suggestions and
    // per-sender choices are kept for every account (`sender_image_prefs`).
    expect(text("Templates, searches, tasks, events and choices")).toBe(
      "Delete all data removes all of these.",
    );
  });

  it("says what notifications show, as Settings → Notifications has it", () => {
    const line = (notificationContent: AppSettings["notificationContent"], on = true) =>
      notificationsLine({ notificationContent, newMailNotifications: on });
    expect(line("everything")).toBe("Show the sender, subject and sign-in codes.");
    expect(line("sender")).toBe("Show the sender.");
    expect(line("nothing")).toBe("Say there's new mail.");
    // With notifications off, it says so rather than describe them.
    expect(line("everything", false)).toBe("Off.");
    expect(text("New-mail notifications", { notificationContent: "sender" })).toBe(line("sender"));
  });
});
