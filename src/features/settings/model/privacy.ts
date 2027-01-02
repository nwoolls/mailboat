import type {
  AiSettings,
  AppSettings_Serialize,
  LicenseInfo,
} from "../../../platform/tauri/bindings";
import { STORE_NAME } from "../../../platform/tauri/bindings";
import { subscriptionRoute } from "../../license/model/license";
import type { SettingsSectionId } from "./sections";

/**
 * What Settings → Privacy lists: everything that leaves this computer, and
 * the setting that decides it, read from the real settings so the page can't
 * drift from what the app does. Read-only; a row with a choice names the
 * section where it is made.
 *
 * One or two short sentences a row, in general words; the details go in the
 * comments here (owner, 2026-12-26). When something changes, reword or
 * generalize the row rather than add a sentence. A test caps the length.
 */
export type PrivacyRow = {
  id:
    | "google"
    | "store"
    | "mailServers"
    | "images"
    | "unsubscribe"
    | "tasks"
    | "updates"
    | "cloudAi"
    | "aiApps";
  where: string;
  /** What it receives. */
  gets: string;
  /** The current choice, in words; none when there's nothing to choose. */
  now: string | null;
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
    uses.push(`list summaries (${providerName(ai.listSummaries)})`);
  }
  // Settings saved without the field get the default, which is automatic.
  if ((ai.readerSummary ?? "auto") !== "off" && isCloudProvider(ai.readerProvider)) {
    uses.push(`conversation summaries (${providerName(ai.readerProvider)})`);
  }
  if (isCloudProvider(ai.writingProvider)) {
    // Translation only where Apple can't do it.
    uses.push(`writing and translation (${providerName(ai.writingProvider)})`);
  }
  if (isCloudProvider(ai.fillProvider)) {
    uses.push(`tasks and events (${providerName(ai.fillProvider)})`);
  }
  return uses;
}

/** Whether the app is in touch with the store; "unread" when the license couldn't be read. */
export type StoreUse = "none" | "used" | "unread";

/**
 * Used on the paid route, or with a license here (a key entered, then the
 * switch to that route left undone). Never in a build without the paid
 * option, nor before someone chooses it. `failed`: reading the license
 * failed, which only a build with the paid option can do, so the page says
 * so rather than leave the store out.
 */
export function storeUse(
  license: LicenseInfo | undefined,
  accounts: readonly { oauthClient: string }[],
  failed: boolean,
): StoreUse {
  const paid = subscriptionRoute(license, accounts) === "paid";
  if (!license) return failed || paid ? "unread" : "none";
  return license.available && (license.state !== "none" || paid) ? "used" : "none";
}

/**
 * `accountIds` are the accounts that exist now: AI apps count only those,
 * and drafts only for accounts they can also read, as the server does.
 * `mailServers` is how many addresses send through their own mail server,
 * or `null` when they couldn't be read. `store` is `storeUse`. `someOff`:
 * an account is off in Settings → Accounts.
 */
export function leavesRows(
  settings: AppSettings_Serialize,
  accountIds: readonly number[],
  mailServers: number | null = 0,
  store: StoreUse = "none",
  someOff = false,
): PrivacyRow[] {
  const uses = cloudUses(settings.ai);
  const exists = new Set(accountIds);
  const read = new Set((settings.mcp.read ?? []).filter((id) => exists.has(id)));
  const drafts = new Set((settings.mcp.drafts ?? []).filter((id) => read.has(id)));

  return [
    // Drafts, search words (typed or saved, when a search reaches past the
    // mail stored here), imported mail (`mail_core::import`) and requests for
    // contacts' photos (`contact_photos`) go to Google too. Calendar events:
    // invitations, and the ones you create from an email (`email_events`),
    // whose guests Google emails if you invite them. An account that's off is
    // refused a client (`AppState::gmail_for`), so nothing is asked for it, until it's removed (which ends its sign-in).
    {
      id: "google",
      where: "Google",
      gets: "Your mail, contacts, calendar events and searches.",
      now: someOff
        ? "An account that’s off isn’t synced, and its mail stays on this computer."
        : null,
      change: null,
    },
    // `mail_core::license::freemius` (what's sent: the key, the product's
    // ID, this computer's number and random ID, and Mac, Windows or Linux) and the watcher
    // in `src-tauri/src/license.rs` (when: a key entered or removed, about
    // once a day, and on coming back to the app while the license isn't
    // confirmed). A place that couldn't be given back when the paid route was
    // left is still given back afterward, which this page doesn't show. Paying happens in the browser.
    ...(store !== "none"
      ? [
          {
            id: "store" as const,
            where: `${STORE_NAME}, which sells the subscription`,
            gets: "Your license key and type of computer, to check your subscription. Nothing from your Google accounts.",
            now: store === "unread" ? "Your license couldn't be read." : null,
            // Settings lists Subscription only once the license is read.
            change:
              store === "unread"
                ? null
                : { section: "subscription" as const, label: "Subscription" },
          },
        ]
      : []),
    // Test connection signs in too, without sending anything.
    {
      id: "mailServers",
      where: "Mail servers you add",
      gets: "Mail sent through those servers, and your sign-ins.",
      now:
        mailServers === null
          ? "Your mail servers couldn't be read."
          : mailServers === 0
            ? "No address uses its own mail server."
            : mailServers === 1
              ? "1 address uses its own mail server."
              : `${mailServers} addresses use their own mail servers.`,
      change: { section: "accounts", label: "Accounts" },
    },
    // `mail_core::mail::images`. With early downloads on (a setting), recent
    // mail's images are downloaded as it arrives (`mail::prefetch`); opening
    // an email downloads any allowed image that isn't stored here yet. Hence
    // "arrived or was opened". A reply, forward or reopened draft, and
    // an image's right-click menu, ask the same hosts for the same images
    // (`quote_preview`, `draft_rule`, `email_image`). A choice saved for a
    // sender wins, except in Spam, which never loads images; Trash loads
    // them only for senders allowed.
    {
      id: "images",
      where: "Images in your mail",
      gets: "Loading an email's images can tell the sender the email arrived or was opened.",
      now: {
        load: "Images usually load. Spam and Trash are stricter.",
        correspondents: "Images usually load only for people you've written to.",
        block: "Images are blocked until you allow them. Spam never loads them.",
      }[settings.remoteImages],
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
      gets: "An unsubscribe request, only when you ask.",
      now: null,
      change: null,
    },
    // `mail_core::todoist`: what the task form shows, a few seconds after
    // it's added. The link to the email names the account it's in.
    {
      id: "tasks",
      where: "Todoist",
      gets: "Tasks you create from an email, with a link to it.",
      now: settings.taskApp === "todoist" ? "Connected." : "Not connected.",
      change: { section: "integrations", label: "Integrations" },
    },
    // The update check's file carries no version; a What's new page's address
    // names its version (`mail_core::whats_new`). After an update, with
    // `showWhatsNew` on, the app asks for that page at each start until it's
    // found, and shows it once. The Beta channel reads its own file from the
    // same website (`beta_endpoint`). On the paid route a required update is
    // also looked for at once, if automatic checks are on
    // (`RequiredUpdateNotice`).
    {
      id: "updates",
      where: "The app's website and GitHub",
      gets: "Requests for updates and What's new. Nothing from your mail.",
      now: settings.autoCheckUpdates
        ? "Checks for updates automatically."
        : "Checks for updates only when you ask.",
      change: { section: "general", label: "General" },
    },
    // `ai::tasks::write` sends the conversation being answered and the
    // account's writing style with each writing request; summaries send only
    // the conversation.
    {
      id: "cloudAi",
      where: "Claude or ChatGPT",
      gets: "Mail, drafts and instructions used for AI. The provider may keep or train on this data.",
      now: uses.length ? `Used in ${uses.join(", ")}.` : "Nothing is set to use a cloud provider.",
      change: { section: "ai", label: "AI" },
    },
    {
      id: "aiApps",
      where: "AI apps you allow",
      gets: "Mail the apps search and read.",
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
  if (!settings.newMailNotifications) return "Off.";
  switch (settings.notificationContent) {
    case "sender":
      return "Show the sender.";
    case "nothing":
      return "Say there's new mail.";
    default:
      return "Show the sender, subject and sign-in codes.";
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
  store: StoreUse = "none",
): readonly StaysLine[] {
  // Settings saved without the field get the default, which keeps them.
  const keep = settings.ai.keepSummaries ?? true;
  return [
    // `mail_core::db::cache` and `mail_core::sealed`, encrypted with a key kept
    // in the system keychain; the opened copies are `sealed::OpenedCopies`,
    // emptied at quit and at the next start.
    {
      title: "Stored mail",
      text: `Your mail, attachments, contact photos and up to ${settings.imageCacheMb} MB of images, encrypted. Copies opened in other apps are not encrypted.`,
    },
    // `mail_core::license::Record`: the key is in the keychain; what
    // Settings → Subscription shows of it is kept with the mail.
    {
      title: store === "none" ? "Passwords and sign-ins" : "Passwords, sign-ins and license key",
      text: "Kept in the system keychain.",
    },
    // `mail::shipment`: found when an email opens; Track package and View
    // order open the carrier's or store's page only when clicked. No "never
    // leaves": an email given to a cloud provider has its number in it.
    {
      title: "Sign-in codes and tracking numbers",
      text: "Found on this computer. Track package opens a page in your browser.",
    },
    // `email_menu::copy_text`: arboard's `exclude_from_history` on Windows
    // (not `exclude_from_cloud`), `org.nspasteboard.ConcealedType` on the
    // Mac, `x-kde-passwordManagerHint` on Linux. Only a mark: a clipboard
    // manager may ignore it.
    {
      title: "Copied sign-in codes",
      text: "Marked as private for clipboard histories. Clipboard sync may still send codes.",
    },
    { title: "Apple Intelligence", text: "Runs on this computer." },
    // `ai::summaries` and `ai::translations`, both cleared by
    // `summaries::forget_unless_kept`. Closing a translation deletes it.
    {
      title: "Saved summaries and translations",
      text: keep ? "Kept with your mail." : "Kept only until you quit.",
    },
    // Templates, per-sender image and color choices, removed suggestions and
    // the people whose mail notifies (`notify_people`)
    // are kept for every account, so removing one keeps them; an account's
    // saved searches, writing style, the lists it left and what its emails
    // say of tasks and events made from them (`email_tasks`,
    // `email_events`) go with it, and so do the Gmail IDs of emails marked
    // "No reply needed" or "Stop waiting" (`nudges_dismissed`, those
    // over 60 days old dropped at the next one) and of emails whose warning
    // was dismissed (`suspicions_dismissed`).
    {
      title: "Templates, searches, tasks, events and choices",
      text: "Delete all data removes all of these.",
    },
    { title: "New-mail notifications", text: notificationsLine(settings) },
    {
      title: "App accounts, analytics and crash reports",
      text: "The app has none of these.",
    },
  ];
}
