import type {
  AiSettings,
  AppSettings_Serialize,
  LicenseInfo,
} from "../../../platform/tauri/bindings";
import { subscriptionRoute } from "../../license/model/license";
import type { SettingsSectionId } from "./sections";

/**
 * What Settings → Privacy lists: everything that leaves this computer, and
 * the setting that decides it, read from the real settings so the page can't
 * drift from what the app does. Read-only; a row with a choice names the
 * section where it is made.
 */
export type PrivacyRow = {
  id:
    | "google"
    | "polar"
    | "mailServers"
    | "images"
    | "unsubscribe"
    | "updates"
    | "cloudAi"
    | "aiApps";
  where: string;
  /** What it receives. */
  gets: string;
  /** When it happens. */
  when: string;
  /** The current choice, in words. */
  now: string;
  /** Where to change it, and the name of that section; none when nothing
   * changes it (mail always goes through Google). */
  change: { section: SettingsSectionId; label: string } | null;
};

/**
 * Anything but Apple Intelligence (which runs on this Mac) is taken as a
 * provider's cloud, so a provider added later is disclosed until this learns it.
 */
export function isCloudProvider(provider: string | null | undefined): boolean {
  return provider != null && provider !== "apple";
}

const NAMES: Record<string, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
};

function providerName(provider: string | null | undefined): string {
  return NAMES[provider ?? ""] ?? provider ?? "";
}

/** The parts of AI that go to a cloud provider, one phrase each. Empty when none do. */
export function cloudUses(ai: AiSettings): string[] {
  const uses: string[] = [];
  if (isCloudProvider(ai.listSummaries)) {
    uses.push(`one-line summaries in the list (${providerName(ai.listSummaries)})`);
  }
  // Settings saved without the field get the default, which is automatic.
  const reader = ai.readerSummary ?? "auto";
  if (reader !== "off" && isCloudProvider(ai.readerProvider)) {
    const how = reader === "auto" ? "automatic" : "when you press Summarize";
    uses.push(`the summary above a conversation, ${how} (${providerName(ai.readerProvider)})`);
  }
  if (isCloudProvider(ai.writingProvider)) {
    uses.push(`writing help, and translation Apple can't do (${providerName(ai.writingProvider)})`);
  }
  return uses;
}

/** Whether the app is in touch with Polar; "unread" when the license couldn't be read. */
export type PolarUse = "none" | "used" | "unread";

/**
 * Used on the paid route, or with a license here (a key entered, then the
 * switch to that route left undone). Never in a build without the paid
 * option, nor before someone chooses it. `failed`: reading the license
 * failed, which only a build with the paid option can do, so the page says
 * so rather than leave Polar out.
 */
export function polarUse(
  license: LicenseInfo | undefined,
  accounts: readonly { oauthClient: string }[],
  failed: boolean,
): PolarUse {
  const paid = subscriptionRoute(license, accounts) === "paid";
  if (!license) return failed || paid ? "unread" : "none";
  return license.available && (license.state !== "none" || paid) ? "used" : "none";
}

/**
 * `accountIds` are the accounts that exist now: AI apps count only those,
 * and drafts only for accounts they can also read, as the server does.
 * `mailServers` is how many addresses send through their own mail server,
 * or `null` when they couldn't be read. `polar` is `polarUse`.
 */
export function leavesRows(
  settings: AppSettings_Serialize,
  accountIds: readonly number[],
  mailServers: number | null = 0,
  polar: PolarUse = "none",
): PrivacyRow[] {
  const prefetch = settings.imagePrefetch;
  const block = settings.remoteImages === "block";
  const imagesNow = {
    load: "Images load for everyone",
    correspondents: "Images load for people you've written to",
    block: "Images are blocked until you allow a sender",
  }[settings.remoteImages];
  // A reply, forward or reopened draft, and an image's right-click menu,
  // ask the same hosts for the same images (`quote_preview`, `draft_rule`,
  // `email_image`), so the row covers them without naming each.
  let imagesWhen: string;
  if (block) {
    imagesWhen = prefetch
      ? "Only for senders you've allowed: as their recent mail arrives, and when you open older mail."
      : "Only when you open an email from a sender you've allowed.";
  } else {
    imagesWhen = prefetch
      ? "As recent mail arrives (the last two weeks), so opening it usually makes no request. Older mail loads its images when you open it."
      : "When you open an email.";
  }

  const uses = cloudUses(settings.ai);
  const exists = new Set(accountIds);
  const read = new Set((settings.mcp.read ?? []).filter((id) => exists.has(id)));
  const drafts = new Set((settings.mcp.drafts ?? []).filter((id) => read.has(id)));

  return [
    {
      id: "google",
      where: "Google",
      gets: "Your mail and drafts, contacts and meeting invitations, and your search words, typed or saved, when a search reaches past the mail stored here.",
      // `contact_photos`: the photos are downloaded from Google's image
      // host after a sync pass, once the contacts are read.
      // `mail_core::import`: an export's emails go to the account chosen.
      when: "When the app syncs (a sync also downloads your contacts' photos), when you act on mail or import emails from an export, and when a list or search reaches older mail.",
      now: "Always, for every account you add.",
      change: null,
    },
    // `mail_core::license::polar` (what's sent) and the watcher in
    // `src-tauri/src/license.rs` (when). Paying happens in the browser.
    ...(polar !== "none"
      ? [
          {
            id: "polar" as const,
            where: "Polar, which sells the subscription",
            gets: "Your license key, the IDs Polar gave the store and this computer, and whether this is a Mac, Windows or Linux computer. Nothing about your mail or Google accounts.",
            when: "When a key is entered or removed here, about once a day, and when you come back to the app while Polar hasn't confirmed your license.",
            now:
              polar === "unread"
                ? "Your license couldn't be read, so this may not apply to you."
                : "Only while this computer has a license, or when you enter a key.",
            // Settings lists Subscription only once the license is read.
            change:
              polar === "unread"
                ? null
                : { section: "subscription" as const, label: "Subscription" },
          },
        ]
      : []),
    {
      id: "mailServers",
      where: "Mail servers you add",
      gets: "Mail you send from those addresses, and the user name and password each one signs in with.",
      when:
        mailServers === null
          ? "When you send from an address with its own mail server. Test connection only signs in."
          : mailServers
            ? "When you send from one of them. Test connection only signs in."
            : "Only the sign-in, when you press Test connection while adding an address.",
      now:
        mailServers === null
          ? "The addresses set up with their own mail server couldn't be read."
          : mailServers
            ? mailServers === 1
              ? "1 address sends through its own mail server."
              : `${mailServers} addresses send through their own mail servers.`
            : "No address sends through its own mail server.",
      change: { section: "accounts", label: "Accounts" },
    },
    {
      id: "images",
      where: "Senders' image hosts",
      gets: "A request for each remote image, which tells the sender the email arrived.",
      when: imagesWhen,
      now: `${imagesNow}. A choice you saved for a sender wins, except in Spam, which never loads images. Trash loads them only for senders you've allowed.`,
      change: { section: "viewing", label: "Viewing" },
    },
    // `mail_core::unsubscribe`: the one-click request goes from this
    // computer; the `mailto:` kind is an email sent through Google (or the
    // address's own server), and a page opens in the browser. The row leaves
    // the page out: the app sends nothing for it, the browser opens a link,
    // as with any link in an email (owner, 2026-12-17).
    {
      id: "unsubscribe",
      where: "Mailing lists you leave",
      gets: "A request to the list's own address saying you want no more of its mail, or an unsubscribe email from your address, as the list asks.",
      when: "Only when you press Unsubscribe on an email and confirm.",
      now: "Never on its own.",
      change: null,
    },
    {
      id: "updates",
      where: "The app's website and GitHub",
      // The update check's file carries no version; a What's new page's
      // address names its version (`mail_core::whats_new`).
      gets: "A request for a small file, with no mail and not the app's version. Installing an update downloads it from GitHub. What's new shows a version's page from the website, which sees that version.",
      when:
        (settings.autoCheckUpdates
          ? "At launch and about once a day, and when you press Check for updates, install or open What's new." +
            // The paid route's `RequiredUpdateNotice`.
            (polar !== "none" ? " Also at once when an update is required." : "")
          : "When you press Check for updates, install an update or open What's new.") +
        (settings.showWhatsNew
          ? " After an update, it also asks for the new version's What's new page at start, until it finds it, and shows it once."
          : ""),
      now:
        (settings.autoCheckUpdates ? "Checking automatically" : "Not checking automatically") +
        (settings.updateChannel === "beta" ? ", on the Beta channel." : ".") +
        (settings.showWhatsNew
          ? " Showing what's new after an update."
          : " Not showing what's new after an update."),
      change: { section: "general", label: "General" },
    },
    {
      id: "cloudAi",
      where: "Claude or ChatGPT",
      // `ai::tasks::write` sends the account's writing style with each
      // writing request; summaries send only the conversation.
      gets: "What you ask it to work on: a conversation to summarize or answer, or your draft, instructions and writing style when it helps you write. The provider may keep it or train on it.",
      when: "",
      now: uses.length ? `Used for ${uses.join("; ")}.` : "Nothing is set to a cloud provider.",
      change: { section: "ai", label: "AI" },
    },
    {
      id: "aiApps",
      where: "AI apps you allow",
      gets: "The mail they search and read, over a connection on this computer.",
      when: "",
      now: read.size
        ? `Can read ${read.size} of ${exists.size} accounts, and save drafts for ${drafts.size}.`
        : "Off for every account.",
      change: { section: "ai", label: "AI" },
    },
  ];
}

/**
 * What new-mail notifications show on this computer, from Settings →
 * Notifications. They never leave it, but they stay in the system's list
 * of notifications, where anyone at the computer can read them.
 */
export function notificationsLine(
  settings: Pick<AppSettings_Serialize, "notificationContent" | "newMailNotifications">,
): string {
  if (!settings.newMailNotifications) return "New-mail notifications are off.";
  switch (settings.notificationContent) {
    case "sender":
      return "New-mail notifications show who sent the email, but not its subject or any sign-in code.";
    case "nothing":
      return "New-mail notifications say there is new mail, but not who sent it or what it says.";
    default:
      return "New-mail notifications show the sender, the subject and any sign-in code, and stay in the system's list of notifications. Settings → Notifications can show less.";
  }
}

/** One line of what stays on the computer: a short title, then the detail. */
export type StaysLine = { title: string; text: string };

/** What never leaves the computer, read from the settings that change it. */
export function staysOnThisComputer(
  settings: Pick<
    AppSettings_Serialize,
    "notificationContent" | "newMailNotifications" | "imageCacheMb" | "ai"
  >,
  polar: PolarUse = "none",
): readonly StaysLine[] {
  // Settings saved without the field get the default, which keeps them.
  const keep = settings.ai.keepSummaries ?? true;
  return [
    // `mail_core::db::cache` and `mail_core::sealed`; the opened copies are
    // `sealed::OpenedCopies`, emptied at quit and at the next start.
    {
      title: "Mail cache",
      text: `Your mail, with its attachments, your contacts' photos and up to ${settings.imageCacheMb} MB of downloaded images, encrypted with a key kept in the system keychain. An attachment or image you open in another app gets a temporary unencrypted copy.`,
    },
    {
      title: "Passwords and sign-ins",
      text: "Sign-in tokens, and the passwords of mail servers you add, kept in the system keychain, never in a file.",
    },
    // `mail_core::license::Record`, and `mail_core::compose::kept`.
    ...(polar !== "none"
      ? [
          {
            title: "Your license",
            text: "The license key is kept in the system keychain. What Settings → Subscription shows of it, the ID Polar gave this computer and when Polar last answered are kept with your mail.",
          },
          {
            title: "A message waiting for an update",
            text: "If a message you're writing can't be saved to Gmail until you update, it's kept with your mail until it's saved, sent or discarded.",
          },
        ]
      : []),
    // `mail::shipment`: found when an email opens; Track package and View
    // order open the carrier's or store's page only when clicked.
    {
      title: "Search, codes and tracking numbers",
      text: "Search, and finding sign-in codes and package tracking numbers, work on the mail stored here. A tracking number or order goes to its carrier, store or tracking site only when you click Track package or View order, which open that page in your browser.",
    },
    // `code_copy`: arboard's `exclude_from_history` on Windows (not
    // `exclude_from_cloud`), `org.nspasteboard.ConcealedType` on the Mac,
    // `x-kde-passwordManagerHint` on Linux.
    {
      title: "Copied sign-in codes",
      text: "A sign-in code you copy with its Copy button is marked as sensitive, so Windows clipboard history and clipboard managers that honor the mark leave it out or hide it. Clipboard sync to your other devices can still send it.",
    },
    {
      title: "Apple Intelligence",
      text: "Summaries and writing help from Apple Intelligence.",
    },
    // `ai::summaries` and `ai::translations`, both cleared by
    // `summaries::forget_unless_kept`.
    {
      title: "Saved AI summaries and translations",
      text: keep
        ? "Kept with their conversation or email. A translation is deleted when you close it."
        : "Only until you quit, since Keep saved summaries is off.",
    },
    // Templates are shared by all accounts, and per-sender image and
    // color choices are kept by address; suggestions removed are kept until
    // restored; a saved search for one account and a writing style go
    // with the account (`saved_searches`, `accounts.writing_style`).
    {
      title: "Templates, searches and choices",
      text: "Templates, saved searches, writing styles, addresses you removed from compose suggestions, the image and color choices you made for senders, and the mailing lists you unsubscribed from. Delete all data removes all of them. Removing an account deletes its saved searches, writing style and the lists it left, and keeps the rest.",
    },
    { title: "Notifications", text: notificationsLine(settings) },
    {
      title: "No account, analytics or crash reports",
      text: "There's no account with us, and the app sends no analytics or crash reports.",
    },
  ];
}
