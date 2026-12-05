import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { commands, type ImageRule, type MessageId } from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { imageNotice } from "../../reader/model/imageNotice";
import { ImageNoticeBar, useSenderImages } from "../../reader/ui/ImageNoticeBar";
import { isForwardSubject } from "../model/editorImages";
import { ImageGate } from "./imageGate";

/**
 * A reopened draft's image gate, with the rule of the email it answers or
 * forwards (or the default in Settings when that email isn't here). Null
 * for a message started here: its quote is shown apart, under its own
 * rule, and its text holds only what the person put there.
 */
export function useDraftImageGate(draft: {
  resumedFrom: MessageId | null;
  imageSource?: MessageId | null;
}): { gate: ImageGate | null; rule: ImageRule | undefined } {
  const [gate] = useState(() => (draft.resumedFrom !== null ? new ImageGate() : null));
  // Found when the draft was opened: the email it answers or forwards, in
  // whichever account blocks most (not only the account it's saved in).
  const source = draft.imageSource ?? null;
  const rule = useQuery({
    // Under "message", so a sender's choice, Settings or a move to Spam or
    // Trash reaches the draft as it reaches open emails.
    queryKey: ["message", "imageRule", source],
    queryFn: () => unwrap(commands.imageRule(source)),
    enabled: gate !== null && IS_TAURI,
    staleTime: Infinity,
    gcTime: 0,
  });
  // The gate lives outside React (the editor's node views read it).
  useEffect(() => {
    if (gate && rule.data) gate.setRule(rule.data);
  }, [gate, rule.data]);
  return { gate, rule: rule.data };
}

/** The reader's notice, above a reopened draft's text. */
export function DraftImagesBar({
  gate,
  rule,
  subject,
}: {
  gate: ImageGate;
  rule: ImageRule;
  subject: string;
}) {
  const counts = useSyncExternalStore(gate.subscribe, gate.getCounts);
  const senderImages = useSenderImages();
  const here = gate.shownHere;
  const notice = imageNotice(
    {
      imagePolicy: here ? "loadedByDefault" : rule.policy,
      blockedImages: counts.hidden,
      loadedImages: counts.shown,
      trackersRemoved: counts.trackers,
      // Shown here only: nothing to remember for a sender.
      sender: here ? null : rule.sender,
    },
    isForwardSubject(subject) ? "forwarding" : "answering",
    { showHere: true },
  );
  if (!notice) return null;
  return (
    <ImageNoticeBar
      className="mt-2"
      notice={notice}
      pending={senderImages.isPending}
      onAction={(action) => {
        if (action.kind === "here") gate.showHere();
        else if (rule.sender)
          senderImages.mutate({ email: rule.sender.email, allow: action.allow });
      }}
    />
  );
}
