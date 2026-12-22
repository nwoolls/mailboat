import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Account, commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { dismissImport, useImportStatus } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ClearIcon, PauseIcon, PlayIcon } from "../../../shared/ui/icons";
import { finished, percent, tabLines } from "../model/importView";
import { leftFor, openImport, takeTabFocus, useImportOpen } from "./importStore";

function fail(e: unknown) {
  showToast({ message: e instanceof Error ? e.message : String(e), tone: "error" });
}

const ICON =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-content/60 hover:bg-selection hover:text-content";

/**
 * The import, minimized: a tab at the bottom right, beside the minimized
 * new messages, with how far it's got. Clicking it opens the sheet again;
 * its button pauses or resumes, and once the import ends, puts it away
 * (when every email went in: otherwise its report waits to be read).
 */
export function ImportTab({ accounts }: { accounts: Account[] }) {
  const qc = useQueryClient();
  const open = useImportOpen();
  const [closing, setClosing] = useState(false);
  const p = useImportStatus().data;
  if (open || !p) return null;
  const account = accounts.find((a) => a.id === p.accountId);
  const ended = finished(p);
  const lines = tabLines(p, leftFor(p));
  return (
    <div
      data-import-tab
      className="compose-card relative flex h-12 w-[260px] items-center overflow-hidden rounded-lg pr-1"
      style={{ borderTop: `2px solid ${account?.color ?? "transparent"}` }}
    >
      <button
        type="button"
        title="Show the import"
        // Back from the sheet: the focus comes here, where it left from.
        ref={(el) => {
          if (el && takeTabFocus()) el.focus();
        }}
        onClick={openImport}
        className="flex h-full min-w-0 flex-1 flex-col justify-center pl-3 text-left"
      >
        <span className="truncate text-[13px] font-medium">{lines.title}</span>
        <span className="truncate text-[11px] text-content/60">{lines.detail}</span>
      </button>
      {ended ? (
        p.skipped === 0 && (
          <button
            type="button"
            aria-label="Close"
            title="Close"
            className={ICON}
            disabled={closing}
            onClick={() => {
              setClosing(true);
              dismissImport(qc, p.id)
                .catch(fail)
                .finally(() => setClosing(false));
            }}
          >
            <ClearIcon size={14} />
          </button>
        )
      ) : p.state === "paused" ? (
        <button
          type="button"
          aria-label="Resume import"
          title="Resume"
          className={ICON}
          onClick={() => unwrap(commands.importResume(p.id)).catch(fail)}
        >
          <PlayIcon size={14} />
        </button>
      ) : (
        <button
          type="button"
          aria-label="Pause import"
          title="Pause"
          className={ICON}
          disabled={p.state === "preparing"}
          onClick={() => unwrap(commands.importPause(p.id)).catch(fail)}
        >
          <PauseIcon size={14} />
        </button>
      )}
      {!ended && p.state !== "preparing" && (
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-content/[0.06]">
          <div
            className={`h-full ${p.state === "paused" ? "bg-content/30" : "bg-accent"}`}
            style={{ width: `${percent(p)}%` }}
          />
        </div>
      )}
    </div>
  );
}
