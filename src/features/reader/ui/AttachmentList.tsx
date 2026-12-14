import { useMutation } from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import type { Attachment } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { revealLabel } from "../../../shared/lib/platform";
import { showToast } from "../../../shared/lib/toast";
import { useTrueAfter } from "../../../shared/lib/useTrueAfter";
import {
  FileIcon,
  type IconProps,
  ImageIcon,
  PdfIcon,
  PreviewIcon,
  SaveIcon,
} from "../../../shared/ui/icons";
import { type FileKind, fileKind, formatSize, shownName } from "../model/attachments";

const KIND_ICONS: Record<FileKind, (props: IconProps) => React.ReactNode> = {
  image: ImageIcon,
  pdf: PdfIcon,
  file: FileIcon,
};

type Verb = "open" | "preview" | "save";

/**
 * How long a chip waits before it shows "Opening…": a file already
 * downloaded opens in a moment, and the label would only flash.
 */
export const OPENING_DELAY_MS = 500;

/**
 * A message's attachments as chips under its body. Click to open with the
 * default app; the eye shows Quick Look, the arrow saves to Downloads.
 * Rust downloads each file once (with the message's own account) and
 * marks it as downloaded from the internet (macOS's quarantine flag,
 * Windows' Mark of the Web), as browsers do.
 */
export function AttachmentList({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="mt-3 flex flex-wrap gap-2">
      {attachments.map((a) => (
        <AttachmentChip key={a.id} attachment={a} />
      ))}
    </ul>
  );
}

/**
 * One attachment, with its own request: clicking another chip while this
 * one's file is on its way leaves this one waiting, and starts that one's
 * wait before "Opening…" from the beginning.
 */
function AttachmentChip({ attachment: a }: { attachment: Attachment }) {
  const run = useMutation({
    mutationFn: (verb: Verb) => {
      switch (verb) {
        case "open":
          return unwrap(commands.attachmentOpen(a.id));
        case "preview":
          return unwrap(commands.attachmentPreview(a.id));
        case "save":
          return unwrap(commands.attachmentSave(a.id));
      }
    },
    onSuccess: (result, verb) => {
      if (verb !== "save" || typeof result !== "string") return;
      showToast({
        message: `Saved “${result}” to Downloads`,
        action: {
          label: revealLabel(),
          run: () => void unwrap(commands.attachmentReveal(a.id)).catch(() => {}),
        },
      });
    },
    onError: (error, verb) =>
      showToast({
        tone: "error",
        message: `Couldn’t ${verb === "save" ? "save" : "open"} the attachment: ${error.message}`,
      }),
  });
  const working = run.isPending;
  // Clicks wait for the file at once; the chip says so only if it's slow.
  const shown = useTrueAfter(working, OPENING_DELAY_MS);
  const Icon = KIND_ICONS[fileKind(a)];
  const name = shownName(a);

  return (
    <li
      className={`message-notice group flex h-9 max-w-[280px] items-center rounded-lg text-xs transition-opacity ${
        shown ? "opacity-60" : ""
      }`}
    >
      <button
        type="button"
        title={`Open ${name}`}
        disabled={working}
        onClick={() => run.mutate("open")}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-l-lg pr-1 pl-2.5 text-left hover:bg-selection"
      >
        <Icon size={15} className="shrink-0 text-content/55" />
        <span className="min-w-0 truncate font-medium text-content/85">{name}</span>
        <span className="shrink-0 text-content/45">{shown ? "Opening…" : formatSize(a.size)}</span>
      </button>
      <ChipButton
        label={`Quick Look ${name}`}
        icon={PreviewIcon}
        disabled={working}
        onClick={() => run.mutate("preview")}
      />
      <ChipButton
        label={`Save ${name} to Downloads`}
        icon={SaveIcon}
        disabled={working}
        onClick={() => run.mutate("save")}
        last
      />
    </li>
  );
}

function ChipButton({
  label,
  icon: Icon,
  onClick,
  disabled,
  last,
}: {
  label: string;
  icon: (props: IconProps) => React.ReactNode;
  onClick: () => void;
  disabled: boolean;
  last?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-full w-7 shrink-0 items-center justify-center text-content/50 hover:bg-selection hover:text-content ${
        last ? "rounded-r-lg" : ""
      }`}
    >
      <Icon size={14} />
    </button>
  );
}
