import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetStyleSaves, queueStyleSave, sentStyle, styleSavesSettled } from "./styleSaves";

afterEach(forgetStyleSaves);

/** A save that answers when the test says, and records what it was sent. */
function controlledSave() {
  const sent: string[] = [];
  const answers: { ok: () => void; fail: () => void }[] = [];
  const save = vi.fn<(account: number, style: string) => Promise<void>>(
    (...args) =>
      new Promise<void>((resolve, reject) => {
        sent.push(args[1]);
        answers.push({ ok: resolve, fail: () => reject(new Error("no")) });
      }),
  );
  return { save, sent, answers };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("style saves", () => {
  it("send one after another, in order", async () => {
    const { save, sent, answers } = controlledSave();
    queueStyleSave(1, "Warm.", "Brief.", save, vi.fn());
    queueStyleSave(1, "Casual.", "Brief.", save, vi.fn());
    await flush();
    expect(sent).toEqual(["Warm."]);
    answers[0]!.ok();
    await flush();
    expect(sent).toEqual(["Warm.", "Casual."]);
    answers[1]!.ok();
    await styleSavesSettled();
  });

  it("send a change back while the change is still waiting", async () => {
    const { save, sent, answers } = controlledSave();
    queueStyleSave(1, "Warm.", "Brief.", save, vi.fn());
    // Back to the account's value, which hasn't caught up yet.
    queueStyleSave(1, "Brief.", "Brief.", save, vi.fn());
    await flush();
    answers[0]!.ok();
    await flush();
    answers[1]!.ok();
    await styleSavesSettled();
    expect(sent).toEqual(["Warm.", "Brief."]);
  });

  it("send nothing for the same style, tidied", async () => {
    const { save } = controlledSave();
    queueStyleSave(1, " Brief. \n", "Brief.", save, vi.fn());
    expect(save).not.toHaveBeenCalled();
    expect(sentStyle(1)).toBeNull();
  });

  it("keep the last style sent when an earlier save fails", async () => {
    const { save, sent, answers } = controlledSave();
    const onError = vi.fn();
    queueStyleSave(1, "Warm.", "Brief.", save, onError);
    queueStyleSave(1, "Casual.", "Brief.", save, onError);
    queueStyleSave(1, "Warm.", "Brief.", save, onError);
    await flush();
    answers[0]!.fail();
    await flush();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(sentStyle(1)).toBe("Warm.");
    // So going back to the account's value is still sent.
    queueStyleSave(1, "Brief.", "Brief.", save, onError);
    answers[1]!.ok();
    await flush();
    answers[2]!.ok();
    await flush();
    answers[3]!.ok();
    await styleSavesSettled();
    expect(sent).toEqual(["Warm.", "Casual.", "Warm.", "Brief."]);
  });

  it("hand back to the account's value when the last save fails", async () => {
    const { save, answers } = controlledSave();
    queueStyleSave(1, "Warm.", "Brief.", save, vi.fn());
    await flush();
    answers[0]!.fail();
    await styleSavesSettled();
    expect(sentStyle(1)).toBeNull();
  });

  it("hand back to the last confirmed style, not an account value behind it", async () => {
    const { save, sent, answers } = controlledSave();
    queueStyleSave(1, "Warm.", "Brief.", save, vi.fn());
    await flush();
    answers[0]!.ok();
    await flush();
    // Refused (too long, say) while the account still says "Brief.".
    queueStyleSave(1, "x".repeat(301), "Brief.", save, vi.fn());
    await flush();
    answers[1]!.fail();
    await flush();
    expect(sentStyle(1)).toBe("Warm.");
    // So going back to "Brief." is sent: the database holds "Warm.".
    queueStyleSave(1, "Brief.", "Brief.", save, vi.fn());
    await flush();
    answers[2]!.ok();
    await styleSavesSettled();
    expect(sent.at(-1)).toBe("Brief.");
  });

  it("keep each account's line apart", async () => {
    const { save, sent, answers } = controlledSave();
    queueStyleSave(1, "Warm.", "", save, vi.fn());
    queueStyleSave(2, "Casual.", "", save, vi.fn());
    await flush();
    // The second account doesn't wait for the first.
    expect(sent).toEqual(["Warm.", "Casual."]);
    answers.forEach((a) => a.ok());
    await styleSavesSettled();
    expect(sentStyle(1)).toBe("Warm.");
    expect(sentStyle(2)).toBe("Casual.");
  });
});
