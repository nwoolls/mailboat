import type { AiSettings, AppSettings_Serialize } from "../../../platform/tauri/bindings";
import type { SettingsSectionId } from "./sections";

/**
 * What Settings → Privacy lists: everything that leaves this computer, and
 * the setting that decides it, read from the real settings so the page can't
 * drift from what the app does. Read-only; each row names the section where
 * the choice is made.
 */
export type PrivacyRow = {
  id: "google" | "mailServers" | "images" | "updates" | "cloudAi" | "aiApps";
  where: string;
  /** What it receives. */
  gets: string;
  /** When it happens. */
  when: string;
  /** The current choice, in words. */
  now: string;
  /** Where to change it, and the name of that section. */
  section: SettingsSectionId;
  sectionLabel: string;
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

/**
 * `accountIds` are the accounts that exist now: AI apps count only those,
 * and drafts only for accounts they can also read, as the server does.
 * `mailServers` is how many addresses send through their own mail server,
 * or `null` when they couldn't be read.
 */
export function leavesRows(
  settings: AppSettings_Serialize,
  accountIds: readonly number[],
  mailServers: number | null = 0,
): PrivacyRow[] {
  const prefetch = settings.imagePrefetch;
  const block = settings.remoteImages === "block";
  const imagesNow = {
    load: "Images load for everyone",
    correspondents: "Images load for people you've written to",
    block: "Images are blocked until you allow a sender",
  }[settings.remoteImages];
  let imagesWhen: string;
  if (block) {
    imagesWhen = prefetch
      ? "Only for senders you've allowed: as their recent mail arrives, and when you open older mail."
      : "Only when you open an email from a sender you've allowed.";
  } else {
    imagesWhen = prefetch
      ? "As recent mail arrives (the last two weeks), so opening it normally makes no request. Older mail, and an image that failed to download, load when you open the email."
      : "When you open an email.";
  }
  // The quote under a reply or forward, and a reopened draft, follow the
  // rule of the email they come from (`quote_preview`, `draft_rule`); a
  // reopened draft whose email isn't here waits for Show here
  // (`DraftImages.tsx`), whatever the setting.
  // The menu over an email's image fetches a web image again
  // (`email_image` in commands.rs); an inline or downloaded one is already
  // in the email.
  imagesWhen +=
    " A reply, forward or reopened draft loads the images of the email it comes from as that email would. A reopened draft whose email isn't on this computer loads them only when you choose Show here. Saving, copying or opening an image from its right-click menu downloads it again if it wasn't downloaded already.";

  const uses = cloudUses(settings.ai);
  const exists = new Set(accountIds);
  const read = new Set((settings.mcp.read ?? []).filter((id) => exists.has(id)));
  const drafts = new Set((settings.mcp.drafts ?? []).filter((id) => read.has(id)));

  return [
    {
      id: "google",
      where: "Google",
      gets: "Your mail, drafts, contacts and meeting invitations, and your search words, typed or saved, when a search goes past the mail stored here.",
      when: "Whenever it syncs, when you act on mail, and when a list or search reaches older mail.",
      now: "Always. It is your mail.",
      section: "accounts",
      sectionLabel: "Accounts",
    },
    {
      id: "mailServers",
      where: "Mail servers you add",
      gets: "Each email you send from an address set up with its own mail server, and the user name and password that address signs in with. The copy in Sent goes to Google; one Google can't take at once waits in the mail cache and is tried again after each sync, up to 50 times.",
      when:
        mailServers === null
          ? "When you send from an address set up with its own mail server, and when you press Test connection."
          : mailServers
            ? "When you send from one of those addresses, and when you press Test connection."
            : "Only when you press Test connection while adding an address.",
      now:
        mailServers === null
          ? "The addresses set up with their own mail server couldn't be read."
          : mailServers
            ? mailServers === 1
              ? "1 address sends through its own mail server."
              : `${mailServers} addresses send through their own mail servers.`
            : "No address sends through its own mail server.",
      section: "accounts",
      sectionLabel: "Accounts",
    },
    {
      id: "images",
      where: "The sender's image host",
      gets: "A request for each remote image, which tells the sender the email arrived.",
      when: imagesWhen,
      now: `${imagesNow}. A choice you saved for a sender wins, except in Spam, which is always blocked. In Trash, only allowed senders load. Downloaded images are kept up to ${settings.imageCacheMb} MB, then the least recently shown are removed and load again when you open the email.`,
      section: "viewing",
      sectionLabel: "Viewing",
    },
    {
      id: "updates",
      where: "The update server, then GitHub",
      gets: "A request for a small file when it checks: no mail, and not the app's version. Installing an update downloads it from GitHub, which tells GitHub your kind of computer.",
      when: settings.autoCheckUpdates
        ? "At launch and about once a day, and when you press Check for updates or install."
        : "When you press Check for updates or install an update.",
      now:
        (settings.autoCheckUpdates ? "Checking automatically" : "Not checking automatically") +
        (settings.updateChannel === "beta" ? ", on the Beta channel." : "."),
      section: "general",
      sectionLabel: "General",
    },
    {
      id: "cloudAi",
      where: "Claude or ChatGPT",
      gets: "What it is asked about: a conversation to summarize or answer (up to the email you reply to), or the text, instructions and selection you give it, so the provider may keep it or train on it.",
      when: uses.length ? "Only for what is set to it." : "Never.",
      now: uses.length ? `Used for ${uses.join("; ")}.` : "Nothing is set to a cloud provider.",
      section: "ai",
      sectionLabel: "AI",
    },
    {
      id: "aiApps",
      where: "AI apps you allow",
      gets: "The mail they search and read, over a connection on this computer.",
      when: read.size ? "When the app asks." : "Never.",
      now: read.size
        ? `Can read ${read.size} of ${exists.size} accounts, and save drafts for ${drafts.size}.`
        : "Off for every account.",
      section: "ai",
      sectionLabel: "AI",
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
      return "New-mail notifications show the sender, the subject and any sign-in code, on screen and in the system's list of notifications. Settings → Notifications can show less.";
  }
}

/** What never leaves the computer, for the second half of the page, with this computer's notifications line. */
export function staysOnThisComputer(
  settings: Pick<AppSettings_Serialize, "notificationContent" | "newMailNotifications">,
): readonly string[] {
  return [
    ...STAYS_ON_THIS_COMPUTER.slice(0, -1),
    notificationsLine(settings),
    STAYS_ON_THIS_COMPUTER.at(-1)!,
  ];
}

/** What never leaves the computer, whatever the settings. */
export const STAYS_ON_THIS_COMPUTER: readonly string[] = [
  "Your mail cache, with the attachments and images it keeps, encrypted with a key kept in the system keychain. An attachment or an email's image you open in another app gets an unencrypted copy, deleted when the app quits or starts again once no other app has it open.",
  "Sign-in tokens, and the passwords of mail servers you add, kept in the system keychain and never in a file. A password is sent only to its own mail server.",
  "Searching the mail stored here, and finding the sign-in codes and package tracking numbers in it. A package's number or order goes to its carrier, its store or the tracking site its email links to only when you click Track package or View order, which open that page in your browser.",
  "A sign-in code copied with its Copy button is marked as sensitive, so Windows leaves it out of its clipboard history, and clipboard managers that honor the mark leave it out or hide it. The mark doesn't turn off clipboard sync to your other devices, though on Windows the code goes only when sync is automatic, since manual sync sends what you pick from the history.",
  "Summaries and writing help from Apple Intelligence.",
  "Saved summaries stay until they are written again, cleared, or removed with their conversation or by an update, or until you quit if you turn off Keep saved summaries.",
  "Addresses you removed from compose suggestions, for all your accounts, until you restore them or delete all data. Removing an account keeps them.",
  "Your templates, for all your accounts, until you delete them or delete all data. Removing an account keeps them.",
  "Your saved searches, until you delete them or delete all data; one saved for a single account is deleted with that account.",
  "Each account's writing style, until you change it, remove the account or delete all data. It goes out only with that account's requests for writing help, when Claude or ChatGPT writes.",
  "The image and color choices you make for a sender, for all your accounts, until you delete all data. Removing an account keeps them.",
  "No account with us, no analytics and no crash reports.",
];
