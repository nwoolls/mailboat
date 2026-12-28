import { APP_NAME } from "../../../shared/lib/brand";
/**
 * The Settings page's sections, in the order decided in the roadmap
 * (Milestone 5). Only sections with something in them are listed. The
 * plan's "Sidebar & List" is "List" until the sidebar has settings.
 */
export type SettingsSectionId =
  | "general"
  | "accounts"
  | "subscription"
  | "notifications"
  | "appearance"
  | "list"
  | "viewing"
  | "composing"
  | "ai"
  | "integrations"
  | "signatures"
  | "templates"
  | "rules"
  | "vacation"
  | "keyboard"
  | "toybox"
  | "privacy"
  | "advanced";

export type SettingsSection = { id: SettingsSectionId; label: string; description: string };

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    id: "general",
    label: "General",
    description: "Open at login, email links and updates.",
  },
  {
    id: "accounts",
    label: "Accounts",
    description: "Your Gmail accounts.",
  },
  {
    id: "subscription",
    label: "Subscription",
    description: `How ${APP_NAME} signs in to Gmail.`,
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "New-mail alerts and the unread count.",
  },
  { id: "appearance", label: "Appearance", description: `How ${APP_NAME} looks.` },
  {
    id: "list",
    label: "List",
    description: "How conversations look in the list, and what swipes do.",
  },
  {
    id: "viewing",
    label: "Viewing",
    description: "Reading, search and images.",
  },
  { id: "composing", label: "Composing", description: "Writing and sending mail." },
  {
    id: "ai",
    label: "AI",
    description: "Summaries, help writing, and AI apps that can use your mail.",
  },
  {
    id: "integrations",
    label: "Integrations",
    description: `Other apps ${APP_NAME} works with.`,
  },
  {
    id: "signatures",
    label: "Signatures",
    description: "Added to mail from each address, here and in Gmail.",
  },
  {
    id: "templates",
    label: "Templates",
    description: "Emails you write often, for all your accounts.",
  },
  {
    id: "rules",
    label: "Rules",
    description: `Gmail filters, which work even when ${APP_NAME} is closed.`,
  },
  {
    id: "vacation",
    label: "Vacation responder",
    description: `Gmail’s automatic reply, sent even when ${APP_NAME} is closed.`,
  },
  { id: "keyboard", label: "Keyboard", description: "Every keyboard shortcut." },
  {
    id: "toybox",
    label: "Toybox",
    description: "Playful extras, just for fun.",
  },
  {
    id: "privacy",
    label: "Privacy",
    description: "Everything that leaves this computer, and what stays on it.",
  },
  {
    id: "advanced",
    label: "Advanced",
    description: "For when something goes wrong.",
  },
];

/**
 * The sections the sidebar lists: Subscription only on the paid route
 * (`showsSubscription`).
 */
export function shownSections(subscription: boolean): readonly SettingsSection[] {
  return subscription
    ? SETTINGS_SECTIONS
    : SETTINGS_SECTIONS.filter((s) => s.id !== "subscription");
}

export function sectionFor(id: SettingsSectionId): SettingsSection {
  return SETTINGS_SECTIONS.find((s) => s.id === id) ?? SETTINGS_SECTIONS[0]!;
}
