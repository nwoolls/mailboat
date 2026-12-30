import { useId, useState, useSyncExternalStore } from "react";
import {
  commands,
  type Account,
  type AccountId,
  type AccountSyncState,
  type UpdateChannel,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { showToast } from "../../../shared/lib/toast";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { formatSize } from "../../reader/model/attachments";
import { restoreWindowDefaults } from "./restoreDefaults";
import {
  useAppInfo,
  useAccounts,
  useAppSettings,
  useCacheSize,
  useClearCache,
  useClearImageCache,
  useDefaultMailApp,
  useHiddenContacts,
  useHideContact,
  useImageCacheSize,
  useIdentities,
  useOutsideRule,
  useMakeDefaultMailApp,
  useOpenAtLogin,
  useSetOpenAtLogin,
  useSaveAppSettings,
  useAllAccounts,
  useSetAccountColor,
  useSetAccountInAll,
  useSetAccountNotifications,
  useLicense,
  useSmtpIdentities,
} from "../../../shared/lib/queries";
import { syncHint } from "../../accounts/model/accounts";
import { signInAgainReason } from "../../accounts/model/permissions";
import { AccountAvatar } from "../../accounts/ui/AccountAvatar";
import { DeleteAllDataDialog } from "../../accounts/ui/DeleteAllDataDialog";
import { RemoveAccountDialog } from "../../accounts/ui/RemoveAccountDialog";
import { useSetAccountActive } from "../../accounts/ui/useSetAccountActive";
import { useSignIn } from "../../accounts/ui/useSignIn";
import { explainSignInError } from "../../onboarding/model/onboarding";
import { SHORTCUTS } from "../../mailbox/model/shortcuts";
import type {
  AppSettings,
  DockBadge,
  EmailColors,
  NotificationContent,
  NotifyFor,
  RemoteImages,
  Theme,
} from "../../../platform/tauri/bindings";
import {
  ACCENTS,
  DEFAULT_APPEARANCE,
  isDefault,
  seeThrough,
  tintFor,
  withTint,
} from "../model/appearance";
import { Button, ChoiceGrid, Group, Row, Segmented, Slider, Swatches, Toggle } from "./controls";
import { InboxCategoriesGroup } from "./InboxCategoriesGroup";
import { SmtpAddressesRow } from "./SmtpAddresses";
import { SCREENSAVERS } from "../../screensaver/model/catalog";
import {
  PALETTES,
  type PaletteId,
  paletteColors,
  parseColor,
} from "../../screensaver/model/palettes";
import { screensaverPrefs } from "../../screensaver/ui/prefs";
import { RandomPreview, ScenePreview } from "../../screensaver/ui/ScenePreview";
import type { AfterRemoval } from "../../mailbox/model/threadActions";
import { viewingPrefs } from "../../mailbox/ui/viewingPrefs";
import { listPrefs } from "../../mailbox/ui/listPrefs";
import { TOYS } from "../../emptyToys/model/toys";
import { REDUCED_MOTION_EFFECTS, reducedMotionIntro } from "../../emptyToys/model/reducedMotion";
import { useReducedMotion } from "../../../shared/lib/reducedMotion";
import { TOYBOX_STYLES } from "../../emptyToys/model/style";
import { emptyToy, setToyOn, toyboxStyle } from "../../emptyToys/ui/prefs";
import { type Density, SWIPE_CHOICES, type SwipeChoice } from "../../mailbox/model/listPrefs";
import {
  MARK_READ_DELAY_MS,
  type MarkRead,
  type DeleteKey,
  type MessageOrder,
} from "../../mailbox/model/viewingPrefs";
import { UNDO_SEND_CHOICES } from "../../compose/model/composingPrefs";
import { FONTS, SIZES } from "../../compose/model/fonts";
import { sameEmail } from "../../compose/model/addresses";
import { composingPrefs } from "../../compose/ui/composingPrefs";
import { TEXT_SIZES } from "../model/textSize";
import { minutesOf, timeValue } from "../model/quietHours";
import { textSize } from "./textSize";
import { setFeatureFlag, useFeatureFlags } from "../../../shared/lib/featureFlags";
import { useAppearance } from "./useAppearance";
import { LicensesDialog } from "./LicensesDialog";
import { AppIconPicker } from "./AppIconPicker";
import { IS_MAC, PLATFORM, revealLabel } from "../../../shared/lib/platform";
import { iconSetting, shownIcon } from "../model/appIcon";
import { defaultMailAppRow } from "../model/mailApp";
import { openAtLoginRow } from "../model/openAtLogin";
import { describeImageCache, IMAGE_CACHE_SIZES } from "../model/imageCache";
import { APP_NAME } from "../../../shared/lib/brand";
import { leavesRows, storeUse, staysOnThisComputer } from "../model/privacy";
import type { SettingsSectionId } from "../model/sections";
import { canCheck, describeUpdate, pageVersion } from "../../updates/model/update";
import { checkForUpdates, installUpdate, useUpdateState } from "../../updates/ui/updateStore";
import { openWhatsNew } from "../../updates/ui/whatsNewStore";

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function GeneralSection() {
  const info = useAppInfo().data;
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  const update = useUpdateState();

  const [showingLicenses, setShowingLicenses] = useState(false);
  return (
    <>
      <SystemGroup />
      <Group title="About">
        <Row label={`${APP_NAME}`} description={info ? `Version ${info.version}` : undefined}>
          {info && (
            <Button onClick={() => openWhatsNew({ from: "app" })}>
              What’s new in {pageVersion(info.version) ?? info.version}
            </Button>
          )}
        </Row>
        <Row label="Updates" description={describeUpdate(update)}>
          {update.kind === "available" ? (
            <Button onClick={() => void installUpdate()}>Install and restart</Button>
          ) : (
            <Button disabled={!canCheck(update)} onClick={() => void checkForUpdates()}>
              Check for updates
            </Button>
          )}
        </Row>
        <Row
          label="Update channel"
          description={
            settings?.updateChannel === "beta"
              ? "Switching to Stable never installs an older version."
              : "Beta gets test versions first, which may have bugs."
          }
        >
          <select
            aria-label="Update channel"
            value={settings?.updateChannel ?? "stable"}
            // Not while a look or an install is running: its answer would be
            // for the channel the person just left.
            disabled={!settings || !canCheck(update)}
            onChange={(e) =>
              settings &&
              save.mutate(
                { ...settings, updateChannel: e.target.value as UpdateChannel },
                {
                  onSuccess: () => void checkForUpdates(),
                  onError: (err) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(err)}` }),
                },
              )
            }
            className={SELECT_CLASS}
          >
            <option value="stable">Stable</option>
            <option value="beta">Beta</option>
          </select>
        </Row>
        <Row
          label="Check for updates automatically"
          description="About once a day. Updates never install on their own."
        >
          <Toggle
            label="Check for updates automatically"
            on={settings?.autoCheckUpdates ?? true}
            disabled={!settings}
            onChange={(autoCheckUpdates) =>
              settings &&
              save.mutate(
                { ...settings, autoCheckUpdates },
                {
                  onError: (e) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
                },
              )
            }
          />
        </Row>
        <Row label="Show what’s new after an update">
          <Toggle
            label="Show what’s new after an update"

            on={settings?.showWhatsNew ?? true}
            disabled={!settings}
            onChange={(showWhatsNew) =>
              settings &&
              save.mutate(
                { ...settings, showWhatsNew },
                {
                  onError: (e) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
                },
              )
            }
          />
        </Row>
        <Row label="Open-source licenses">
          <Button onClick={() => setShowingLicenses(true)}>Show licenses</Button>
        </Row>
      </Group>
      {showingLicenses && <LicensesDialog onClose={() => setShowingLicenses(false)} />}
    </>
  );
}

/**
 * Everything that leaves this computer and the setting behind it, read from
 * the real settings. Read-only: each row links to the section where it is
 * changed, so there is still one place to change each thing.
 */
export function PrivacySection({ onSelect }: { onSelect: (section: SettingsSectionId) => void }) {
  const accounts = useAllAccounts().data ?? [];
  const inUse = accounts.filter((a) => a.active);
  const settings = useAppSettings().data;
  const smtp = useSmtpIdentities();
  const license = useLicense();
  // Not shown until the count is known: "none" while it loads, or while a
  // retry waits, would be wrong for anyone who has added one. A query that
  // isn't running at all (outside the app) counts as none.
  if (!settings || (smtp.isPending && smtp.fetchStatus !== "idle")) return null;
  // Nor until it's known whether the app talks to the store.
  if (license.isPending && license.fetchStatus !== "idle") return null;
  const store = storeUse(license.data, accounts, license.isError);
  const mailServers = smtp.data ? smtp.data.length : smtp.isError ? null : 0;
  return (
    <>
      <Group title="Leaves this computer">
        {leavesRows(
          settings,
          inUse.map((a) => a.id),
          mailServers,
          store,
          inUse.length < accounts.length,
        ).map((r) => (
          <Row
            key={r.id}
            label={r.where}
            description={
              <>
                <span className="block">{r.gets}</span>
                {r.now && <span className="mt-1 block text-content/70">{r.now}</span>}
              </>
            }
          >
            {r.change && (
              <Button
                label={`${r.where}: change in ${r.change.label}`}
                onClick={() => r.change && onSelect(r.change.section)}
              >
                Change in {r.change.label}
              </Button>
            )}
          </Row>
        ))}
      </Group>
      <Group title="Stays on this computer">
        {staysOnThisComputer(settings, store).map((line) => (
          <Row key={line.title} label={line.title} description={line.text} />
        ))}
      </Group>
    </>
  );
}

/**
 * How the app runs next to the system. Open at login (`openAtLoginRow`) and
 * which app opens `mailto:` links (`defaultMailAppRow`) are kept by the
 * system, and each row shows once it has answered. Keep running when the
 * window closes is the app's own setting, on Windows only.
 * Open at login is hidden where it isn't offered; Default email reader
 * always shows, saying so where it isn't.
 */
function SystemGroup() {
  const login = useOpenAtLogin().data;
  const setOn = useSetOpenAtLogin();
  const mailApp = useDefaultMailApp().data;
  const makeDefault = useMakeDefaultMailApp();
  const descriptionId = useId();
  const loginRow = login && openAtLoginRow(login);
  const mailAppRow = mailApp && defaultMailAppRow(mailApp);
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  const keepRunning = PLATFORM === "windows" && settings;
  if (!loginRow && !mailAppRow && !keepRunning) return null;
  return (
    <Group title="System">
      {loginRow && (
        <Row label="Open at login" description={loginRow.description} descriptionId={descriptionId}>
          {loginRow.action && (
            <Button onClick={() => void commands.openAtLoginSettings()}>{loginRow.action}</Button>
          )}
          <Toggle
            label="Open at login"
            describedBy={loginRow.description && descriptionId}
            on={loginRow.on}
            disabled={setOn.isPending}
            onChange={(on) =>
              setOn.mutate(on, {
                onError: (e) =>
                  showToast({
                    tone: "error",
                    message: `Open at login didn’t change: ${errorText(e)}`,
                  }),
              })
            }
          />
        </Row>
      )}
      {keepRunning && (
        <Row
          label="Keep running when the window closes"
          description="Mail and notifications keep coming. Its icon stays in the notification area."
          descriptionId={`${descriptionId}-running`}
        >
          <Toggle
            label="Keep running when the window closes"
            describedBy={`${descriptionId}-running`}
            on={keepRunning.keepRunning}
            onChange={(on) => save.mutate({ ...keepRunning, keepRunning: on })}
          />
        </Row>
      )}
      {mailAppRow && (
        <Row label="Default email reader" description={mailAppRow.description}>
          {mailAppRow.action && (
            <Button
              disabled={makeDefault.isPending}
              onClick={() =>
                makeDefault.mutate(undefined, {
                  onError: (e) =>
                    showToast({
                      tone: "error",
                      message: `${APP_NAME} isn’t the default: ${errorText(e)}`,
                    }),
                })
              }
            >
              {mailAppRow.action}
            </Button>
          )}
        </Row>
      )}
    </Group>
  );
}

export function AccountsSection({
  syncStates,
  onAccountRemoved,
  header,
}: {
  syncStates: AccountSyncState[];
  onAccountRemoved: (id: AccountId) => void;
  /** The page header, which holds "Add account" (it shares the sign-in). */
  header: (action: React.ReactNode) => React.ReactNode;
}) {
  const accounts = useAllAccounts().data ?? [];
  const signIn = useSignIn();
  const [removing, setRemoving] = useState<Account | null>(null);
  const [deletingAll, setDeletingAll] = useState(false);
  // Which sign-in is waiting for the browser: an account's address, or ""
  // for a new account. Nothing is ever disabled while it waits: closing
  // the browser tab can't be detected, so starting again (which replaces
  // the waiting sign-in) or cancelling is always possible, as with "+".
  const [waitingFor, setWaitingFor] = useState("");
  const start = (email: string | null) => {
    setWaitingFor(email ?? "");
    signIn.start(email);
  };
  const waiting = (email: string) => signIn.pending && waitingFor === email;
  return (
    <>
      {header(
        waiting("") ? (
          <span className="flex items-center gap-2 text-[12px] text-content/55">
            Waiting for browser sign-in…
            <Button onClick={() => start(null)}>Start again</Button>
            <Button onClick={signIn.cancel}>Cancel</Button>
          </span>
        ) : (
          <Button onClick={() => start(null)}>Add account</Button>
        ),
      )}
      {signIn.error && (
        <p className="selectable pb-4 text-[12px] text-danger">
          {explainSignInError(signIn.error).message}
        </p>
      )}
      {accounts.map((account) => (
        <AccountGroup
          key={account.id}
          account={account}
          state={syncStates.find((s) => s.accountId === account.id)}
          waiting={waiting(account.email)}
          onSignIn={() => start(account.email)}
          onCancelSignIn={signIn.cancel}
          onRemove={() => setRemoving(account)}
        />
      ))}
      <Group title="Delete everything">
        <Row
          label={`Delete all ${APP_NAME} data`}
          description={`Removes every account and everything ${APP_NAME} keeps on this computer. Gmail isn’t changed.`}
        >
          <Button onClick={() => setDeletingAll(true)}>Delete all data…</Button>
        </Row>
      </Group>
      {deletingAll && <DeleteAllDataDialog onCancel={() => setDeletingAll(false)} />}
      {removing && (
        <RemoveAccountDialog
          account={removing}
          onCancel={() => setRemoving(null)}
          onRemoved={(id) => {
            setRemoving(null);
            onAccountRemoved(id);
          }}
        />
      )}
    </>
  );
}

function AccountGroup({
  account,
  state,
  waiting,
  onSignIn,
  onCancelSignIn,
  onRemove,
}: {
  account: Account;
  state: AccountSyncState | undefined;
  /** Its sign-in is waiting for the browser. */
  waiting: boolean;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onRemove: () => void;
}) {
  const colors = useAppInfo().data?.accountColors ?? [];
  const setColor = useSetAccountColor();
  const hints = useId();
  const setNotifications = useSetAccountNotifications();
  const setInAll = useSetAccountInAll();
  const setActive = useSetAccountActive();
  const others = (useAllAccounts().data ?? []).filter((a) => a.id !== account.id);
  const onlyOne = account.active && !others.some((a) => a.active);
  // All accounts always shows at least one.
  const lastInAll = account.inAll && !others.some((a) => a.active && a.inAll);
  // Settings → Notifications: off there is off for every account.
  const notifies = useAppSettings().data?.newMailNotifications ?? true;
  // Gmail's own; those with their own mail server have a row of their own.
  const addresses = (useIdentities().data ?? []).filter(
    (i) => i.accountId === account.id && !i.smtp,
  );
  const name = account.displayName?.trim();
  const reason = signInAgainReason(account.missingPermissions);
  // Only Workspace accounts are warned about, as in Gmail.
  const outsideRule = useOutsideRule(account.id).data;
  const prefs = composingPrefs.use();
  const warnOutside = !prefs.outsideWarningOff.includes(account.id);
  return (
    <Group
      title={
        <span className={`contents ${account.active ? "" : "[&>*]:opacity-50"}`}>
          <AccountAvatar account={account} state={state} />
          <span className="truncate">{name || account.email}</span>
          {name && <span className="truncate font-normal text-muted">{account.email}</span>}
        </span>
      }
    >
      <Row label="Color" description="Marks this account’s conversations in shared lists.">
        <Swatches
          label="Account color"
          value={account.color.toLowerCase()}
          options={colors.map((c) => ({ value: c.toLowerCase(), label: c, color: c }))}
          onChange={(color) =>
            setColor.mutate(
              { account: account.id, color },
              {
                onError: (e) =>
                  showToast({
                    tone: "error",
                    message: `Couldn’t change the color: ${errorText(e)}`,
                  }),
              },
            )
          }
        />
      </Row>
      {others.length > 0 && (
        <Row
          label="Use this account"
          descriptionId={`${hints}-use`}
          description={
            setActive.isPending && account.active
              ? "Finishing what’s still being sent or changed…"
              : onlyOne
                ? "At least one account has to stay on."
                : "When off, it doesn’t sync, and its mail is hidden but kept on this computer."
          }
        >
          <Toggle
            label={`Use ${account.email}`}
            describedBy={`${hints}-use`}
            on={account.active}
            disabled={onlyOne || setActive.isPending}
            onChange={(on) =>
              setActive.mutate(
                { account: account.id, on },
                {
                  onError: (e) =>
                    showToast({
                      tone: "error",
                      message: `${on ? "Couldn’t turn it on" : "Still on"}: ${errorText(e)}`,
                    }),
                },
              )
            }
          />
        </Row>
      )}
      <Row
        label="Notifications"
        descriptionId={`${hints}-notify`}
        description={notifies ? undefined : "Off for all accounts in Settings → Notifications."}
      >
        <Toggle
          label={`Notifications for ${account.email}`}
          describedBy={`${hints}-notify`}
          on={account.notifications}
          disabled={!notifies || !account.active}
          onChange={(on) =>
            setNotifications.mutate(
              { account: account.id, on },
              {
                onError: (e) =>
                  showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
              },
            )
          }
        />
      </Row>
      {others.length > 0 && (
        <Row
          label="Show in All accounts"
          descriptionId={`${hints}-all`}
          description={
            !account.active
              ? undefined
              : lastInAll
                ? "All accounts needs at least one account."
                : "Search finds its mail either way."
          }
        >
          <Toggle
            label={`Show ${account.email} in All accounts`}
            describedBy={`${hints}-all`}
            on={account.inAll}
            disabled={lastInAll || !account.active}
            onChange={(on) =>
              setInAll.mutate(
                { account: account.id, on },
                {
                  onError: (e) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
                },
              )
            }
          />
        </Row>
      )}
      {account.active && (
        <>
          <Row label="Sync" description={syncHint(state, undefined, account.moving)}>
            <Button onClick={() => void commands.syncNow([account.id])}>Sync now</Button>
          </Row>
          <Row
            label="Sign in again"
            description={
              waiting ? (
                "Finish in your browser. If Google says “Access blocked”, add this address as a test user in Google Cloud."
              ) : reason ? (
                <span className="text-warn">{reason}</span>
              ) : (
                "For when Google signs this account out."
              )
            }
          >
            {waiting ? (
              <>
                <Button onClick={onSignIn}>Start again</Button>
                <Button onClick={onCancelSignIn}>Cancel</Button>
              </>
            ) : (
              <Button onClick={onSignIn}>Sign in again</Button>
            )}
          </Row>
          <Row
            label="Send mail as"
            description={
              <>
                <ul className="mt-1.5 space-y-1">
                  {addresses.map((a) => (
                    <li key={a.email} className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-content/75">{a.email}</span>
                      {a.name && <span>{a.name}</span>}
                      {a.isDefault && addresses.length > 1 && <Tag>Default</Tag>}
                      {a.signature?.trim() && <Tag>Signature</Tag>}
                    </li>
                  ))}
                </ul>
              </>
            }
          >
            <Button
              onClick={() =>
                void unwrap(
                  commands.linkOpen(
                    `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(account.email)}#settings/accounts`,
                  ),
                ).catch((e: unknown) =>
                  showToast({ tone: "error", message: `Couldn’t open Gmail: ${errorText(e)}` }),
                )
              }
            >
              Open in Gmail
            </Button>
          </Row>
          <SmtpAddressesRow account={account} />
          {outsideRule?.workspace && (
            <Row
              label="Warn about outside recipients"
              description={
                account.missingPermissions.includes("contacts")
                  ? "Marks people outside your domains, even your contacts."
                  : "Marks people outside your domains who aren’t in your contacts."
              }
            >
              <Toggle
                label="Warn about outside recipients"
                on={warnOutside}
                onChange={(on) =>
                  composingPrefs.set({
                    ...prefs,
                    outsideWarningOff: on
                      ? prefs.outsideWarningOff.filter((id) => id !== account.id)
                      : [...prefs.outsideWarningOff, account.id],
                  })
                }
              />
            </Row>
          )}
        </>
      )}
      <Row
        label="Remove account"
        description="Signs the account out and deletes its mail from this computer. Gmail isn’t changed."
      >
        <Button danger onClick={onRemove}>
          Remove…
        </Button>
      </Row>
    </Group>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded bg-content/8 px-1.5 py-px text-[11px] text-content/60">
      {children}
    </span>
  );
}

export function NotificationsSection() {
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  // As Rust fills in any part not saved yet.
  const quiet = { on: false, start: 22 * 60, end: 7 * 60, ...settings?.quietHours };
  const update = (change: Partial<AppSettings>) =>
    settings &&
    save.mutate(
      { ...settings, ...change },
      {
        onError: (e) => showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
      },
    );
  return (
    <>
      <Group title="New mail">
        <Row label="Notify me about new mail">
          <Toggle
            label="Notify me about new mail"
            on={settings?.newMailNotifications ?? true}
            disabled={!settings}
            onChange={(on) =>
              settings &&
              save.mutate(
                { ...settings, newMailNotifications: on },
                {
                  onError: (e) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
                },
              )
            }
          />
        </Row>
        <Row
          label="Notify about"
          description="All new mail includes mail that skips the Inbox, but not Spam or Trash."
        >
          <Segmented
            label="Notify about"
            value={settings?.notifyFor ?? "inbox"}
            options={NOTIFY_FOR}
            disabled={!settings || !settings.newMailNotifications}
            onChange={(notifyFor) => update({ notifyFor })}
          />
        </Row>
        <Row
          label="Show"
          description="Everything means the sender, the subject and any sign-in code."
        >
          <Segmented
            label="Notifications show"
            value={settings?.notificationContent ?? "everything"}
            options={NOTIFICATION_CONTENT}
            disabled={!settings || !settings.newMailNotifications}
            onChange={(notificationContent) => update({ notificationContent })}
          />
        </Row>
        <Row label="Quiet hours" description="The same hours every day.">
          <div className="flex items-center gap-2 text-[12px] text-content/60">
            {settings && quiet.on && (
              <>
                <input
                  type="time"
                  aria-label="Quiet from"
                  value={timeValue(quiet.start)}
                  onChange={(e) => {
                    const start = minutesOf(e.target.value);
                    if (start !== null) update({ quietHours: { ...quiet, start } });
                  }}
                  className={TIME_CLASS}
                />
                <span>to</span>
                <input
                  type="time"
                  aria-label="Quiet until"
                  value={timeValue(quiet.end)}
                  onChange={(e) => {
                    const end = minutesOf(e.target.value);
                    if (end !== null) update({ quietHours: { ...quiet, end } });
                  }}
                  className={TIME_CLASS}
                />
              </>
            )}
            <Toggle
              label="Quiet hours"
              on={quiet.on}
              disabled={!settings || !settings.newMailNotifications}
              onChange={(on) => update({ quietHours: { ...quiet, on } })}
            />
          </div>
        </Row>
        {/* The Mac only: the button opens macOS's System Settings. Linux has
            no one place for this (each desktop keeps its own), and Windows'
            would need its own page. */}
        {PLATFORM === "mac" && (
          <Row label="Style and sound" description="Banners, alerts and sounds are set in macOS.">
            <Button
              onClick={() =>
                void unwrap(commands.notificationSettingsOpen()).catch((e: unknown) =>
                  showToast({
                    tone: "error",
                    message: `Couldn’t open System Settings: ${errorText(e)}`,
                  }),
                )
              }
            >
              Open System Settings
            </Button>
          </Row>
        )}
      </Group>
      {/* On Windows it's the dot on the notification-area icon, which is only
          there while the app keeps running. */}
      {(PLATFORM !== "windows" || settings?.keepRunning) && (
        <Group title={UNREAD_MARK.group}>
          <Row label={UNREAD_MARK.row} description={UNREAD_MARK.description}>
            <Segmented
              label={UNREAD_MARK.control}
              value={settings?.dockBadge ?? "inbox"}
              options={DOCK_BADGES}
              disabled={!settings}
              onChange={(dockBadge) =>
                settings &&
                save.mutate(
                  { ...settings, dockBadge },
                  {
                    onError: (e) =>
                      showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
                  },
                )
              }
            />
          </Row>
        </Group>
      )}
    </>
  );
}

/** The unread mark outside the window: a count, or on Windows a dot. */
const UNREAD_MARK = {
  mac: {
    group: "Dock",
    row: "Unread count",
    description: "The same count as the sidebar.",
    control: "Unread count on the Dock",
  },
  windows: {
    group: "Notification area",
    row: "Unread dot",
    description: "Shows on the icon when there’s unread mail.",
    control: "Unread dot in the notification area",
  },
  linux: {
    group: "Dock or launcher",
    row: "Unread count",
    description: "The same count as the sidebar. Some desktops don’t show a count.",
    control: "Unread count",
  },
}[PLATFORM];

const NOTIFICATION_CONTENT: { value: NotificationContent; label: string }[] = [
  { value: "everything", label: "Everything" },
  { value: "sender", label: "Sender only" },
  { value: "nothing", label: "Just “New email”" },
];

const NOTIFY_FOR: { value: NotifyFor; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "allNew", label: "All new mail" },
];

const TIME_CLASS =
  "h-7 rounded-md border border-content/10 bg-transparent px-1.5 text-[12px] text-content/80 tabular-nums";

const DOCK_BADGES: { value: DockBadge; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "unread", label: "Unread" },
  { value: "off", label: "Off" },
];

const SWIPE_LABELS: Record<SwipeChoice, string> = {
  archive: "Archive",
  trash: "Move to Trash",
  read: "Mark as read / unread",
  star: "Star / Unstar",
  spam: "Report spam",
  none: "Nothing",
};

const DENSITIES: { value: Density; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "roomy", label: "Roomy" },
];

const PREVIEW_LINES: { value: string; label: string }[] = [
  { value: "0", label: "None" },
  { value: "1", label: "1 line" },
  { value: "2", label: "2 lines" },
];

/** Settings → List: how rows look, and what the list's swipes do. */
export function ListSection() {
  const prefs = listPrefs.use();
  const choice = (side: "swipeLeft" | "swipeRight", label: string) => (
    <Row label={label}>
      <select
        aria-label={label}
        value={prefs[side]}
        onChange={(e) => listPrefs.set({ ...prefs, [side]: e.target.value as SwipeChoice })}
        className={SELECT_CLASS}
      >
        {SWIPE_CHOICES.map((c) => (
          <option key={c} value={c}>
            {SWIPE_LABELS[c]}
          </option>
        ))}
      </select>
    </Row>
  );
  return (
    <>
      <Group title="Rows">
        <Row label="Density">
          <Segmented
            label="Density"
            value={prefs.density}
            options={DENSITIES}
            onChange={(density) => listPrefs.set({ ...prefs, density })}
          />
        </Row>
        <Row label="Preview" description="The first words, or the AI summary, under the subject.">
          <Segmented
            label="Preview"
            value={String(prefs.previewLines)}
            options={PREVIEW_LINES}
            onChange={(v) =>
              listPrefs.set({ ...prefs, previewLines: v === "0" ? 0 : v === "2" ? 2 : 1 })
            }
          />
        </Row>
      </Group>
      <Group
        title="Swipes"
        description="Two fingers across a conversation. Archive moves mail that’s already archived to Trash."
      >
        {choice("swipeLeft", "Swipe left")}
        {choice("swipeRight", "Swipe right")}
      </Group>
    </>
  );
}

export function ViewingSection() {
  const prefs = viewingPrefs.use();
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  const cache = useImageCacheSize().data;
  const clearCache = useClearImageCache();
  const update = (change: Partial<AppSettings>) =>
    settings &&
    save.mutate(
      { ...settings, ...change },
      {
        onError: (e) => showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
      },
    );
  return (
    <>
      <Group title="Conversations">
        <Row label="After archiving or deleting" description="Which conversation opens next.">
          <Segmented
            label="After archiving or deleting"
            value={prefs.afterRemoval}
            options={AFTER_REMOVAL}
            onChange={(afterRemoval) => viewingPrefs.set({ ...prefs, afterRemoval })}
          />
        </Row>
        <Row label="Mark as read">
          <Segmented
            label="Mark as read"
            value={prefs.markRead}
            options={MARK_READ}
            onChange={(markRead) => viewingPrefs.set({ ...prefs, markRead })}
          />
        </Row>
        <Row label="Delete key">
          <Segmented
            label="Delete key"
            value={prefs.deleteKey}
            options={DELETE_KEYS}
            onChange={(deleteKey) => viewingPrefs.set({ ...prefs, deleteKey })}
          />
        </Row>
        <Row label="Message order">
          <Segmented
            label="Message order"
            value={prefs.order}
            options={ORDERS}
            onChange={(order) => viewingPrefs.set({ ...prefs, order })}
          />
        </Row>
        <Row
          label="Email colors"
          description="Adapted changes emails to suit dark mode. Original keeps the sender’s colors."
        >
          <Segmented
            label="Email colors"
            value={settings?.emailColors ?? "adapted"}
            options={EMAIL_COLORS}
            onChange={(emailColors) => update({ emailColors })}
            disabled={!settings}
          />
        </Row>
      </Group>
      <InboxCategoriesGroup settings={settings} update={update} />
      <Group title="Replies">
        <Row
          label="Mail that needs a reply"
          description="Shows questions from people you’ve written to, after 3 days."
        >
          <Toggle
            label="Mail that needs a reply"
            on={settings?.nudges.reply ?? true}
            disabled={!settings}
            onChange={(reply) => settings && update({ nudges: { ...settings.nudges, reply } })}
          />
        </Row>
        <Row
          label="Mail you’re waiting on"
          description="Shows questions you sent that have no answer after 5 days."
        >
          <Toggle
            label="Mail you’re waiting on"
            on={settings?.nudges.waiting ?? true}
            disabled={!settings}
            onChange={(waiting) => settings && update({ nudges: { ...settings.nudges, waiting } })}
          />
        </Row>
      </Group>
      <Group title="Search">
        <Row label="Include Spam and Trash">
          <Toggle
            label="Include Spam and Trash"
            on={prefs.searchSpamTrash}
            onChange={(searchSpamTrash) => viewingPrefs.set({ ...prefs, searchSpamTrash })}
          />
        </Row>
      </Group>
      <Group title="Privacy">
        <Row
          label="Remote images"
          description="Spam never loads images, and known trackers are always removed."
        >
          <select
            aria-label="Remote images"
            value={settings?.remoteImages ?? "load"}
            disabled={!settings}
            onChange={(e) =>
              settings &&
              save.mutate(
                { ...settings, remoteImages: e.target.value as RemoteImages },
                {
                  onError: (err) =>
                    showToast({ tone: "error", message: `Couldn’t save: ${errorText(err)}` }),
                },
              )
            }
            className={SELECT_CLASS}
          >
            {REMOTE_IMAGES.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label="Download images when mail arrives"
          description="Helps keep senders from knowing when you read. They still see your IP address."
        >
          <Toggle
            label="Download images when mail arrives"
            on={settings?.imagePrefetch ?? true}
            disabled={!settings}
            onChange={(imagePrefetch) => update({ imagePrefetch })}
          />
        </Row>
        <Row label="Space for saved images" description={cache && describeImageCache(cache)}>
          <div className="flex items-center gap-2">
            <Segmented
              label="Space for saved images"
              value={String(settings?.imageCacheMb ?? 500)}
              options={IMAGE_CACHE_SIZES}
              disabled={!settings}
              onChange={(mb) => update({ imageCacheMb: Number(mb) })}
            />
            <Button
              disabled={!cache?.images || clearCache.isPending}
              onClick={() =>
                clearCache.mutate(undefined, {
                  onError: (e) =>
                    showToast({ tone: "error", message: `Couldn’t clear: ${errorText(e)}` }),
                })
              }
            >
              Clear
            </Button>
          </div>
        </Row>
      </Group>
    </>
  );
}

const REMOTE_IMAGES: { value: RemoteImages; label: string }[] = [
  { value: "load", label: "Load for everyone" },
  { value: "correspondents", label: "Load for people I’ve written to" },
  { value: "block", label: "Block until I allow a sender" },
];

export function ComposingSection() {
  const prefs = composingPrefs.use();
  const identities = useIdentities().data ?? [];
  const accounts = useAccounts().data ?? [];
  const chosen = prefs.defaultFrom;
  // A chosen address that's gone (its account removed) shows as the default.
  const fromValue =
    chosen &&
    identities.some((i) => i.accountId === chosen.accountId && sameEmail(i.email, chosen.email))
      ? fromKey(chosen.accountId, chosen.email)
      : "";
  return (
    <>
      <Group title="New mail">
        <Row label="Send from" description="Replies use the address the conversation was sent to.">
          <select
            aria-label="Send new mail from"
            value={fromValue}
            onChange={(e) => {
              const picked = identities.find(
                (i) => fromKey(i.accountId, i.email) === e.target.value,
              );
              composingPrefs.set({
                ...prefs,
                defaultFrom: picked ? { accountId: picked.accountId, email: picked.email } : null,
              });
            }}
            className={SELECT_CLASS}
          >
            <option value="">The account you’re viewing</option>
            {accounts.map((account) => (
              <optgroup key={account.id} label={account.email}>
                {identities
                  .filter((i) => i.accountId === account.id)
                  .map((i) => (
                    <option
                      key={fromKey(i.accountId, i.email)}
                      value={fromKey(i.accountId, i.email)}
                    >
                      {i.name ? `${i.name} <${i.email}>` : i.email}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </Row>
        <Row label="Font" description="Used in replies too.">
          <div className="flex gap-2">
            <select
              aria-label="Starting font"
              value={prefs.style.font}
              onChange={(e) =>
                composingPrefs.set({ ...prefs, style: { ...prefs.style, font: e.target.value } })
              }
              className={SELECT_CLASS}
            >
              <option value="">Default</option>
              {FONTS.map(([label, family]) => (
                <option key={label} value={family} style={{ fontFamily: family }}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Starting size"
              value={prefs.style.size}
              onChange={(e) =>
                composingPrefs.set({ ...prefs, style: { ...prefs.style, size: e.target.value } })
              }
              className={SELECT_CLASS}
            >
              {SIZES.map(([label, size]) => (
                <option key={label} value={size}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </Row>
      </Group>
      <Group title="Sending">
        <Row label="Undo send">
          <Segmented
            label="Undo send"
            value={String(prefs.undoSendSeconds)}
            options={UNDO_SEND_CHOICES.map((s) => ({ value: String(s), label: `${s} sec` }))}
            onChange={(value) =>
              composingPrefs.set({
                ...prefs,
                undoSendSeconds: UNDO_SEND_CHOICES.find((s) => String(s) === value) ?? 5,
              })
            }
          />
        </Row>
      </Group>
      <RemovedSuggestionsGroup />
    </>
  );
}

/**
 * Addresses taken out of the To/Cc/Bcc suggestions (the × on a
 * suggestion, or Shift+Delete), each with Restore. Only the app's own list:
 * Google's contacts aren't changed.
 */
function RemovedSuggestionsGroup() {
  const hidden = useHiddenContacts().data ?? [];
  const hideContact = useHideContact();
  return (
    <Group title="Removed from suggestions">
      {hidden.length === 0 ? (
        <Row label="None" description="Use the × beside a suggestion, or Shift+Delete." />
      ) : (
        hidden.map((email) => (
          <Row key={email} label={<span className="selectable">{email}</span>}>
            <Button
              label={`Restore ${email} to suggestions`}
              onClick={() => hideContact.mutate({ email, hidden: false })}
            >
              Restore
            </Button>
          </Row>
        ))
      )}
    </Group>
  );
}

const fromKey = (accountId: number, email: string) => `${accountId}:${email.toLowerCase()}`;

const SELECT_CLASS =
  "h-7 max-w-64 rounded-md border border-content/10 bg-transparent px-1.5 text-[12px] text-content/80 hover:bg-selection";

const MARK_READ: { value: MarkRead; label: string }[] = [
  { value: "open", label: "On open" },
  { value: "delay", label: `After ${MARK_READ_DELAY_MS / 1000} seconds` },
  { value: "never", label: "Never" },
];

const ORDERS: { value: MessageOrder; label: string }[] = [
  { value: "oldestFirst", label: "Oldest first" },
  { value: "newestFirst", label: "Newest first" },
];

const DELETE_KEYS: { value: DeleteKey; label: string }[] = [
  { value: "trash", label: "Move to Trash" },
  { value: "archive", label: "Archive" },
];

const AFTER_REMOVAL: { value: AfterRemoval; label: string }[] = [
  { value: "below", label: "Next below" },
  { value: "above", label: "Next above" },
  { value: "none", label: "Nothing" },
];

const LIGHT = "(prefers-color-scheme: light)";

/**
 * Whether the page is light now. Changing the theme flips this a moment
 * after the setting saves (macOS redraws the window), so the see-through
 * percentages, which differ between light and dark, re-read then.
 */
function useLight(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(LIGHT);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(LIGHT).matches,
  );
}

/** A percentage CSS variable on the page (light and dark differ), as a number. */
function cssPercent(name: string): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
}

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const EMAIL_COLORS: { value: EmailColors; label: string }[] = [
  { value: "adapted", label: "Adapted" },
  { value: "original", label: "Original" },
];

export function AppearanceSection({
  header,
}: {
  /** The page header, which holds "Restore defaults". */
  header: (action: React.ReactNode) => React.ReactNode;
}) {
  const [appearance, setAppearance] = useAppearance();
  // Read for its re-render: the bases below differ between light and dark.
  useLight();
  const settings = useAppSettings().data;
  const save = useSaveAppSettings();
  const iconChoices = useAppInfo().data?.iconChoices ?? [];
  const theme = settings?.theme ?? "system";
  const icon = shownIcon(settings?.appIcon);
  const change = (next: Partial<AppSettings>) =>
    settings &&
    save.mutate(
      { ...settings, ...next },
      {
        onError: (e) => showToast({ tone: "error", message: `Couldn’t save: ${errorText(e)}` }),
      },
    );
  const setTheme = (next: Theme) => change({ theme: next });
  const size = textSize.use();
  return (
    <>
      {header(
        <Button
          onClick={() => {
            setAppearance(DEFAULT_APPEARANCE);
            textSize.set("default");
            change({ theme: "system", appIcon: null });
          }}
          disabled={
            isDefault(appearance) && size === "default" && theme === "system" && !settings?.appIcon
          }
        >
          Restore defaults
        </Button>,
      )}
      <Group title="Theme">
        <Row label="Theme">
          <Segmented
            label="Theme"
            value={theme}
            options={THEMES}
            onChange={setTheme}
            disabled={!settings}
          />
        </Row>
        <Row label="Accent color">
          <Swatches
            label="Accent color"
            value={appearance.accent}
            options={ACCENTS.map((a) => ({ value: a.id, label: a.label, color: a.color }))}
            onChange={(accent) => setAppearance({ ...appearance, accent })}
          />
        </Row>
      </Group>
      <Group title="Text">
        <Row label="Text size" description="In the list and the reader.">
          <Segmented label="Text size" value={size} options={TEXT_SIZES} onChange={textSize.set} />
        </Row>
      </Group>
      {/* Mac only: Windows shows the Start menu shortcut's icon in the
          taskbar, whatever the window sets (tried 2026-10-25). */}
      {IS_MAC && (
        <Group title="App icon" description={`Shows in the Dock while ${APP_NAME} is open.`}>
          <div className="px-4 pt-0.5 pb-3.5">
            <AppIconPicker
              choices={iconChoices}
              value={icon}
              onChange={(choice) => change({ appIcon: iconSetting(choice) })}
              disabled={!settings}
            />
          </div>
        </Group>
      )}
      {/* Linux's window isn't see-through (tauri.linux.conf.json): the
          tints mix the base color over a page of that same color, so the
          sliders would change nothing. */}
      {PLATFORM !== "linux" && (
        <Group
          title="Transparency"
          description="How much of what’s behind the window shows through."
        >
          {(
            [
              ["sidebarTint", "Window", "--glass-sidebar-base", "Changes the list too."],
              ["listTint", "Conversation list", "--glass-panel-base", undefined],
            ] as const
          ).map(([key, label, baseVar, about]) => (
            <Row key={key} label={label} description={about}>
              <Slider
                label={`${label} see-through`}
                value={seeThrough(cssPercent(baseVar), appearance[key])}
                display={`${seeThrough(cssPercent(baseVar), appearance[key])}%`}
                min={0}
                max={100}
                onChange={(v) =>
                  setAppearance(withTint(appearance, key, tintFor(cssPercent(baseVar), v)))
                }
                onReset={() => setAppearance(withTint(appearance, key, 0))}
              />
            </Row>
          ))}
        </Group>
      )}
    </>
  );
}

export function KeyboardSection() {
  return (
    <>
      {SHORTCUTS.map((group) => (
        <Group key={group.group} title={group.group}>
          {group.keys.map(([keys, what]) => (
            <Row key={`${keys}:${what}`} label={<span className="font-normal">{what}</span>}>
              <kbd className="font-sans text-[12px] font-medium text-content/70">{keys}</kbd>
            </Row>
          ))}
        </Group>
      ))}
    </>
  );
}

/**
 * Settings → Advanced: for when something goes wrong. The sync log (what
 * sync did, never mail content) and the cache, which can be cleared to
 * download every account's mail again.
 */
export function AdvancedSection() {
  const size = useCacheSize().data;
  const clear = useClearCache();
  const [confirming, setConfirming] = useState(false);
  const save = useSaveAppSettings();
  const [restoring, setRestoring] = useState(false);
  const restore = () =>
    unwrap(commands.settingsDefaults())
      .then((defaults) => save.mutateAsync(defaults))
      .then(() => {
        restoreWindowDefaults();
        setRestoring(false);
        showToast({ message: "Settings restored to their defaults" });
      })
      .catch((e: unknown) =>
        showToast({ tone: "error", message: `Couldn’t restore settings: ${errorText(e)}` }),
      );
  return (
    <>
      <Group title="Cache">
        <Row
          label="Mail on this computer"
          description={
            size
              ? `${formatSize(size.mailKilobytes * 1024)} of mail, and ${formatSize(size.filesKilobytes * 1024)} of attachments and images.`
              : "Working out its size…"
          }
        >
          <Button onClick={() => setConfirming(true)} disabled={clear.isPending}>
            {clear.isPending ? "Clearing…" : "Clear and download again"}
          </Button>
        </Row>
      </Group>
      <Group title="Settings">
        <Row
          label="Restore default settings"
          description="Your accounts, mail, signatures, templates and rules stay."
        >
          <Button onClick={() => setRestoring(true)}>Restore defaults…</Button>
        </Row>
      </Group>
      <Group title="Diagnostics">
        <Row
          label="Sync log"
          description="For when mail is missing or late. Never contains email content or passwords."
        >
          <Button
            onClick={() =>
              void unwrap(commands.syncLogReveal()).catch((e: unknown) =>
                showToast({ tone: "error", message: `Couldn’t show the log: ${errorText(e)}` }),
              )
            }
          >
            {revealLabel()}
          </Button>
        </Row>
      </Group>
      {restoring && (
        <ConfirmDialog
          title="Restore default settings?"
          confirmLabel="Restore defaults"
          busy={save.isPending}
          onCancel={() => setRestoring(false)}
          onConfirm={() => void restore()}
        >
          <p>Your accounts, mail, signatures, templates, rules and connected AI stay.</p>
        </ConfirmDialog>
      )}
      {confirming && (
        <ConfirmDialog
          title="Clear the cache?"
          confirmLabel="Clear and download again"
          busy={clear.isPending}
          error={clear.error?.message}
          onCancel={() => {
            clear.reset();
            setConfirming(false);
          }}
          onConfirm={() =>
            clear.mutate(undefined, {
              onSuccess: () => {
                setConfirming(false);
                showToast({ message: "Cache cleared. Downloading your mail again…" });
              },
            })
          }
        >
          <p>Downloading your mail again can take a while. Searches find less until it’s done.</p>
          <p>Nothing changes in Gmail.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

/**
 * Settings → Toybox: how the toys and screensavers are drawn, the empty
 * list's toy and the screensaver. Each card's switch sits in its header,
 * beside what it turns on (owner, 2026-11-13: "toggles that are in the
 * same cards as their selections"): the toy's replaces a "None" choice,
 * and the screensaver's left a card of its own. The style is two pictures
 * of the same scene, and each screensaver a picture of itself in the
 * chosen style, the chosen one live.
 */
export function ToyboxSection() {
  const flags = useFeatureFlags();
  const prefs = screensaverPrefs.use();
  const toy = emptyToy.use();
  const style = toyboxStyle.use();
  const toyOn = toy !== "none";
  const toyInfo = TOYS.find((t) => t.id === toy);
  const reduced = useReducedMotion();
  return (
    <>
      <Group title="Style" description="For the toys and the screensavers.">
        <div className="px-4 py-3.5">
          <ChoiceGrid
            label="Style"
            columns={2}
            value={style}
            options={TOYBOX_STYLES.map((s) => ({
              value: s.id,
              label: s.label,
              picture: (
                <ScenePreview sceneId="koi" palette={prefs.palette} style={s.id} live={false} />
              ),
            }))}
            onChange={(id) => toyboxStyle.set(id)}
          />
        </div>
      </Group>
      <Group
        title="Something to play with"
        description="Shows in any view with no mail."
        action={
          <Toggle label="Something to play with" on={toyOn} onChange={(on) => setToyOn(on)} />
        }
      >
        {toyOn && (
          <div className="px-4 py-3.5">
            <ChoiceGrid
              label="Something to play with"
              value={toy}
              options={TOYS.filter((t) => t.id !== "none").map((t) => ({
                value: t.id,
                label: t.label,
              }))}
              onChange={(id) => emptyToy.set(id)}
            />
            {toyInfo && (
              <p className="mt-2 text-[12px] leading-relaxed text-muted">{toyInfo.description}</p>
            )}
          </div>
        )}
      </Group>
      <Group
        title="Screensaver"
        description="Starts after a minute without input at Inbox Zero."
        action={
          <Toggle
            label="Screensaver"
            on={flags.screensavers}
            onChange={(on) => setFeatureFlag("screensavers", on)}
          />
        }
      >
        {flags.screensavers && (
          <>
            <div className="px-4 py-3.5">
              <ChoiceGrid
                label="Screensaver"
                value={prefs.choice}
                options={[
                  {
                    value: "random" as const,
                    label: "Random",
                    picture: <RandomPreview colors={paletteSwatches(prefs.palette)} />,
                  },
                  ...SCREENSAVERS.map((s) => ({
                    value: s.id,
                    label: s.label,
                    picture: (
                      <ScenePreview
                        sceneId={s.id}
                        palette={prefs.palette}
                        style={style}
                        live={prefs.choice === s.id}
                      />
                    ),
                  })),
                ]}
                onChange={(choice) => screensaverPrefs.set({ ...prefs, choice })}
              />
            </div>
            <div className="px-4 pb-2">
              <div className="text-[13px] font-medium text-content">Colors</div>
            </div>
            <div className="px-4 pb-3.5">
              <ChoiceGrid
                label="Colors"
                columns={3}
                value={prefs.palette}
                options={PALETTES.map((p) => ({
                  value: p.id,
                  label: p.label,
                  picture: <PaletteStrip id={p.id} />,
                }))}
                onChange={(palette) => screensaverPrefs.set({ ...prefs, palette })}
              />
            </div>
          </>
        )}
      </Group>
      <Group title="Reduce motion" description={reducedMotionIntro(reduced)}>
        {/* Without markers, WebKit stops exposing a list to VoiceOver unless it says role="list". */}
        <ul
          role="list"
          className="space-y-1 px-4 py-3.5 text-[12px] leading-relaxed text-content/60"
        >
          {REDUCED_MOTION_EFFECTS.map((e) => (
            <li key={e.label}>
              <span className="font-medium text-content">{e.label}:</span> {e.effect}
            </li>
          ))}
        </ul>
      </Group>
    </>
  );
}

const SLOT_NAMES = ["dark", "mid", "light", "bright", "accent"];

/** A palette's colors as CSS colors, the accent following Appearance's. */
function paletteSwatches(id: PaletteId): string[] {
  const accent = parseColor(
    getComputedStyle(document.documentElement).getPropertyValue("--color-accent"),
  );
  return paletteColors(id, accent).map((c) => `rgb(${c.join(" ")})`);
}

/** A palette's five colors as a row of pixel squares. */
function PaletteStrip({ id }: { id: PaletteId }) {
  const accent = parseColor(
    getComputedStyle(document.documentElement).getPropertyValue("--color-accent"),
  );
  return (
    <span className="flex gap-px" aria-hidden>
      {paletteColors(id, accent).map((c, i) => (
        <span
          key={SLOT_NAMES[i]}
          className="size-3.5"
          style={{ background: `rgb(${c.join(" ")})` }}
        />
      ))}
    </span>
  );
}
