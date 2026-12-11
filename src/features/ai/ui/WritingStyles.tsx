import { useState } from "react";
import type { Account } from "../../../platform/tauri/bindings";
import { useAccounts, useAppInfo, useSetWritingStyle } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { addPhrase, STYLE_PHRASES, styleLength, tidyStyle } from "../model/writingStyle";

/** The limit Rust enforces, until `app_info` has answered. */
const FALLBACK_MAX = 300;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Settings → AI → Writing: how drafts should sound for each account. Saved
 * when the box loses focus or a phrase is added; the writing assistant
 * reads the From account's style with each request.
 */
export function WritingStyles() {
  const accounts = useAccounts().data ?? [];
  const max = useAppInfo().data?.writingStyleMax ?? FALLBACK_MAX;
  if (accounts.length === 0) return null;
  return (
    <div data-settings-row className="border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="text-[13px] font-medium text-content">Writing style</div>
      <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-muted">
        How drafts should sound for each account. The assistant follows it when it writes a reply or
        new message from that account. Leave it empty for natural, friendly and concise.
      </p>
      <div className="mt-3 flex flex-col gap-4">
        {accounts.map((a) => (
          <AccountStyle key={a.id} account={a} max={max} />
        ))}
      </div>
    </div>
  );
}

function AccountStyle({ account, max }: { account: Account; max: number }) {
  const [text, setText] = useState(account.writingStyle);
  // A newly saved style (here, tidied, or from another window) shows in the box.
  const [saved, setSaved] = useState(account.writingStyle);
  if (saved !== account.writingStyle) {
    setSaved(account.writingStyle);
    setText(account.writingStyle);
  }
  const save = useSetWritingStyle();
  const id = `writing-style-${account.id}`;
  const name = account.displayName?.trim();
  const commit = (style: string) => {
    if (tidyStyle(style) === account.writingStyle) return;
    save.mutate(
      { account: account.id, style },
      {
        onError: (e) =>
          showToast({ tone: "error", message: `Couldn’t save the style: ${errorText(e)}` }),
      },
    );
  };
  const length = styleLength(text);
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="flex min-w-0 items-center gap-2 text-[12px]">
        <span
          aria-hidden="true"
          className="inline-block size-2 shrink-0 rounded-full"
          style={{ background: account.color }}
        />
        {name && <span className="truncate font-medium text-content">{name}</span>}
        <span className="truncate text-muted">{account.email}</span>
      </label>
      <textarea
        id={id}
        rows={2}
        value={text}
        maxLength={max * 2}
        placeholder="e.g. Friendly and professional. Short paragraphs."
        aria-describedby={`${id}-count`}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => commit(text)}
        className="w-full resize-none rounded-lg bg-selection px-2.5 py-1.5 text-[13px] leading-relaxed text-content outline-none placeholder:text-content/40 focus:ring-1 focus:ring-accent/50"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-[12px] text-muted">Add:</span>
        {STYLE_PHRASES.map((phrase) => (
          <button
            key={phrase}
            type="button"
            onClick={() => {
              const next = addPhrase(text, phrase, max);
              setText(next);
              commit(next);
            }}
            className="rounded-full px-2.5 py-1 text-xs text-content/70 ring-1 ring-stroke ring-inset hover:bg-selection hover:text-content"
          >
            {phrase}
          </button>
        ))}
        <span
          id={`${id}-count`}
          className={`ml-auto text-[11px] tabular-nums ${length > max ? "text-danger" : "text-muted"}`}
        >
          {length} / {max}
        </span>
      </div>
    </div>
  );
}
