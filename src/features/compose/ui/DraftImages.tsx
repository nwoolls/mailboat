import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type AccountId,
  commands,
  type ImageRule,
  type MessageId,
} from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { imageNotice } from "../../reader/model/imageNotice";
import { ImageNoticeBar, useSenderImages } from "../../reader/ui/ImageNoticeBar";
import { isForwardSubject } from "../model/editorImages";
import { ImageGate } from "./imageGate";

/**
 * A reopened draft's image gate, with the rule of the email its
 * `In-Reply-To` names (`draft_image_rule`: every account's copy, the
 * strictest winning; held until Show here when it isn't here). Null for a
 * message started here: its quote is shown apart, under its own rule, and
 * its text holds only what the person put there.
 */
export function useDraftImageGate(draft: {
  resumedFrom: MessageId | null;
  accountId: AccountId;
  inReplyTo?: string | null;
}): { gate: ImageGate | null; rule: ImageRule | undefined } {
  const [gate] = useState(() => (draft.resumedFrom !== null ? new ImageGate() : null));
  // The account it was opened in, for ties between copies: changing From
  // doesn't start another read (which the gate would wait out under the
  // old rule).
  const [accountId] = useState(draft.accountId);
  const inReplyTo = draft.inReplyTo ?? null;
  const rule = useDraftRule(accountId, inReplyTo, gate !== null);
  // The gate lives outside React (the editor's node views read it), and
  // follows the rule's reads as they happen, not a render later: from the
  // moment the rule is read again (it may have changed) no image is newly
  // shown under the old one, and only an answer ends that (a failed read
  // leaves it held).
  const qc = useQueryClient();
  useEffect(() => {
    if (!gate) return;
    const queryKey = ruleKey(accountId, inReplyTo);
    const known = qc.getQueryData<ImageRule>(queryKey);
    if (known) gate.setRule(known);
    const hash = hashKey(queryKey);
    return qc.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== hash) return;
      if (event.action.type === "fetch") gate.hold();
      else if (event.action.type === "success") gate.setRule(event.action.data as ImageRule);
    });
  }, [gate, qc, accountId, inReplyTo]);
  return { gate, rule: rule.data };
}

/**
 * Under "message", so a sender's choice, Settings or a move to Spam or
 * Trash reaches the draft as it reaches open emails.
 */
const ruleKey = (accountId: AccountId, inReplyTo: string | null) =>
  ["message", "imageRule", accountId, inReplyTo] as const;

/** A reopened draft's image rule, read again whenever it may have changed. */
function useDraftRule(accountId: AccountId, inReplyTo: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ruleKey(accountId, inReplyTo),
    queryFn: () => unwrap(commands.draftImageRule(accountId, inReplyTo)),
    enabled: enabled && IS_TAURI,
    staleTime: Infinity,
    gcTime: 0,
  });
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
