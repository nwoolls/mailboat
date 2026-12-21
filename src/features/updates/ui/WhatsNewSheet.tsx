import { useEffect, useRef } from "react";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { APP_NAME, REPOSITORY } from "../../../shared/lib/brand";
import { imeKey } from "../../../shared/lib/platform";
import { useAppInfo, useWhatsNewPage } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ClearIcon } from "../../../shared/ui/icons";
import { pageVersion, releaseNotesUrl, whatsNewSubtitle } from "../model/update";
import { installUpdate, putOffUpdate } from "./updateStore";
import { closeWhatsNew, useWhatsNew, type WhatsNewRequest } from "./whatsNewStore";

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
 */
export function WhatsNewSheet() {
  const request = useWhatsNew();
  const running = useAppInfo().data?.version;
  if (request === null) return null;
  const version = request.from === "notice" ? request.version : running;
  // Keyed, so each opening asks for the page afresh.
  return <Sheet key={version ?? ""} request={request} version={version} running={running} />;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function openLink(url: string, what: string) {
  void unwrap(commands.linkOpen(url)).catch((e: unknown) =>
    showToast({ tone: "error", message: `Couldn’t open ${what}: ${errorText(e)}` }),
  );
}

function Sheet({
  request,
  version,
  running,
}: {
  request: WhatsNewRequest;
  /** The version whose page this is; undefined until the running one is known. */
  version: string | undefined;
  running: string | undefined;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const page = useWhatsNewPage(version);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const offered = request.from === "notice";
  const shown = version === undefined ? null : (pageVersion(version) ?? version);
  const title = shown ? `What’s new in ${APP_NAME} ${shown}` : `What’s new in ${APP_NAME}`;
  const subtitle = whatsNewSubtitle(running, offered);
  const url = page.data ?? null;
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
          // The website's page, as another site. Its scripts run, unlike in
          // a mail frame (owner, 2026-12-21: WebKit plays no loop and zooms
          // no picture in a frame without them), but can't reach the app:
          // no `allow-same-origin`, so an opaque origin, and Tauri's IPC key
          // is only in the window's own page. Its links open in the browser
          // (`target="_blank"`, `on_new_window`). The window's policy frames
          // these pages only (tauri.conf.json). docs/ARCHITECTURE.md, 2026-12-21.
          <iframe
            src={url}
            title={title}
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" // security-ok: our own site's What's new page, cross-origin with an opaque origin and no IPC key (owner, 2026-12-21)
            referrerPolicy="no-referrer"
            className="absolute inset-0 size-full border-0 bg-background-base"
          />
        ) : failed ? (
          <div className="flex h-full items-center justify-center p-8 text-center">
            <div className="max-w-[44ch]">
              <p className="mb-1.5 font-semibold">Couldn’t load what’s new</p>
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
      <footer className="flex items-center gap-2 border-t border-content/10 px-5 py-3">
        {offered ? (
          <>
            <p className="min-w-0 flex-1 text-[12px] text-content/50">
              Installing saves your open drafts first, then restarts the app.
            </p>
            <button
              type="button"
              className={BUTTON}
              onClick={() => {
                putOffUpdate(request.version);
                closeWhatsNew();
              }}
            >
              Later
            </button>
            <button
              type="button"
              className={PRIMARY}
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
