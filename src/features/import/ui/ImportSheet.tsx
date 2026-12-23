import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type Account,
  type AccountId,
  commands,
  type ImportProgress,
  type LabelStyle,
} from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { imeKey } from "../../../shared/lib/platform";
import {
  dismissImport,
  importEnded,
  keys,
  setImportStatus,
  useAccounts,
  useImportSkipped,
  useImportStatus,
} from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { AccountDot } from "../../../shared/ui/AccountDot";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { CheckIcon, MinimizeIcon } from "../../../shared/ui/icons";
import { formatSize } from "../../reader/model/attachments";
import { Segmented } from "../../settings/ui/controls";
import {
  copiesLine,
  count,
  emailDate,
  finished,
  besideLine,
  stillExportingLine,
  labelShown,
  mailboxStates,
  pathKey,
  pausedText,
  percent,
  selection,
  selectionLine,
  showsUpload,
  shownMailboxes,
  skipText,
  tookText,
} from "../model/importView";
import {
  closeImport,
  importAnswerCurrent,
  importAsked,
  leftFor,
  setHiddenDone,
  useHiddenDone,
  useImportOpen,
} from "./importStore";

const BUTTON =
  "h-7 rounded-md px-3 bg-selection hover:bg-selection-strong disabled:opacity-50 text-[12px]";
const QUIET =
  "h-7 rounded-md px-3 text-content/60 hover:bg-selection hover:text-content text-[12px]";
const PRIMARY =
  "flex h-7 items-center rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:brightness-110 disabled:opacity-50";

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * File → Import Mail… (and ⌘K): imports an Apple Mail export into Gmail
 * (`mail_core::import`). With no import kept, it chooses the account, the
 * export and its mailboxes; then it shows the import under way, and its
 * report once it ends. Minimizing it (or Escape) leaves the import going,
 * shown as a tab at the bottom right (`ImportTab`).
 */
export function ImportSheet({ selectedAccount }: { selectedAccount: AccountId | null }) {
  const open = useImportOpen();
  const status = useImportStatus();
  if (!open || status.isPending) return null;
  return <Sheet progress={status.data ?? null} selectedAccount={selectedAccount} />;
}

function Sheet({
  progress,
  selectedAccount,
}: {
  progress: ImportProgress | null;
  selectedAccount: AccountId | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    // Opening focuses the first control (the link to the export steps):
    // start on the one marked instead, the account on the first screen.
    el?.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => el?.close();
  }, []);
  const accounts = useAccounts().data ?? [];
  const wide = progress !== null && finished(progress) && progress.skipped > 0;
  // A test run sends nothing to Gmail, said on every screen so it's never
  // taken for a real import: the import's own record once it's made, and
  // before that, whether the app was started for test runs.
  const startsTestRun = useQuery({
    queryKey: ["importTestRun"],
    queryFn: () => commands.importTestRun(),
    enabled: IS_TAURI && progress === null,
    staleTime: Infinity,
  }).data;
  const testRun = progress ? progress.testRun : startsTestRun === true;
  return (
    <dialog
      ref={ref}
      aria-labelledby="import-title"
      onCancel={(e) => {
        // Only this sheet's own: React passes a dialog inside it (Stop
        // import's confirmation) up the tree too.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        closeImport();
      }}
      onKeyDown={(e) => {
        // As in the other sheets: the web view can keep Esc for itself.
        if (e.key !== "Escape" || e.defaultPrevented || imeKey(e)) return;
        if ((e.target as Element).closest("dialog") !== e.currentTarget) return;
        e.preventDefault();
        closeImport();
      }}
      className={`dialog m-auto flex max-h-[calc(100vh-4rem)] flex-col overflow-hidden rounded-xl p-0 text-[13px] text-content ${
        wide ? "w-[min(55rem,calc(100vw-4rem))]" : "w-[min(41rem,calc(100vw-4rem))]"
      }`}
    >
      {testRun && (
        <p
          role="status"
          className="mx-5 mt-4 -mb-2 rounded-md bg-warn/15 px-2.5 py-1.5 text-[12px] text-warn-ink"
        >
          Test run: emails are read and counted, but nothing is sent to Gmail.
        </p>
      )}
      {progress === null ? (
        <Choose accounts={accounts} selectedAccount={selectedAccount} />
      ) : finished(progress) ? (
        <Report progress={progress} account={accounts.find((a) => a.id === progress.accountId)} />
      ) : (
        <Progress progress={progress} account={accounts.find((a) => a.id === progress.accountId)} />
      )}
    </dialog>
  );
}

function Header({
  title,
  subtitle,
  note,
  children,
}: {
  title: string;
  subtitle: string;
  /** What goes under the subtitle. */
  note?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex items-start gap-3 px-5 pt-5">
      <div className="min-w-0 flex-1">
        <h2 id="import-title" className="text-base font-semibold">
          {title}
        </h2>
        <p className="mt-1 text-content/60">{subtitle}</p>
        {note}
      </div>
      {children}
    </header>
  );
}

function Footer({ children }: { children: React.ReactNode }) {
  return (
    <footer className="flex items-center gap-2 border-t border-content/10 px-5 py-3">
      {children}
    </footer>
  );
}

/** Choosing the account, the export, its mailboxes and how they're labeled. */
function Choose({
  accounts,
  selectedAccount,
}: {
  accounts: Account[];
  selectedAccount: AccountId | null;
}) {
  const qc = useQueryClient();
  const [accountId, setAccountId] = useState<AccountId | null>(null);
  const into =
    accounts.find((a) => a.id === accountId) ??
    accounts.find((a) => a.id === selectedAccount) ??
    accounts[0];
  // What was picked, and how many picks so far: picking the same export
  // again reads it again, since it may have changed in between.
  const [picked, setPicked] = useState<{ source: string; n: number } | null>(null);
  const source = picked?.source ?? null;
  const preview = useQuery({
    queryKey: ["importPreview", source, picked?.n],
    queryFn: () => unwrap(commands.importPreview(source!)),
    enabled: IS_TAURI && source !== null,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  // Mailboxes left out, by path: every one is chosen to begin with.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [labels, setLabels] = useState<LabelStyle>("nested");
  const [topToInbox, setTopToInbox] = useState(true);
  const [markRead, setMarkRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [steps, setSteps] = useState(false);

  const choose = async () => {
    setError(null);
    try {
      const path = await unwrap(commands.importChoose());
      if (path) read(path);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const mailboxes = preview.data?.mailboxes ?? [];
  const chosen = new Set(mailboxes.map((m) => pathKey(m.path)).filter((k) => !off.has(k)));
  const allChosen = mailboxes.length > 0 && chosen.size === mailboxes.length;
  const totals = preview.data ? selection(preview.data, chosen) : null;
  const line = totals ? selectionLine(totals) : null;
  const sending = totals ? totals.emails - totals.tooLarge : 0;
  const hasTop = mailboxes.some((m) => m.topInbox && chosen.has(pathKey(m.path)));
  const stillExporting = preview.data?.stillExporting ?? 0;
  const beside = preview.data?.beside ?? null;
  // Reads the export again, keeping what was left out (a mailbox found
  // since is chosen), or reads another folder in its place.
  const read = (path: string) => {
    setPicked((was) => ({ source: path, n: (was?.n ?? 0) + 1 }));
    if (path !== source) setOff(new Set());
  };

  const start = async () => {
    if (!into || !source) return;
    setBusy(true);
    setError(null);
    try {
      const at = importAsked();
      const started = await unwrap(
        commands.importStart({
          accountId: into.id,
          source,
          mailboxes: mailboxes.filter((m) => chosen.has(pathKey(m.path))).map((m) => m.path),
          options: { labels, topToInbox, markRead },
        }),
      );
      // Unless an event came first (it's newer), or Done already closed it.
      if (importAnswerCurrent(at)) setImportStatus(qc, started);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <>
      <Header
        title="Import mail into Gmail"
        subtitle="Adds emails from an export to the account you choose, with their original dates."
        note={
          <>
            {/* What it reads, one chip per kind of export: only Apple
                Mail's for now, made on a Mac whatever this computer is. */}
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="text-content/60">Reads</span>
              <span className="rounded-full border border-content/10 bg-content/[0.06] px-2 text-[12px]">
                Apple Mail (.mbox)
              </span>
              <button
                type="button"
                aria-expanded={steps}
                aria-controls={steps ? "import-steps" : undefined}
                onClick={() => setSteps(!steps)}
                className="text-accent hover:underline"
              >
                {steps ? "Hide steps" : "How to export"}
              </button>
            </div>
            {steps && (
              <ol
                id="import-steps"
                className="mt-2 flex list-decimal flex-col gap-1 rounded-lg bg-content/[0.04] py-2.5 pr-3 pl-8 text-[12px] text-content/75"
              >
                <li>On a Mac, in Apple Mail, select a mailbox and any subfolders you want.</li>
                <li>Choose Mailbox → Export Mailbox. Mail saves each one as its own .mbox.</li>
                <li>
                  Here, choose the folder they were saved in. On Windows or Linux, copy the folder
                  to this computer first.
                </li>
              </ol>
            )}
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2.5">
          <span className="text-content/60">Into</span>
          {accounts.length > 1 ? (
            <label className="flex items-center gap-2">
              <AccountDot account={into} />
              <select
                data-initial-focus
                aria-label="Account"
                value={into?.id ?? ""}
                onChange={(e) => setAccountId(Number(e.target.value))}
                className="h-7 min-w-0 rounded-md border border-content/10 bg-transparent px-2"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.email}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="flex items-center gap-2">
              <AccountDot account={into} />
              {into?.email ?? "No account"}
            </span>
          )}
          <span className="text-content/60">From</span>
          <span className="flex min-w-0 items-center gap-2">
            <span className={`min-w-0 truncate ${preview.data ? "" : "text-content/50"}`}>
              {preview.data?.name ??
                (preview.isError
                  ? "Couldn’t read the export"
                  : source
                    ? "Reading the export…"
                    : "No export chosen")}
            </span>
            <button
              type="button"
              // With one account there's nothing to choose there.
              data-initial-focus={accounts.length > 1 ? undefined : true}
              className={`${BUTTON} ml-auto shrink-0`}
              onClick={() => void choose()}
            >
              Choose…
            </button>
          </span>
        </div>

        {preview.isError && (
          <p role="alert" className="text-danger">
            {errorText(preview.error)}
          </p>
        )}
        {source && preview.isPending && (
          <div className="flex flex-col gap-2">
            <p className="text-content/60">
              Counting the emails in each mailbox. A large export takes a few seconds.
            </p>
            <div
              role="progressbar"
              aria-label="Counting the emails"
              className="h-2 overflow-hidden rounded bg-content/[0.08]"
            >
              <div className="bar-unknown h-2 rounded bg-accent" />
            </div>
          </div>
        )}
        {mailboxes.length > 0 && (
          <div
            role="group"
            aria-label="Mailboxes"
            // Only the list scrolls: it gives up height first, so the
            // account and export above it and the choices and Import below
            // stay in view (the body still scrolls in a very short window).
            className="flex min-h-32 flex-col gap-0.5 rounded-lg bg-content/[0.03] p-1.5 ring-1 ring-content/[0.06]"
          >
            <div className="grid h-6 grid-cols-[minmax(0,1fr)_5rem_5rem_10rem] items-center px-2.5 text-[11px] text-content/50">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label="All mailboxes"
                  checked={allChosen}
                  // Some chosen: a dash, as lists of checkboxes show it.
                  ref={(el) => {
                    if (el) el.indeterminate = !allChosen && chosen.size > 0;
                  }}
                  onChange={() =>
                    setOff(allChosen ? new Set(mailboxes.map((m) => pathKey(m.path))) : new Set())
                  }
                  className="m-0 accent-accent"
                />
                Mailbox
              </label>
              <span className="text-right">Emails</span>
              <span className="text-right">Size</span>
              <span className="pl-4">Gmail label</span>
            </div>
            <div className="-mr-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto pr-1">
              {mailboxes.map((m) => {
                const key = pathKey(m.path);
                const on = chosen.has(key);
                const label = labelShown(m, labels, topToInbox);
                return (
                  <label
                    key={key}
                    className="grid h-[30px] grid-cols-[minmax(0,1fr)_5rem_5rem_10rem] items-center rounded-md px-2.5 hover:bg-content/[0.04]"
                  >
                    <span
                      className="flex min-w-0 items-center gap-2"
                      style={{ paddingLeft: (m.path.length - 1) * 22 }}
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const next = new Set(off);
                          if (on) next.add(key);
                          else next.delete(key);
                          setOff(next);
                        }}
                        className="m-0 accent-accent"
                      />
                      <span className="truncate">{m.name}</span>
                      {m.part !== null && (
                        <span
                          title="Mail exports a large mailbox in parts. This one goes where the first part goes."
                          className="shrink-0 text-[12px] text-content/55"
                        >
                          part {m.part}
                        </span>
                      )}
                      {m.tooLarge > 0 && (
                        <span
                          title="Larger than Gmail's 150 MB limit, so they'll be skipped"
                          className="shrink-0 rounded-full bg-warn/15 px-1.5 text-[11px] text-warn-ink"
                        >
                          {m.tooLarge.toLocaleString("en-US")} too large
                        </span>
                      )}
                    </span>
                    <span className="text-right text-content/60 tabular-nums">
                      {m.emails.toLocaleString("en-US")}
                    </span>
                    <span className="text-right text-content/60 tabular-nums">
                      {formatSize(m.bytes)}
                    </span>
                    <span
                      className={`truncate pl-4 ${!on || label.muted ? "text-content/45" : ""}`}
                    >
                      {on ? label.text : "—"}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {beside && (
          <div className="-mt-1.5 flex items-center gap-2.5 px-2">
            <span className="flex-1 text-[12px] text-content/60">{besideLine(beside.count)}</span>
            <button
              type="button"
              className={`${BUTTON} h-6 text-[12px]`}
              onClick={() => read(beside.folder)}
            >
              Add all
            </button>
          </div>
        )}
        {stillExporting > 0 && source && (
          <div className="-mt-1.5 flex items-center gap-2.5 px-2">
            <span className="flex-1 text-[12px] text-content/60">
              {stillExportingLine(stillExporting)}
            </span>
            <button
              type="button"
              className={`${BUTTON} h-6 text-[12px]`}
              onClick={() => read(source)}
            >
              Check again
            </button>
          </div>
        )}

        {mailboxes.length > 0 && (
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
            <span className="text-content/60">Labels</span>
            <span className="flex items-center gap-2.5">
              <Segmented
                label="Label names"
                value={labels}
                options={[
                  { value: "nested", label: "Nested" },
                  { value: "flat", label: "Flat" },
                ]}
                onChange={setLabels}
              />
              <span className="text-[12px] text-content/55">
                {labels === "nested"
                  ? "A mailbox inside another shows under it in Gmail"
                  : "Each label uses only its mailbox’s own name"}
              </span>
            </span>
            {hasTop && (
              <>
                <span className="text-content/60">Inbox itself</span>
                <span className="flex items-center gap-2.5">
                  <Segmented
                    label="Emails in the top mailbox"
                    value={topToInbox ? "inbox" : "archived"}
                    options={[
                      { value: "inbox", label: "Gmail’s Inbox" },
                      { value: "archived", label: "Archived" },
                    ]}
                    onChange={(v) => setTopToInbox(v === "inbox")}
                  />
                  <span className="text-[12px] text-content/55">
                    {topToInbox
                      ? "They arrive in the Inbox"
                      : "They skip the Inbox and go to All Mail"}
                  </span>
                </span>
              </>
            )}
            <span />
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={markRead}
                onChange={() => setMarkRead(!markRead)}
                className="m-0 accent-accent"
              />
              Mark imported emails as read
            </label>
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
      <Footer>
        <span className="min-w-0 flex-1 truncate text-[12px] text-content/60">
          {line?.summary}
          {line?.tooLarge && <span className="text-warn"> · {line.tooLarge}</span>}
        </span>
        <button type="button" className={QUIET} onClick={closeImport}>
          Cancel
        </button>
        <button
          type="button"
          className={PRIMARY}
          disabled={busy || !into || !totals || totals.emails === 0}
          onClick={() => void start()}
        >
          {/* Only emails too large for Gmail: the report lists them, to save. */}
          {sending > 0
            ? `Import ${count(sending, "email")}`
            : totals?.emails
              ? "Continue"
              : "Import"}
        </button>
      </Footer>
    </>
  );
}

function useAct() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = (run: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    run()
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return { error, busy, act };
}

/** The import under way (or paused), until it ends. */
function Progress({
  progress: p,
  account,
}: {
  progress: ImportProgress;
  account: Account | undefined;
}) {
  const qc = useQueryClient();
  const [stopping, setStopping] = useState(false);
  // Finished mailboxes hidden: the ones done when the person hid them.
  // For this import only; each new one starts with them shown.
  const hidden = useHiddenDone(p.id);
  const { error, act } = useAct();
  const started = new Date(p.startedAt).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  const left = leftFor(p);
  const paused = p.state === "paused";
  const preparing = p.state === "preparing";
  const current = p.current;
  const rows = mailboxStates(p.mailboxes, p.state, p.prepared);
  // Done when the sheet opened: with done ones hidden, those that finished
  // while it was closed count as gone too, rather than showing to leave.
  const [doneAtOpen] = useState(() =>
    rows.filter((r) => r.state === "done").map((r) => pathKey(r.mailbox.path)),
  );
  const gone = hidden && new Set([...hidden, ...doneAtOpen]);
  // Closed (minimized, or the report shown) while done ones are hidden:
  // the ones that finished meanwhile count as gone, so they don't come
  // back to leave again when it opens.
  const latest = useRef({ hidden, done: [] as string[] });
  useEffect(() => {
    latest.current = {
      hidden,
      done: rows.filter((r) => r.state === "done").map((r) => pathKey(r.mailbox.path)),
    };
  });
  useEffect(
    () => () => {
      const last = latest.current;
      if (last.hidden !== null) setHiddenDone(p.id, new Set([...last.hidden, ...last.done]));
    },
    [p.id],
  );
  const doneCount = rows.filter((r) => r.state === "done").length;
  const locate = () =>
    act(async () => {
      const picked = await unwrap(commands.importChoose());
      if (picked) await unwrap(commands.importRelocate(p.id, picked));
    });
  return (
    <>
      <Header
        title={`Importing into ${account?.email ?? "Gmail"}`}
        subtitle={`From ${p.sourceName} · started ${started}`}
      >
        <button
          type="button"
          aria-label="Minimize"
          title="Minimize (keeps importing)"
          onClick={closeImport}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-content/60 hover:bg-selection hover:text-content"
        >
          <MinimizeIcon size={14} />
        </button>
      </Header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {preparing ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium">Reading the export</p>
            <p className="text-content/60">
              {formatSize(p.preparedBytes)} read. Each email is found and counted before any is
              sent.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline gap-3">
              <span className="text-[28px] font-semibold tabular-nums">{percent(p)}%</span>
              <span className="flex-1 text-content/60">
                {formatSize(p.bytesDone)} of {formatSize(p.bytes)} done
              </span>
              {!paused && !p.waiting && left && <span>{left}</span>}
            </div>
            <div
              role="progressbar"
              aria-label="Done"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent(p)}
              className="h-2 overflow-hidden rounded bg-content/[0.08]"
            >
              <div className="h-2 rounded bg-accent" style={{ width: `${percent(p)}%` }} />
            </div>
            <div className="flex gap-4 text-[12px] text-content/60">
              <span>
                <span className="text-content">{p.done.toLocaleString("en-US")}</span> of{" "}
                {count(p.emails, "email")}
              </span>
              {p.skipped > 0 && (
                <span>
                  <span className="text-warn">{p.skipped.toLocaleString("en-US")}</span> skipped so
                  far
                </span>
              )}
            </div>
          </div>
        )}

        {paused && (
          <div role="status" className="flex items-center gap-3 rounded-lg bg-warn/10 px-3 py-2.5">
            <p className="min-w-0 flex-1">{pausedText(p)}</p>
            {p.pauseReason === "sourceMissing" && (
              <button type="button" className={`${BUTTON} shrink-0`} onClick={locate}>
                Locate…
              </button>
            )}
          </div>
        )}
        {p.waiting && !paused && (
          <p role="status" className="rounded-lg bg-content/[0.04] px-3 py-2.5">
            Gmail can’t be reached right now. The import tries again by itself.
          </p>
        )}

        {current && !paused && (
          <div className="flex flex-col gap-1.5 rounded-lg bg-content/[0.03] px-3 py-2.5 ring-1 ring-content/[0.06]">
            <div className="flex gap-2 text-[12px]">
              <span className="text-content/60">Now</span>
              <span className="min-w-0 flex-1 truncate">{current.subject || "(no subject)"}</span>
              <span className="shrink-0 text-content/60">
                {[current.from, current.date === null ? null : emailDate(current.date)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            {/* The bar only for an email that goes up in pieces; its room
                stays either way, so nothing moves as emails go by. */}
            <div className="flex h-4 items-center gap-2.5">
              <div
                aria-hidden={!showsUpload(current.bytes)}
                className={`h-1 flex-1 overflow-hidden rounded-sm bg-content/[0.08] ${
                  showsUpload(current.bytes) ? "" : "invisible"
                }`}
              >
                <div
                  className="h-1 rounded-sm bg-accent/70"
                  style={{
                    width: `${current.bytes ? Math.min(100, (current.sent * 100) / current.bytes) : 0}%`,
                  }}
                />
              </div>
              <span className="text-[12px] text-content/60 tabular-nums">
                {showsUpload(current.bytes)
                  ? `${formatSize(current.sent)} of ${formatSize(current.bytes)}`
                  : formatSize(current.bytes)}
              </span>
            </div>
          </div>
        )}

        {/* Only the list scrolls: it gives up height first, so the
            progress above it and the note and buttons below stay in view
            (the body still scrolls in a very short window). */}
        <div className="flex min-h-32 flex-col rounded-lg ring-1 ring-content/[0.06]">
          <div className="flex h-7 shrink-0 items-center gap-2 border-b border-content/[0.08] px-2.5 text-[12px] text-content/55">
            <span>Mailboxes</span>
            <span>
              {doneCount.toLocaleString("en-US")} of {rows.length.toLocaleString("en-US")} done
            </span>
            {(doneCount > 0 || hidden !== null) && (
              <button
                type="button"
                className="-mr-1.5 ml-auto rounded px-1.5 text-accent hover:bg-selection"
                onClick={() =>
                  setHiddenDone(
                    p.id,
                    hidden === null
                      ? new Set(
                          rows
                            .filter((r) => r.state === "done")
                            .map((r) => pathKey(r.mailbox.path)),
                        )
                      : null,
                  )
                }
              >
                {hidden === null ? "Hide done" : `Show ${doneCount.toLocaleString("en-US")} done`}
              </button>
            )}
          </div>
          <ul aria-label="Mailboxes" className="flex min-h-0 flex-col overflow-y-auto px-1.5 pb-1">
            {shownMailboxes(rows, gone).map(({ mailbox, state, leaving }) => (
              <li
                key={pathKey(mailbox.path)}
                className={`grid h-7 shrink-0 grid-cols-[1.1rem_minmax(0,1fr)_8rem_5rem] items-center gap-2 border-b border-content/5 px-1 ${
                  leaving ? "import-row-leaving" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`text-center text-[12px] ${
                    state === "done"
                      ? "text-accent"
                      : state === "uploading"
                        ? "text-accent"
                        : "text-content/40"
                  }`}
                >
                  {state === "done" ? "✓" : state === "uploading" ? "↑" : "·"}
                </span>
                <span
                  className={`truncate ${state === "waiting" ? "text-content/60" : ""}`}
                  style={{ paddingLeft: (mailbox.path.length - 1) * 18 }}
                >
                  {mailbox.path[mailbox.path.length - 1]}
                </span>
                <span className="text-right text-content/60 tabular-nums">
                  {(mailbox.done + mailbox.skipped).toLocaleString("en-US")} of{" "}
                  {mailbox.emails.toLocaleString("en-US")}
                </span>
                <span
                  className={`text-right ${
                    state === "uploading"
                      ? "text-accent"
                      : state === "done"
                        ? "text-content/60"
                        : "text-content/40"
                  }`}
                >
                  {state === "done" ? "Done" : state === "uploading" ? "Uploading" : "Waiting"}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <p className="shrink-0 text-[12px] text-content/60">
          Minimize this to keep using the app while it imports. If the app quits, the computer
          sleeps or the connection drops, it picks up where it stopped. Emails already imported are
          skipped.
        </p>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
      <Footer>
        <button
          type="button"
          className="h-7 rounded-md px-3 text-[12px] text-danger hover:bg-danger/10"
          onClick={() => setStopping(true)}
        >
          Stop import…
        </button>
        <span className="flex-1" />
        {paused ? (
          <button
            type="button"
            className={BUTTON}
            onClick={() => act(() => unwrap(commands.importResume(p.id)))}
          >
            Resume
          </button>
        ) : (
          <button
            type="button"
            className={BUTTON}
            onClick={() => act(() => unwrap(commands.importPause(p.id)))}
          >
            Pause
          </button>
        )}
        <button type="button" className={PRIMARY} onClick={closeImport}>
          Minimize
        </button>
      </Footer>
      {stopping && (
        <ConfirmDialog
          title="Stop the import?"
          confirmLabel="Stop import"
          danger
          onCancel={() => setStopping(false)}
          onConfirm={() => {
            setStopping(false);
            // A paused import has no run to report that it stopped:
            // read where it stands once the stop is written.
            act(async () => {
              await unwrap(commands.importStop(p.id));
              await importEnded(qc, p.id);
            });
          }}
        >
          {p.testRun ? (
            <p>This is a test run: nothing has been sent to Gmail, and nothing will be.</p>
          ) : (
            <p>
              The {count(p.done, "email")} already imported stay in Gmail. The rest aren’t sent.
              Importing the same export again later adds only the emails not yet imported.
            </p>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

/** What the import did, and the emails it didn't import, each with Save…. */
function Report({
  progress: p,
  account,
}: {
  progress: ImportProgress;
  account: Account | undefined;
}) {
  const qc = useQueryClient();
  const skipped = useImportSkipped(p.skipped > 0 ? p.id : null);
  const { error, busy, act } = useAct();
  // The email with no sender the person is asked about, to import it
  // with a stand-in one.
  const [asking, setAsking] = useState<number | null>(null);
  const took = p.finishedAt === null ? null : tookText(p.finishedAt - p.startedAt);
  const stopped = p.state === "stopped";
  const copies = copiesLine(p);
  // Only a finished import takes one email up again: a stopped one would
  // send the rest too.
  // Nor does a test run, which sends nothing.
  const anyway =
    !stopped && !p.testRun && (skipped.data ?? []).some((s) => s.reason === "noSender");
  const grid = anyway
    ? "grid-cols-[minmax(0,1.4fr)_7rem_6rem_7.5rem_minmax(0,1.3fr)_10.5rem]"
    : "grid-cols-[minmax(0,1.4fr)_7rem_6rem_7.5rem_minmax(0,1.3fr)_4.5rem]";
  const done = () =>
    act(async () => {
      await dismissImport(qc, p.id);
      closeImport();
    });
  const save = (id: number) =>
    act(async () => {
      const name = await unwrap(commands.importSaveEmail(id));
      showToast({ message: `Saved to Downloads as “${name}”` });
    });
  return (
    <>
      <header className="flex items-start gap-3 px-5 pt-5">
        <span className={`mt-0.5 shrink-0 ${stopped ? "text-content/50" : "text-accent"}`}>
          <CheckIcon size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="import-title" className="text-base font-semibold">
            {`${stopped ? (p.testRun ? "Test run stopped: " : "Import stopped: ") : ""}${p.done.toLocaleString("en-US")} of ${count(p.emails, "email")} ${p.testRun ? "checked" : "imported"}`}
          </h2>
          <p className="mt-1 text-content/60">
            {[
              p.testRun
                ? `Test run for ${account?.email ?? "Gmail"} from ${p.sourceName}: nothing was sent`
                : `Into ${account?.email ?? "Gmail"} from ${p.sourceName}`,
              took && `took ${took}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {!p.testRun && p.done > 0 && (
            <p className="mt-1 text-[12px] text-content/60">
              {copies && <>{copies} </>}
              Gmail groups emails into conversations by default, so its list shows fewer.
            </p>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        {p.skipped > 0 && (
          <section className="flex flex-col gap-2">
            <div className="flex items-baseline gap-2">
              <h3 className="text-[13px] font-semibold">
                {p.skipped === 1
                  ? "1 email wasn’t imported"
                  : `${count(p.skipped, "email")} weren’t imported`}
              </h3>
              <span className="text-[12px] text-content/60">
                {p.skipped === 1
                  ? "It’s still in the export. Save it as a file to keep it."
                  : "They’re still in the export. Save any you want to keep as a file."}
              </span>
            </div>
            {skipped.isError && (
              <p role="alert" className="text-danger">
                {errorText(skipped.error)}
              </p>
            )}
            <div
              role="table"
              aria-label="Emails not imported"
              // Scrolls sideways in a narrow window, so Save stays in reach.
              className="flex flex-col overflow-x-auto rounded-lg ring-1 ring-content/[0.08]"
            >
              <div
                role="row"
                className={`grid h-7 min-w-[44rem] ${grid} items-center gap-2.5 bg-content/[0.03] px-3 text-[11px] text-content/50`}
              >
                <span role="columnheader">Email</span>
                <span role="columnheader">From</span>
                <span role="columnheader">Date</span>
                <span role="columnheader">Mailbox</span>
                <span role="columnheader">Why</span>
                <span role="columnheader">
                  <span className="sr-only">Save</span>
                </span>
              </div>
              {(skipped.data ?? []).map((s) => {
                const why = skipText(s.reason, s.bytes, s.detail);
                return (
                  <div
                    key={s.id}
                    role="row"
                    className={`grid min-h-11 min-w-[44rem] ${grid} items-center gap-2.5 border-t border-content/[0.06] px-3 py-1.5`}
                  >
                    <span role="cell" className="truncate">
                      {s.subject || "(no subject)"}
                    </span>
                    <span role="cell" className="truncate text-content/60">
                      {s.from ?? "Unknown"}
                    </span>
                    <span role="cell" className="text-content/60">
                      {emailDate(s.date)}
                    </span>
                    <span role="cell" className="truncate text-content/60">
                      {s.mailbox.slice(s.mailbox.length > 1 ? 1 : 0).join("/")}
                    </span>
                    <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                      <span className={s.reason === "refused" ? "text-danger" : "text-warn"}>
                        {why.why}
                      </span>
                      <span title={why.more} className="truncate text-[11px] text-content/60">
                        {why.more}
                      </span>
                    </span>
                    <span role="cell" className="flex justify-end gap-1.5">
                      {anyway && s.reason === "noSender" && (
                        <button
                          type="button"
                          className="h-6 rounded-[5px] bg-content/[0.06] px-2 text-[12px] hover:bg-selection"
                          aria-label={`Import “${s.subject || "(no subject)"}” anyway`}
                          disabled={busy}
                          onClick={() => setAsking(s.id)}
                        >
                          Import anyway…
                        </button>
                      )}
                      <button
                        type="button"
                        className="h-6 rounded-[5px] bg-content/[0.06] px-2 text-[12px] hover:bg-selection"
                        aria-label={`Save “${s.subject || "(no subject)"}” as a file`}
                        onClick={() => save(s.id)}
                      >
                        Save…
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {!stopped && !p.testRun && (
          <p className="text-[12px] text-content/60">
            Emails Gmail refused for a temporary reason (a busy server, a dropped connection) were
            retried until they were imported, so they aren’t listed.
          </p>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
      <Footer>
        <span className="flex-1" />
        <button type="button" className={PRIMARY} disabled={busy} onClick={done}>
          Done
        </button>
      </Footer>
      {asking !== null && (
        <ConfirmDialog
          title="Import with an unknown sender?"
          confirmLabel="Import"
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const item = asking;
            setAsking(null);
            // Refused, it says why; the import is read again either way,
            // so the sheet shows it as it now stands.
            act(() =>
              unwrap(commands.importWithStandIn(item)).finally(() =>
                qc.invalidateQueries({ queryKey: keys.importStatus }),
              ),
            );
          }}
        >
          <p>
            Gmail needs a sender to import an email. This one goes in with “Unknown sender” as its
            From. Everything else stays as it is in the export.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
