import type { AppSettings, Category } from "../../../platform/tauri/bindings";
import { useAccounts } from "../../../shared/lib/queries";
import {
  accountCategories,
  CATEGORY_ORDER,
  CATEGORY_TITLES,
  withAccountCategories,
} from "../../mailbox/model/categories";
import { Group, Row, Toggle } from "./controls";

const PICKABLE = CATEGORY_ORDER.filter((c) => c !== "primary");

/**
 * Settings → Viewing → Inbox categories: per account, Gmail's categories
 * as tabs beside the Inbox's title, and which ones. Off until chosen, since
 * Gmail doesn't tell other apps whether its tabs are on.
 */
export function InboxCategoriesGroup({
  settings,
  update,
}: {
  settings: AppSettings | undefined;
  update: (change: Partial<AppSettings>) => void;
}) {
  const accounts = useAccounts().data ?? [];
  if (accounts.length === 0) return null;
  const all = settings?.inboxCategories ?? [];
  return (
    <Group
      title="Inbox categories"
      description="Gmail sorts mail into Primary, Promotions, Social, Updates and Forums. Turn this on to see Primary on its own, with the others as tabs beside the Inbox’s title. Gmail doesn’t tell other apps which of its tabs you use, so each account starts with this off."
    >
      {accounts.map((account) => {
        const mine = accountCategories(all, account.id);
        const save = (on: boolean, shown: Category[]) =>
          update({
            inboxCategories: withAccountCategories(all, { accountId: account.id, on, shown }),
          });
        return (
          <Row
            key={account.id}
            label={account.email}
            description={
              mine.on ? (
                <>
                  Mail in a category you don’t pick stays in Primary. The Inbox count, the Dock
                  badge and notifications count Primary only.
                  <span
                    role="group"
                    aria-label={`Categories shown for ${account.email}`}
                    className="mt-2 flex flex-wrap gap-1.5"
                  >
                    {PICKABLE.map((c) => {
                      const picked = mine.shown.includes(c);
                      return (
                        <button
                          key={c}
                          type="button"
                          aria-pressed={picked}
                          className={`rounded-md px-2 py-0.5 text-[12px] ring-1 ring-stroke transition-colors duration-[120ms] ${
                            picked
                              ? "bg-selection-strong text-content"
                              : "text-content/55 hover:bg-selection-subtle hover:text-content"
                          }`}
                          onClick={() =>
                            save(
                              true,
                              picked ? mine.shown.filter((x) => x !== c) : [...mine.shown, c],
                            )
                          }
                        >
                          {CATEGORY_TITLES[c]}
                        </button>
                      );
                    })}
                  </span>
                </>
              ) : (
                "Off: the Inbox shows all of this account’s mail together."
              )
            }
          >
            <Toggle
              label={`Inbox categories for ${account.email}`}
              on={mine.on}
              disabled={!settings}
              onChange={(on) => save(on, mine.shown)}
            />
          </Row>
        );
      })}
    </Group>
  );
}
