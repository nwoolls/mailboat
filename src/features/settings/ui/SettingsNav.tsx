import {
  AccountsIcon,
  AdvancedIcon,
  AiIcon,
  AppearanceIcon,
  BackIcon,
  ComposingIcon,
  GeneralIcon,
  IntegrationsIcon,
  type IconProps,
  KeyboardIcon,
  ListIcon,
  NotificationIcon,
  PrivacyIcon,
  RulesIcon,
  SignatureIcon,
  SubscriptionIcon,
  TemplateIcon,
  ToyboxIcon,
  VacationIcon,
  ViewingIcon,
} from "../../../shared/ui/icons";
import { shownSections, type SettingsSectionId } from "../model/sections";

const ICONS: Record<SettingsSectionId, (props: IconProps) => React.ReactNode> = {
  general: GeneralIcon,
  accounts: AccountsIcon,
  subscription: SubscriptionIcon,
  privacy: PrivacyIcon,
  notifications: NotificationIcon,
  appearance: AppearanceIcon,
  list: ListIcon,
  viewing: ViewingIcon,
  composing: ComposingIcon,
  ai: AiIcon,
  integrations: IntegrationsIcon,
  signatures: SignatureIcon,
  templates: TemplateIcon,
  rules: RulesIcon,
  vacation: VacationIcon,
  keyboard: KeyboardIcon,
  toybox: ToyboxIcon,
  advanced: AdvancedIcon,
};

/**
 * The sidebar while Settings is open (as MonoCode's `SettingsNav`): the
 * sections, with Back at the foot where the "+" and gear usually are.
 */
export function SettingsNav({
  section,
  subscription,
  width,
  onSelect,
  onClose,
}: {
  section: SettingsSectionId;
  /** Whether the paid route's Subscription section is listed. */
  subscription: boolean;
  width: number;
  onSelect: (section: SettingsSectionId) => void;
  onClose: () => void;
}) {
  return (
    <nav aria-label="Settings" className="flex h-full shrink-0 flex-col" style={{ width }}>
      <div className="flex-1 overflow-x-hidden overflow-y-auto pb-4 pl-2">
        <div className="mt-2 mb-1 flex h-7 items-center pl-2 text-[11px] font-medium tracking-wide text-muted">
          Settings
        </div>
        {shownSections(subscription).map((s) => (
          <NavRow
            key={s.id}
            label={s.label}
            icon={ICONS[s.id]}
            selected={s.id === section}
            onClick={() => onSelect(s.id)}
          />
        ))}
      </div>
      <div className="flex h-9 shrink-0 items-center pb-1 pl-2">
        <NavRow label="Back" icon={BackIcon} title="Back to mail (Esc)" onClick={onClose} />
      </div>
    </nav>
  );
}

/** A row like the mail sidebar's: a 16px icon, then the name. */
function NavRow({
  label,
  icon: Icon,
  selected = false,
  title,
  onClick,
}: {
  label: string;
  icon: (props: IconProps) => React.ReactNode;
  selected?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-current={selected ? "page" : undefined}
      className={`flex h-7 w-full items-center gap-2 rounded-md pl-2 text-left text-[13px] transition-colors duration-[120ms] ${
        selected
          ? "bg-selection-strong text-content"
          : "text-content/75 hover:bg-selection hover:text-content"
      }`}
    >
      <span
        className={`flex w-4 shrink-0 justify-center ${selected ? "text-content" : "text-content/55"}`}
      >
        <Icon size={15} />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}
