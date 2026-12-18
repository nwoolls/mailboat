import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Account, AccountFilter, Subscription } from "../../../platform/tauri/bindings";
import { imeKey } from "../../../shared/lib/platform";
import { useSubscriptions, useSubscriptionsFill } from "../../../shared/lib/queries";
import { AccountDot } from "../../../shared/ui/AccountDot";
import { ExternalIcon } from "../../../shared/ui/icons";
import { unsubscribeHint } from "../../reader/model/unsubscribe";
import { UnsubscribeConfirm } from "../../reader/ui/Unsubscribe";
import {
  badgeColor,
  badgeLetter,
  EMPTY_BODY,
  EMPTY_TITLE,
  emailCount,
  FILL_FAILED,
  FILL_HINT,
  fillFailed,
  fillStatus,
  fillTotal,
  shownRows,
  SUBSCRIPTIONS_DESCRIPTION,
  SUBSCRIPTIONS_TITLE,
  subscriptionKey,
} from "../model/subscriptions";

/**
 * Subscriptions, at the list and reader's place (owner, 2026-12-17:
 * mockup A): the mailing lists with mail in the last 30 days, busiest
 * first. A list's name shows its emails; Unsubscribe asks first, as in the
 * reader. A list left here stays, dimmed, until the view is left. Esc
 * goes back to the mail.
 */
export function SubscriptionsPage({
  accounts,
  filter,
  onShowEmails,
  onClose,
}: {
  accounts: Account[];
  filter: AccountFilter;
  onShowEmails: (list: Subscription) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const lists = useSubscriptions(filter);
  const fill = useSubscriptionsFill(filter);
  const progress = fillTotal(fill.fills);
  const failed = fill.failed || fillFailed(fill.fills);
  const [left, setLeft] = useState<Subscription[]>([]);
  const [asking, setAsking] = useState<Subscription | null>(null);
  const rows = shownRows(lists.data ?? [], left);
  // Account dots only where lists from several accounts mix.
  const multi = filter.kind === "all" && accounts.length > 1;

  // Focus moves to the view, so the keyboard and screen readers start here.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || imeKey(e)) return;
      if (e.target instanceof Element && e.target.closest("[role=menu], [role=dialog], dialog"))
        return;
      if (document.querySelector("dialog[open]")) return;
      // A message being written (compose card) minimises itself instead.
      if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <section
      aria-label={SUBSCRIPTIONS_TITLE}
      className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col px-8 pt-8 pb-16">
          <header className="pb-5">
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-lg font-semibold text-content outline-none"
            >
              {SUBSCRIPTIONS_TITLE}
            </h1>
            <p className="mt-1 text-[13px] text-content/50">{SUBSCRIPTIONS_DESCRIPTION}</p>
          </header>
          {progress && (
            <div
              role="status"
              className="mb-4 flex flex-col gap-2 rounded-lg bg-content/[0.04] px-3 py-3 text-[13px]"
            >
              <span>{fillStatus(progress.done, progress.total)}</span>
              <span
                aria-hidden="true"
                className="flex h-1 overflow-hidden rounded-full bg-content/10"
              >
                <span
                  className="rounded-full bg-accent transition-[width] duration-300"
                  style={{ width: `${Math.round(progress.share * 100)}%` }}
                />
              </span>
              <span className="text-xs text-content/50">{FILL_HINT}</span>
            </div>
          )}
          {failed && !progress && (
            <p role="status" className="mb-4 text-[13px] text-content/60">
              {FILL_FAILED}
            </p>
          )}
          {lists.isError ? (
            <p role="alert" className="py-10 text-center text-[13px] text-content/60">
              Couldn’t read the lists: {lists.error.message}
            </p>
          ) : rows.length > 0 ? (
            <ul aria-label="Mailing lists" className="flex flex-col">
              {rows.map(({ row, left: isLeft }) => (
                <SubscriptionRow
                  key={subscriptionKey(row)}
                  row={row}
                  left={isLeft}
                  account={multi ? accounts.find((a) => a.id === row.accountId) : undefined}
                  onShow={() => onShowEmails(row)}
                  onUnsubscribe={() => setAsking(row)}
                />
              ))}
            </ul>
          ) : (
            lists.isSuccess &&
            fill.ready &&
            !progress &&
            !failed && (
              <div className="flex flex-col items-center gap-2 py-16 text-center text-[13px]">
                <span className="font-medium">{EMPTY_TITLE}</span>
                <span className="max-w-xs text-content/50">{EMPTY_BODY}</span>
              </div>
            )
          )}
        </div>
      </div>
      {asking && (
        <UnsubscribeConfirm
          messageId={asking.messageId}
          accountId={asking.accountId}
          list={asking.name}
          offer={asking.kind}
          onDone={(result) => {
            // The list's emails offer "Unsubscribed" now, wherever shown.
            void qc.invalidateQueries({ queryKey: ["thread"] });
            if (result === "unsubscribed") setLeft((l) => [...l, asking]);
            void qc.invalidateQueries({ queryKey: ["subscriptions"] });
          }}
          onClose={() => setAsking(null)}
        />
      )}
    </section>
  );
}

function SubscriptionRow({
  row,
  left,
  account,
  onShow,
  onUnsubscribe,
}: {
  row: Subscription;
  left: boolean;
  /** Shown with more than one account. */
  account: Account | undefined;
  onShow: () => void;
  onUnsubscribe: () => void;
}) {
  return (
    <li
      className="grid grid-cols-[28px_minmax(0,1.1fr)_minmax(0,1.4fr)_auto_9rem] items-center gap-x-3.5 rounded-lg px-3 py-2 text-[13px] shadow-[inset_0_-1px_0] shadow-content/5 transition-opacity"
      style={{ opacity: left ? 0.6 : 1 }}
    >
      <span
        aria-hidden="true"
        className="flex size-7 items-center justify-center rounded-full text-xs font-semibold text-white"
        style={{ background: badgeColor(row.key) }}
      >
        {badgeLetter(row.name)}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <AccountDot account={account} />
        <button
          type="button"
          className="truncate rounded px-1 text-left font-medium hover:bg-selection"
          title="Show this list’s emails"
          onClick={onShow}
        >
          {row.name}
        </button>
      </span>
      <span className="truncate text-content/55">{row.address}</span>
      <span className="text-content/55 tabular-nums">{emailCount(row.count)}</span>
      <span className="flex justify-end">
        {left ? (
          <span className="px-2 py-1 text-content/50">Unsubscribed</span>
        ) : (
          <button
            type="button"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-content/70 hover:bg-selection hover:text-content"
            title={unsubscribeHint(row.kind, row.name)}
            onClick={onUnsubscribe}
          >
            Unsubscribe
            {row.kind === "website" && <ExternalIcon size={12} aria-hidden="true" />}
          </button>
        )}
      </span>
    </li>
  );
}
