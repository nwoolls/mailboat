import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/tauri/bindings", () => ({ commands: {}, events: {} }));

const { refreshImageRules } = await import("./queries");

describe("refreshImageRules", () => {
  it.each([
    [["message", 7]],
    [["message", "imageRule", 1, "<a@x.example>"]],
    [["message", "quotePreview", "<p>Hi</p>", 7]],
  ])(
    "drops a first read made under the old rule, though it answers after the change (%j)",
    async (queryKey) => {
      const qc = new QueryClient();
      // Rust read the rule while the email was in the Inbox; the answer is
      // still on its way when the email moves to Spam.
      const answers: ((policy: string) => void)[] = [];
      const observer = new QueryObserver(qc, {
        queryKey,
        queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
        staleTime: Infinity,
        gcTime: 0,
      });
      const unsubscribe = observer.subscribe(() => {});
      await vi.waitFor(() => expect(answers).toHaveLength(1));

      const refreshed = refreshImageRules(qc);
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[0]!("loadedByDefault");
      answers[1]!("blockedInSpam");
      await refreshed;
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("blockedInSpam"));
      // The late answer from before the change never shows.
      await Promise.resolve();
      expect(observer.getCurrentResult().data).toBe("blockedInSpam");
      unsubscribe();
    },
  );
});
