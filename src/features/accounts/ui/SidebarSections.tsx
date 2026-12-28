import type { AccountFilter } from "../../../platform/tauri/bindings";
import { MailingListsIcon } from "../../../shared/ui/icons";
import { SUBSCRIPTIONS_TITLE } from "../../subscriptions/model/subscriptions";
import {
  MORE_ACCOUNT_VIEWS,
  PRIMARY_ACCOUNT_VIEWS,
  sameSelection,
  selectionKey,
  UNIFIED_VIEWS,
  viewSelection,
  viewTitle,
} from "../../mailbox/model/views";
import { labelTree } from "../model/labelTree";
import { splitByVisibility } from "../model/labelVisibility";
import { countText } from "../model/sidebar";
import { anchorBelow } from "../../../shared/ui/Menu";
import { AccountAvatar } from "./AccountAvatar";
import {
  AccountProblem,
  AccountRing,
  Chevron,
  Fold,
  LabelRows,
  Row,
  Section,
  type SidebarBodyProps,
  ViewItem,
  viewIcon,
} from "./sidebarParts";

/** Whether Subscriptions is open over exactly these accounts. */
function subscriptionsShown(props: SidebarBodyProps, filter: AccountFilter): boolean {
  const open = props.subscriptions;
  if (!open) return false;
  return open.kind === "all"
    ? filter.kind === "all"
    : filter.kind === "only" && open.ids.join() === filter.ids.join();
}

/**
 * The Subscriptions row: its own view, not a folder. Last in All accounts,
 * and under More after Trash in each account (owner, 2026-12-17).
 */
function SubscriptionsItem({
  props,
  filter,
  depth,
}: {
  props: SidebarBodyProps;
  filter: AccountFilter;
  depth?: number;
}) {
  if (!props.onSubscriptions) return null;
  return (
    <ViewItem
      icon={MailingListsIcon}
      title={SUBSCRIPTIONS_TITLE}
      depth={depth}
      selected={subscriptionsShown(props, filter)}
      onClick={() => props.onSubscriptions?.(filter)}
    />
  );
}

/**
 * "All accounts" views, then a section per account. Unread counts sit on
 * the right; each account's header shows its ring and address and folds
 * the whole account away (open by default, with its Inbox count shown
 * while folded); its labels sit in their own fold, closed by default.
 */
export function SidebarSections(props: SidebarBodyProps) {
  const {
    accounts,
    labels,
    countFor,
    isHidden,
    syncStates,
    selection,
    onSelect,
    onAccountMenu,
    isOpen,
    toggle,
  } = props;
  return (
    <>
      {accounts.length > 1 && (
        <Section title="All accounts">
          {UNIFIED_VIEWS.map((view) => {
            const s = viewSelection(view);
            // The one being viewed stays when its last conversation goes.
            if (isHidden(view, s.accounts) && !sameSelection(selection, s)) return null;
            return (
              <ViewItem
                key={selectionKey(s)}
                icon={viewIcon(view)}
                count={countFor(view, s.accounts)}
                selected={sameSelection(selection, s)}
                onClick={() => onSelect(s)}
                title={viewTitle(view)}
              />
            );
          })}
          <SubscriptionsItem props={props} filter={{ kind: "all" }} />
        </Section>
      )}
      {props.afterUnified}
      {accounts.map((account) => {
        const filter = { kind: "only" as const, ids: [account.id] };
        // Stored as "collapsed" so accounts start open.
        const accountOpen = !isOpen(`${account.id}:collapsed`);
        const moreOpen = isOpen(`${account.id}:more`);
        const labelsOpen = isOpen(`${account.id}:labels`);
        const hiddenOpen = isOpen(`${account.id}:hiddenLabels`);
        const accountLabels = labels.filter((l) => l.accountId === account.id);
        const { shown: shownLabels, hidden: hiddenLabels } = splitByVisibility(accountLabels, (l) =>
          countFor({ kind: "userLabel", labelId: l.id }, { kind: "all" }),
        );
        const tree = labelTree(shownLabels);
        const hiddenTree = labelTree(hiddenLabels);
        const moreSelections = MORE_ACCOUNT_VIEWS.map((v) => viewSelection(v, account.id));
        const state = syncStates.find((s) => s.accountId === account.id);
        const inboxCount = countFor({ kind: "system", label: "inbox" }, filter);
        return (
          <Section
            key={account.id}
            onContextMenu={(e) => {
              e.preventDefault();
              onAccountMenu(account, { x: e.clientX, y: e.clientY });
            }}
            title={
              <button
                type="button"
                className="flex min-w-0 items-center gap-2 hover:text-content"
                aria-expanded={accountOpen}
                onClick={() => toggle(`${account.id}:collapsed`)}
              >
                <AccountRing account={account} />
                <span className="truncate">{account.email}</span>
                <Chevron open={accountOpen} />
              </button>
            }
            aside={
              <span className="flex items-center gap-2">
                {!accountOpen && countText(inboxCount) && (
                  <span className="text-xs text-content/45 tabular-nums">
                    {countText(inboxCount)}
                  </span>
                )}
                {/* The avatar opens the account's menu (sync now, remove). */}
                <button
                  type="button"
                  aria-label={`${account.email} menu`}
                  aria-haspopup="menu"
                  className="-m-1 rounded-full p-1 hover:bg-selection"
                  onClick={(e) => onAccountMenu(account, anchorBelow(e.currentTarget))}
                >
                  <AccountAvatar account={account} state={state} />
                </button>
              </span>
            }
          >
            <AccountProblem state={state} />
            <Fold open={accountOpen}>
              {PRIMARY_ACCOUNT_VIEWS.map((view) => {
                const s = viewSelection(view, account.id);
                if (isHidden(view, filter) && !sameSelection(selection, s)) return null;
                return (
                  <ViewItem
                    key={selectionKey(s)}
                    icon={viewIcon(view)}
                    title={viewTitle(view)}
                    count={countFor(view, filter)}
                    selected={sameSelection(selection, s)}
                    onClick={() => onSelect(s)}
                  />
                );
              })}
              <Row
                title="More"
                icon={<Chevron open={moreOpen} />}
                expanded={moreOpen}
                selected={false}
                hint={
                  !moreOpen &&
                  (moreSelections.some((s) => sameSelection(selection, s)) ||
                    subscriptionsShown(props, filter))
                }
                onClick={() => toggle(`${account.id}:more`)}
              />
              <Fold open={moreOpen}>
                {MORE_ACCOUNT_VIEWS.map((view, i) => {
                  const s = moreSelections[i]!;
                  return (
                    <ViewItem
                      key={selectionKey(s)}
                      icon={viewIcon(view)}
                      title={viewTitle(view)}
                      depth={1}
                      selected={sameSelection(selection, s)}
                      onClick={() => onSelect(s)}
                    />
                  );
                })}
                <SubscriptionsItem props={props} filter={filter} depth={1} />
              </Fold>
              {accountLabels.length > 0 && (
                <>
                  <Row
                    title="Labels"
                    icon={<Chevron open={labelsOpen} />}
                    expanded={labelsOpen}
                    selected={false}
                    hint={
                      !labelsOpen &&
                      selection.view.kind === "userLabel" &&
                      selection.accounts.kind === "only" &&
                      selection.accounts.ids[0] === account.id
                    }
                    onClick={() => toggle(`${account.id}:labels`)}
                  />
                  <Fold open={labelsOpen}>
                    <LabelRows
                      tree={tree}
                      depth={1}
                      foldPrefix={String(account.id)}
                      countFor={countFor}
                      selection={selection}
                      onSelect={onSelect}
                      isOpen={isOpen}
                      toggle={toggle}
                      onLabelMenu={props.onLabelMenu}
                    />
                    {hiddenTree.length > 0 && (
                      <>
                        {/* Labels set to hide in Gmail: closed by default,
                            and still here so their menu can show them. */}
                        <Row
                          title="Hidden"
                          depth={1}
                          icon={<Chevron open={hiddenOpen} />}
                          expanded={hiddenOpen}
                          selected={false}
                          hint={
                            !hiddenOpen &&
                            selection.view.kind === "userLabel" &&
                            hiddenLabels.some(
                              (l) =>
                                selection.view.kind === "userLabel" &&
                                l.id === selection.view.labelId,
                            )
                          }
                          onClick={() => toggle(`${account.id}:hiddenLabels`)}
                        />
                        <Fold open={hiddenOpen}>
                          <LabelRows
                            tree={hiddenTree}
                            depth={2}
                            foldPrefix={`${account.id}:hidden`}
                            countFor={countFor}
                            selection={selection}
                            onSelect={onSelect}
                            isOpen={isOpen}
                            toggle={toggle}
                            onLabelMenu={props.onLabelMenu}
                          />
                        </Fold>
                      </>
                    )}
                  </Fold>
                </>
              )}
            </Fold>
          </Section>
        );
      })}
    </>
  );
}
