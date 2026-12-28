import { useEffect, useRef } from "react";
import type { Account, AccountId, AccountSyncState } from "../../../platform/tauri/bindings";
import { sectionFor, type SettingsSectionId } from "../model/sections";
import { RulesSection } from "../../rules/ui/RulesSection";
import { AiSection } from "../../ai/ui/AiSection";
import { SignaturesSection } from "../../signatures/ui/SignaturesSection";
import { TemplatesSection } from "../../templates/ui/TemplatesSection";
import type { TemplateSettingsTarget } from "../../templates/ui/TemplatePicker";
import { VacationSection } from "../../vacation/ui/VacationSection";
import { SubscriptionSection } from "../../license/ui/SubscriptionSection";
import { IntegrationsSection } from "../../tasks/ui/IntegrationsSection";
import { PageHeader } from "./controls";
import {
  AccountsSection,
  AppearanceSection,
  ComposingSection,
  GeneralSection,
  KeyboardSection,
  ListSection,
  NotificationsSection,
  PrivacySection,
  ToyboxSection,
  AdvancedSection,
  ViewingSection,
} from "./SettingsSections";
import { imeKey } from "../../../shared/lib/platform";

const NO_TEMPLATE_TARGET: TemplateSettingsTarget = { edit: null };
const ignore = () => {};

/**
 * The open section, in a rounded panel where the list and reader were (as
 * MonoCode's `SettingsView`). Esc closes Settings, after menus, dialogs
 * and text fields have had it.
 */
export function SettingsPage({
  section,
  accounts,
  syncStates,
  onAccountRemoved,
  onSelect,
  onClose,
  templateTarget = NO_TEMPLATE_TARGET,
  onTemplateTargetSeen = ignore,
  keyWanted = false,
  onKeySeen = ignore,
}: {
  section: SettingsSectionId;
  accounts: Account[];
  syncStates: AccountSyncState[];
  onAccountRemoved: (id: AccountId) => void;
  onSelect: (section: SettingsSectionId) => void;
  onClose: () => void;
  /** A template to open in Settings → Templates (from the composer or ⌘K). */
  templateTarget?: TemplateSettingsTarget;
  onTemplateTargetSeen?: () => void;
  /** Settings → Subscription opens its key field (from the ended banner). */
  keyWanted?: boolean;
  onKeySeen?: () => void;
}) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || imeKey(e)) return;
      if (e.target instanceof Element && e.target.closest("[role=menu], [role=dialog], dialog"))
        return;
      // A modal dialog is open (its own Esc closes it), even if focus was
      // left on the page body, as when a button that had it went away.
      if (document.querySelector("dialog[open]")) return;
      // A message being written (compose card) minimises itself instead.
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
      if (
        (e.target instanceof HTMLInputElement && e.target.type !== "range") ||
        e.target instanceof HTMLTextAreaElement
      ) {
        e.target.blur();
        return;
      }
      e.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { label, description } = sectionFor(section);
  const header = (action?: React.ReactNode) => (
    <PageHeader title={label} description={description} action={action} />
  );

  return (
    <section
      aria-label={`Settings: ${label}`}
      className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      {/* Keyed, so each section starts at the top. */}
      <div key={section} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-8 pt-8 pb-16">
          {section === "accounts" ? (
            <AccountsSection
              accounts={accounts}
              syncStates={syncStates}
              onAccountRemoved={onAccountRemoved}
              header={header}
            />
          ) : section === "appearance" ? (
            <AppearanceSection header={header} />
          ) : section === "rules" ? (
            <RulesSection accounts={accounts} header={header} />
          ) : (
            header()
          )}
          {section === "general" && <GeneralSection />}
          {section === "privacy" && (
            <PrivacySection
              accounts={accounts}
              onSelect={(next) => {
                onSelect(next);
                // The button that was pressed goes away with the section: put
                // focus on the new section's title, so a keyboard user isn't left behind.
                requestAnimationFrame(() =>
                  document.querySelector<HTMLElement>("[aria-label^='Settings: '] h1")?.focus(),
                );
              }}
            />
          )}
          {section === "subscription" && (
            <SubscriptionSection keyWanted={keyWanted} onKeySeen={onKeySeen} />
          )}
          {section === "notifications" && <NotificationsSection />}
          {section === "list" && <ListSection />}
          {section === "viewing" && <ViewingSection />}
          {section === "composing" && <ComposingSection />}
          {section === "ai" && <AiSection />}
          {section === "integrations" && <IntegrationsSection />}
          {section === "signatures" && <SignaturesSection accounts={accounts} />}
          {section === "templates" && (
            <TemplatesSection target={templateTarget} onTargetSeen={onTemplateTargetSeen} />
          )}
          {section === "vacation" && <VacationSection accounts={accounts} />}
          {section === "keyboard" && <KeyboardSection />}
          {section === "toybox" && <ToyboxSection />}
          {section === "advanced" && <AdvancedSection />}
        </div>
      </div>
    </section>
  );
}
