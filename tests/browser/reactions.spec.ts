import { expect, type Page, test } from "@playwright/test";

/**
 * Which emails are reactions, and the email each goes on, is tested in Rust
 * (`tests/reactions.rs`).
 */
const cards = (page: Page) => page.locator("section[data-message-id]");

/** Takes `gone` out of the conversation and puts its reactions on `on`. */
const react = (page: Page, on: number, gone: number[]) =>
  page.evaluate(
    async ({ to, from }) => {
      const w = window as unknown as {
        __droppedMessages: number[];
        __reactions: Record<number, unknown[]>;
        __invalidateAll: () => Promise<void>;
      };
      const by = (emoji: string, name: string) => ({
        emoji,
        from: { name, email: `${name.split(" ")[0]!.toLowerCase()}@x.example` },
      });
      w.__droppedMessages = from;
      w.__reactions = {
        [to]: [by("👍", "Maya Chen"), by("🎉", "Priya Raman"), by("👍", "Jordan Park")],
      };
      await w.__invalidateAll();
    },
    { to: on, from: gone },
  );

test("an open email that proves to be a reaction gives way to the one it answers", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  const count = await cards(page).count();
  expect(count).toBeGreaterThan(1);
  // The first one is closed; the rest stand for reactions to it.
  const answered = cards(page).first();
  const header = answered.locator("button[aria-expanded]").first();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  const [on, ...gone] = await cards(page).evaluateAll((all) =>
    all.map((card) => Number(card.getAttribute("data-message-id"))),
  );
  await react(page, on!, gone);

  await expect(cards(page)).toHaveCount(1);
  await expect(header).toHaveAttribute("aria-expanded", "true");
  const chips = answered.getByRole("list", { name: "Reactions" }).getByRole("listitem");
  await expect(chips).toHaveText(["👍Maya Chen, Jordan Park", "🎉Priya Raman"]);
  // Closed, it still shows them.
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(chips.first()).toBeVisible();
});
