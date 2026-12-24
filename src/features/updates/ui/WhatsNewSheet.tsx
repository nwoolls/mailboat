import { useEffect, useRef, useState } from "react";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { APP_NAME, REPOSITORY } from "../../../shared/lib/brand";
import { imeKey } from "../../../shared/lib/platform";
import { useAppInfo, useWhatsNewPage } from "../../../shared/lib/queries";
import { ClearIcon } from "../../../shared/ui/icons";
import { pageVersion, releaseNotesUrl, whatsNewSubtitle } from "../model/update";
import { installUpdate, putOffUpdate, useUpdateRequired, useUpdateState } from "./updateStore";
import {
  closeWhatsNew,
  openWhatsNew,
  openWhatsNewIfClosed,
  useWhatsNew,
  type WhatsNewRequest,
} from "./whatsNewStore";

const BUTTON =
  "h-7 rounded-md px-3 bg-selection hover:bg-selection-strong disabled:opacity-50 text-[12px]";
const PRIMARY =
  "flex h-7 items-center rounded-md bg-accent px-3 text-[12px] font-medium text-white hover:brightness-110";

/**
 * What's new in a version: its page on the app's website, in a frame in a
 * sheet over the window (docs/ARCHITECTURE.md, 2026-12-21). From the update
 * notice it's the version on offer, with Install and restart and Later;
 * from Settings → About, the Help menu or ⌘K it's the version that's running.
 * The page is asked for first (`whats_new_page`), since the frame can't be
 * looked into to tell a missing page from a loaded one; when it can't be
 * had, the sheet says so, with Try again and the release notes on GitHub.
 * The first time the app starts after an update it opens by itself, when
 * the app says so (`whats_new_at_start`): only once the page was found,
 * and never over a sheet already open.
 */
export function WhatsNewSheet() {
  const request = useWhatsNew();
  const running = useAppInfo().data?.version;
  const update = useUpdateState();
  useEffect(() => {
    // The app stays quiet when the page isn't there. The page counts as
    // shown once the sheet has opened with it (below), or right away when
    // a sheet was already open: the person is reading What's new.
    void unwrap(commands.whatsNewAtStart())
      .then((url) => {
        if (url && !openWhatsNewIfClosed(url)) return unwrap(commands.whatsNewShown());
      })
      .catch(() => {});
  }, []);
  if (request === null) return null;
  // From the notice, the version on offer now: a look that finds a newer
  // one while the sheet is open moves the sheet to it, so Later and Install
  // and restart act on the version whose page is shown (review).
  const version =
    request.from === "notice"
      ? update.kind === "available"
        ? update.version
        : request.version
      : running;
  // Keyed, so each version asks for its page afresh. A page found at
  // start is keyed by its address, so the running version arriving after
  // it doesn't mount the sheet and its frame again (review).
  const found = request.from === "app" ? request.url : undefined;
  return (
    <Sheet
      key={found ?? version ?? ""}
      request={request}
      version={version}
      running={running}
      canInstall={update.kind === "available" && update.version === version}
    />
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function Sheet({
  request,
  version,
  running,
  canInstall,
}: {
  request: WhatsNewRequest;
  /** The version whose page this is; undefined until the running one is known. */
  version: string | undefined;
  running: string | undefined;
  /** Whether this version is the one on offer, ready to install. */
  canInstall: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // An update that's required can't be put off.
  const required = useUpdateRequired();
  // A page found at start isn't asked for again.
  const found = request.from === "app" ? request.url : undefined;
  const page = useWhatsNewPage(found === undefined ? version : undefined);
  // A newer version the sheet moved to stays its version if the offer
  // then leaves "available" (a look starting), rather than going back to
  // the one it opened on (review).
  useEffect(() => {
    if (request.from === "notice" && version !== undefined && version !== request.version)
      openWhatsNew({ from: "notice", version });
  }, [request, version]);
  // Shown in the sheet: a toast would sit behind the modal (review).
  const [linkError, setLinkError] = useState<string | null>(null);
  const openLink = (url: string, what: string) => {
    setLinkError(null);
    void unwrap(commands.linkOpen(url)).catch((e: unknown) =>
      setLinkError(`Couldn’t open ${what}: ${errorText(e)}`),
    );
  };
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  // After the sheet opened (effects run in order): the page found at start
  // is on screen, so it isn't shown at start again. `found` is part of the
  // key, so this runs once per sheet.
  useEffect(() => {
    if (found !== undefined && ref.current?.open)
      void unwrap(commands.whatsNewShown()).catch(() => {});
  }, [found]);

  const offered = request.from === "notice";
  const shown = version === undefined ? null : (pageVersion(version) ?? version);
  const title = shown ? `What’s new in ${APP_NAME} ${shown}` : `What’s new in ${APP_NAME}`;
  // "Ready to install" only while this version is the one on offer.
  const subtitle = whatsNewSubtitle(running, offered && canInstall);
  const url = found ?? page.data ?? null;
  const failed = page.isError || page.data === null;
  const notes = version === undefined ? null : releaseNotesUrl(REPOSITORY, version);

  return (
    <dialog
      ref={ref}
      aria-labelledby="whats-new-title"
      onCancel={(e) => {
        e.preventDefault();
        closeWhatsNew();
      }}
      onKeyDown={(e) => {
        // As in the other sheets: the web view can keep Esc for itself, so
        // close on the key. (A key pressed inside the page goes to the page.)
        if (e.key !== "Escape" || e.defaultPrevented || imeKey(e)) return;
        e.preventDefault();
        closeWhatsNew();
      }}
      className="dialog m-auto flex h-[min(44rem,calc(100vh-4rem))] w-[min(48rem,calc(100vw-4rem))] flex-col overflow-hidden rounded-xl p-0 text-[13px] text-content"
    >
      <header className="flex items-start gap-3 border-b border-content/10 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 id="whats-new-title" className="text-sm font-semibold">
            {title}
          </h2>
          {subtitle && <p className="mt-0.5 text-[12px] text-content/50">{subtitle}</p>}
        </div>
        {url && (
          <button
            type="button"
            className={BUTTON}
            onClick={() => openLink(url, "the page in your browser")}
          >
            Open in browser
          </button>
        )}
        <button
          type="button"
          aria-label="Close"
          onClick={closeWhatsNew}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-content/50 hover:bg-selection hover:text-content"
        >
          <ClearIcon size={14} />
        </button>
      </header>
      <div className="relative min-h-0 flex-1">
        {url ? (
          // The website's page, as another site, and without scripts, like a
          // mail frame: on Windows, WebView2 gives every frame Tauri's IPC
          // script and doesn't say whether a new window came from a click, so
          // a page's script could try both (review). Its loops are animated
          // images, which play without scripts (docs/DEVELOPMENT.md → What's
          // new pages). No `allow-same-origin`, so an opaque origin. Its links
          // open in the browser (`target="_blank"`, `on_new_window`). The
          // window's policy frames these pages only (tauri.conf.json).
          <iframe
            src={url}
            title={title}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full border-0 bg-background-base"
          />
        ) : failed ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="max-w-[44ch]">
              <p role="alert" className="mb-1.5 font-semibold">
                Couldn’t load what’s new
              </p>
              <p className="mb-4 text-[12px] text-content/55">
                Check your connection and try again. The release notes are also on GitHub.
              </p>
              <div className="flex justify-center gap-2">
                <button type="button" className={BUTTON} onClick={() => void page.refetch()}>
                  Try again
                </button>
                {notes && (
                  <button
                    type="button"
                    className={BUTTON}
                    onClick={() => openLink(notes, "the release notes")}
                  >
                    Release notes in browser
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="p-5 text-[12px] text-content/50" aria-live="polite">
            Loading…
          </p>
        )}
      </div>
      {linkError && (
        <p role="alert" className="selectable px-5 pt-2 text-[12px] text-danger">
          {linkError}
        </p>
      )}
      <footer className="flex items-center gap-2 border-t border-content/10 px-5 py-3">
        {offered ? (
          <>
            <p className="min-w-0 flex-1 text-[12px] text-content/50">
              Installing saves your open drafts first, then restarts the app.
            </p>
            {!required && (
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  if (version !== undefined) putOffUpdate(version);
                  closeWhatsNew();
                }}
              >
                Later
              </button>
            )}
            <button
              type="button"
              className={`${PRIMARY} disabled:opacity-50`}
              disabled={!canInstall}
              onClick={() => {
                // The notice shows the download's progress.
                closeWhatsNew();
                void installUpdate();
              }}
            >
              Install and restart
            </button>
          </>
        ) : (
          <button type="button" className={`${BUTTON} ml-auto`} onClick={closeWhatsNew}>
            Done
          </button>
        )}
      </footer>
    </dialog>
  );
}
