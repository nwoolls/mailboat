import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  type AccountId,
  commands,
  type MessageId,
  type SafeMessage,
} from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { imageNotice } from "../../reader/model/imageNotice";
import { ImageNoticeBar, useSenderImages } from "../../reader/ui/ImageNoticeBar";

/**
 * Mail HTML shown as the reader shows email: sanitized in Rust and, where
 * possible, "adaptive", sitting on the glass with colours adjusted for
 * dark mode (mail with its own style sheet keeps a white card). Sandboxed
 * without scripts; same-origin only so its height can be read.
 */
function PreviewFrame({ title, preview }: { title: string; preview: SafeMessage }) {
  const [height, setHeight] = useState(0);
  return (
    <iframe
      title={title}
      sandbox="allow-same-origin"
      srcDoc={preview.document}
      onLoad={(e) => {
        const doc = e.currentTarget.contentDocument;
        if (!doc) return;
        const measure = () => setHeight(doc.documentElement.scrollHeight);
        measure();
        for (const img of Array.from(doc.images)) img.addEventListener("load", measure);
      }}
      style={{ height }}
      className={`block w-full ${
        preview.adaptive ? "bg-transparent" : "rounded-md bg-white ring-1 ring-stroke"
      }`}
    />
  );
}

/** The person's own signature: its remote images load. */
export function HtmlPreview({ title, html }: { title: string; html: string }) {
  const preview = useQuery({
    queryKey: ["htmlPreview", html],
    queryFn: () => commands.htmlPreview(html),
    enabled: IS_TAURI,
    staleTime: Infinity,
  });
  if (!preview.data) return null;
  return <PreviewFrame title={title} preview={preview.data} />;
}

/**
 * A reply's or forward's quote, under the image rule of the email it
 * quotes (`quote_preview`), with the reader's notice above it: a quote
 * from Spam loads no remote images, and says why.
 */
export function QuotePreview({
  html,
  fromMessage,
}: {
  html: string;
  fromMessage: MessageId | null;
}) {
  return (
    <RuledPreview
      title="Quoted message"
      // Under "message", so whatever refreshes open emails when the image
      // rule changes (Settings, a sender's choice, a move to Spam or
      // Trash, mail changing) refreshes the quote too.
      queryKey={["message", "quotePreview", html, fromMessage]}
      read={() => commands.quotePreview(html, fromMessage)}
    />
  );
}

/**
 * A reopened draft's signature that isn't the From address's own (a
 * forwarded email's, say), under the draft's image rule (`draft_preview`).
 */
export function DraftSignaturePreview({
  html,
  accountId,
  inReplyTo,
}: {
  html: string;
  accountId: AccountId;
  inReplyTo: string | null;
}) {
  return (
    <RuledPreview
      title="Signature"
      queryKey={["message", "quotePreview", "draft", html, accountId, inReplyTo]}
      read={() => commands.draftPreview(html, accountId, inReplyTo)}
    />
  );
}

/** Mail HTML under an image rule, with the reader's notice above it. */
function RuledPreview({
  title,
  queryKey,
  read,
}: {
  title: string;
  queryKey: readonly unknown[];
  read: () => ReturnType<typeof commands.quotePreview>;
}) {
  const preview = useQuery({
    queryKey,
    queryFn: () => unwrap(read()),
    enabled: IS_TAURI,
    staleTime: Infinity,
    // Dropped once closed, so one opened again never shows HTML made under
    // an earlier rule while it checks.
    gcTime: 0,
  });
  const senderImages = useSenderImages();
  if (!preview.data) return null;
  const notice = imageNotice({
    ...preview.data,
    imagePolicy: preview.data.rule.policy,
    sender: preview.data.rule.sender,
  });
  return (
    <>
      {notice && (
        <ImageNoticeBar
          className="mb-2"
          notice={notice}
          pending={senderImages.isPending}
          onAction={(action) => {
            const sender = preview.data.rule.sender;
            if (action.kind === "sender" && sender)
              senderImages.mutate({ email: sender.email, allow: action.allow });
          }}
        />
      )}
      <PreviewFrame title={title} preview={preview.data} />
    </>
  );
}
