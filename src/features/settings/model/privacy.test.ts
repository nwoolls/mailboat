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
  polarUse,
  type PolarUse,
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

describe("what leaves the computer", () => {
  it("lists the seven places, in order", () => {
    expect(leavesRows(settings(), ids(2)).map((r) => r.id)).toEqual([
      "google",
      "mailServers",
      "images",
      "unsubscribe",
      "updates",
      "cloudAi",
      "aiApps",
    ]);
  });

  it("says nothing goes to a cloud model when everything runs on the Mac", () => {
    const r = row(settings(), "cloudAi");
    // Writing help reads the conversation being answered, not only the
    // text given, and sends the account's writing style; the style is
    // tied to writing help, not to summaries.
    expect(r.gets).toContain("a conversation to summarize or answer");
    expect(r.gets).toContain("your draft, instructions and writing style when it helps you write");
    expect(r.gets).toContain("may keep it or train on it");
    expect(r.now).toBe("Nothing is set to a cloud provider.");
  });

  it("names each part of AI that is set to Claude or ChatGPT", () => {
    const ai = {
      listSummaries: "claude",
      readerSummary: "button",
      readerProvider: "chatgpt",
      writingProvider: "claude",
    } as AiSettings;
    expect(cloudUses(ai)).toEqual([
      "one-line summaries in the list (Claude)",
      "the summary above a conversation, when you press Summarize (ChatGPT)",
      "writing help, and translation Apple can't do (Claude)",
    ]);
    expect(row(settings({ ai }), "cloudAi").now).toBe(
      "Used for one-line summaries in the list (Claude); the summary above a conversation, when you press Summarize (ChatGPT); writing help, and translation Apple can't do (Claude).",
    );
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
    expect(cloudUses(ai)).toEqual(["the summary above a conversation, automatic (Claude)"]);
  });

  it("says recent mail is downloaded on arrival, and older mail when opened", () => {
    expect(row(settings(), "images").when).toBe(
      "As recent mail arrives (the last two weeks), so opening it usually makes no request. Older mail loads its images when you open it.",
    );
    expect(row(settings({ imagePrefetch: false }), "images").when).toBe("When you open an email.");
  });

  it("says a blocked setting loads only for senders you've allowed", () => {
    const held = row(settings({ remoteImages: "block" }), "images");
    expect(held.when).toBe(
      "Only for senders you've allowed: as their recent mail arrives, and when you open older mail.",
    );
    expect(held.now).toMatch(/^Images are blocked until you allow a sender\. /);
    const later = row(settings({ remoteImages: "block", imagePrefetch: false }), "images");
    expect(later.when).toBe("Only when you open an email from a sender you've allowed.");
  });

  it("always mentions Spam, Trash and the sender's own choice", () => {
    for (const remoteImages of ["load", "correspondents", "block"] as const) {
      const now = row(settings({ remoteImages }), "images").now;
      expect(now).toContain(
        "A choice you saved for a sender wins, except in Spam, which never loads images. Trash loads them only for senders you've allowed.",
      );
    }
  });

  // `contact_photos`: downloaded from Google's image host after a sync pass.
  it("says a sync downloads contacts' photos from Google", () => {
    expect(row(settings(), "google").when).toContain("a sync also downloads your contacts' photos");
  });

  // `mail_core::import`: the emails of an export go to the account chosen.
  it("says importing an export sends its emails to Google", () => {
    expect(row(settings(), "google").when).toContain("import emails from an export");
  });

  it("says a search can reach Google, and that updates carry no mail", () => {
    expect(row(settings(), "google").gets).toContain("your search words, typed or saved");
    expect(row(settings(), "updates").gets).toBe(
      "A request for a small file, with no mail and not the app's version. Installing an update downloads it from GitHub. What's new shows a version's page from the website, which sees that version.",
    );
  });

  it("follows the update settings and channel", () => {
    const on = row(settings(), "updates");
    expect(on.when).toBe(
      "At launch and about once a day, and when you press Check for updates, install or open What's new. After an update, it also asks for the new version's What's new page at start, until it finds it, and shows it once.",
    );
    expect(on.now).toBe("Checking automatically. Showing what's new after an update.");
    const off = row(
      settings({ autoCheckUpdates: false, updateChannel: "beta", showWhatsNew: false }),
      "updates",
    );
    expect(off.when).toBe(
      "When you press Check for updates, install an update or open What's new.",
    );
    expect(off.now).toBe(
      "Not checking automatically, on the Beta channel. Not showing what's new after an update.",
    );
    // Each follows its own switch.
    const mixed = row(settings({ autoCheckUpdates: false, showWhatsNew: true }), "updates");
    expect(mixed.when).toBe(
      "When you press Check for updates, install an update or open What's new. After an update, it also asks for the new version's What's new page at start, until it finds it, and shows it once.",
    );
    expect(mixed.now).toBe("Not checking automatically. Showing what's new after an update.");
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
    const none = leavesRows(settings(), ids(1)).find((r) => r.id === "mailServers")!;
    expect(none.when).toBe(
      "Only the sign-in, when you press Test connection while adding an address.",
    );
    expect(none.now).toBe("No address sends through its own mail server.");
    const at = (n: number) =>
      leavesRows(settings(), ids(1), n).find((r) => r.id === "mailServers")!;
    expect(at(1).now).toBe("1 address sends through its own mail server.");
    expect(at(2).now).toBe("2 addresses send through their own mail servers.");
    expect(at(2).when).toBe("When you send from one of them. Test connection only signs in.");
    expect(at(2).gets).toContain("the user name and password each one signs in with");
    // Unknown (the list couldn't be read): no claim that there are none.
    const unknown = leavesRows(settings(), ids(1), null).find((r) => r.id === "mailServers")!;
    expect(unknown.now).toBe("The addresses set up with their own mail server couldn't be read.");
    expect(unknown.when).toBe(
      "When you send from an address with its own mail server. Test connection only signs in.",
    );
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
      updates: "general",
      cloudAi: "ai",
      aiApps: "ai",
    });
  });
});

describe("Polar, on the paid route", () => {
  const license = (over: Partial<LicenseInfo>) =>
    ({ available: true, state: "none", ...over }) as LicenseInfo;
  const own = [{ oauthClient: "default" }];
  const paid = [{ oauthClient: "paid" }];

  it("is in touch with the app only on that route, or with a license here", () => {
    expect(polarUse(license({}), [], false)).toBe("none");
    expect(polarUse(license({}), own, false)).toBe("none");
    expect(polarUse(license({}), paid, false)).toBe("used");
    // A key entered, the switch left undone: Polar is still asked daily.
    expect(polarUse(license({ state: "active" }), own, false)).toBe("used");
    expect(polarUse(license({ state: "endedRefused" }), paid, false)).toBe("used");
    // A build without the paid option never asks, whatever the accounts say.
    expect(polarUse(license({ available: false }), paid, false)).toBe("none");
  });

  it("isn't left out when the license can't be read", () => {
    expect(polarUse(undefined, own, true)).toBe("unread");
    expect(polarUse(undefined, paid, false)).toBe("unread");
    expect(polarUse(undefined, own, false)).toBe("none");
    // Read before, then a later read failed: what was read still counts.
    expect(polarUse(license({}), own, true)).toBe("none");
    const polar = leavesRows(settings(), ids(1), 0, "unread").find((r) => r.id === "polar")!;
    expect(polar.now).toContain("couldn't be read");
    // Subscription isn't listed then, so there's nowhere to go.
    expect(polar.change).toBeNull();
  });

  it("adds its row, what is kept for it, and the immediate update look", () => {
    const without = leavesRows(settings(), ids(1), 0, "none");
    const rows = leavesRows(settings(), ids(1), 0, "used");
    expect(JSON.stringify(without)).not.toContain("Polar");
    expect(rows.map((r) => r.id)).toEqual([
      "google",
      "polar",
      ...without.slice(1).map((r) => r.id),
    ]);
    const polar = rows[1]!;
    expect(polar.gets).toContain("Your license key");
    expect(polar.gets).toContain("Nothing about your mail or Google accounts");
    expect(polar.when).toContain("about once a day");
    expect(polar.when).toContain("when you come back to the app");
    expect(polar.change?.section).toBe("subscription");

    const updates = (s: AppSettings, onPolar: PolarUse) =>
      leavesRows(s, ids(1), 0, onPolar).find((r) => r.id === "updates")!.when;
    expect(updates(settings(), "used")).toContain("at once when an update is required");
    expect(updates(settings(), "none")).not.toContain("required");
    // With the setting off, it waits to be asked (`RequiredUpdateNotice`).
    expect(updates(settings({ autoCheckUpdates: false }), "used")).not.toContain("required");

    const titles = (onPolar: PolarUse) =>
      staysOnThisComputer(settings(), onPolar).map((l) => l.title);
    const added = ["Your license", "A message waiting for an update"];
    expect(titles("used").filter((t) => !titles("none").includes(t))).toEqual(added);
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
  const stays = (over: Partial<AppSettings> = {}) => lines(over).map((l) => l.text);

  it("gives every line a title, as the rows above have", () => {
    expect(lines().map((l) => l.title)).toEqual([
      "Mail cache",
      "Passwords and sign-ins",
      "Search, codes and tracking numbers",
      "Copied sign-in codes",
      "Apple Intelligence",
      "Saved AI summaries and translations",
      "Templates, searches and choices",
      "Notifications",
      "No account, analytics or crash reports",
    ]);
  });

  // The cache is encrypted since 0.4.0 (mail_core::db::cache, mail_core::sealed),
  // and the page says so, with the one exception: the copy another app opens.
  it("says the cache is encrypted, how many images it keeps, and that an opened copy isn't", () => {
    const cache = stays({ imageCacheMb: 1000 })[0]!;
    expect(cache).toContain("your contacts' photos and up to 1000 MB of downloaded images");
    expect(cache).toContain("encrypted with a key kept in the system keychain");
    expect(cache).toContain(
      "An attachment or image you open in another app gets a temporary unencrypted copy.",
    );
  });

  it("says how long saved summaries and translations stay, by the Keep saved summaries switch", () => {
    const on = settings();
    const summaries = (over: Partial<AppSettings> = {}) =>
      lines(over).find((l) => l.title === "Saved AI summaries and translations")?.text;
    expect(summaries()).toBe(
      "Kept with their conversation or email. A translation is deleted when you close it.",
    );
    expect(summaries({ ai: { ...on.ai, keepSummaries: false } })).toBe(
      "Only until you quit, since Keep saved summaries is off.",
    );
    expect(summaries({ ai: { ...on.ai, keepSummaries: true } })).toBe(
      "Kept with their conversation or email. A translation is deleted when you close it.",
    );
  });

  it("says tracking numbers are found here and leave only on a click", () => {
    // `mail::shipment`: found when an email opens; Track package and View
    // order open the carrier's or store's page only when clicked.
    expect(stays()).toContain(
      "Search, and finding sign-in codes and package tracking numbers, work on the mail stored here. A tracking number or order goes to its carrier, store or tracking site only when you click Track package or View order, which open that page in your browser.",
    );
  });

  it("says a copied sign-in code is marked for clipboard history, not for sync", () => {
    // `code_copy`: arboard's `exclude_from_history` on Windows (not
    // `exclude_from_cloud`), `org.nspasteboard.ConcealedType` on the Mac,
    // `x-kde-passwordManagerHint` on Linux.
    expect(stays()).toContain(
      "A sign-in code you copy with its Copy button is marked as sensitive, so Windows clipboard history and clipboard managers that honor the mark leave it out or hide it. Clipboard sync to your other devices can still send it.",
    );
  });

  it("says what is kept for all accounts, and what goes with an account", () => {
    // Templates, removed suggestions and per-sender image and color choices
    // are kept for every account (`mail_core::templates`,
    // `sender_image_prefs`, `sender_color_prefs`, `sender_color_adapted`);
    // a saved search for one account goes with it (ON DELETE CASCADE), and
    // so does its writing style (`accounts.writing_style`) and the lists
    // it unsubscribed from (`unsubscribed`, ON DELETE CASCADE).
    expect(stays()).toContain(
      "Templates, saved searches, writing styles, addresses you removed from compose suggestions, the image and color choices you made for senders, and the mailing lists you unsubscribed from. Delete all data removes all of them. Removing an account deletes its saved searches, writing style and the lists it left, and keeps the rest.",
    );
  });

  it("says a list is contacted only when you unsubscribe from it", () => {
    // `mail_core::unsubscribe::run`, from the reader's confirmed dialog.
    const r = row(settings(), "unsubscribe");
    expect(r.when).toBe("Only when you press Unsubscribe on an email and confirm.");
    expect(r.change).toBeNull();
  });

  it("says what notifications show, as Settings → Notifications has it", () => {
    expect(
      notificationsLine({ notificationContent: "everything", newMailNotifications: true }),
    ).toBe(
      "New-mail notifications show the sender, the subject and any sign-in code, and stay in the system's list of notifications. Settings → Notifications can show less.",
    );
    expect(notificationsLine({ notificationContent: "sender", newMailNotifications: true })).toBe(
      "New-mail notifications show who sent the email, but not its subject or any sign-in code.",
    );
    expect(notificationsLine({ notificationContent: "nothing", newMailNotifications: true })).toBe(
      "New-mail notifications say there is new mail, but not who sent it or what it says.",
    );
    // Review: with notifications off, it says so rather than describe them.
    expect(
      notificationsLine({ notificationContent: "everything", newMailNotifications: false }),
    ).toBe("New-mail notifications are off.");
    // On the page, before the closing line about analytics.
    const texts = stays({ notificationContent: "sender" });
    expect(texts.at(-2)).toBe(
      notificationsLine({ notificationContent: "sender", newMailNotifications: true }),
    );
    expect(texts.at(-1)).toBe(
      "There's no account with us, and the app sends no analytics or crash reports.",
    );
  });
});
