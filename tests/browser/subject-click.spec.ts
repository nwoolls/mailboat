import { expect, test } from "@playwright/test";
import { lateSelection, selectionSent } from "./lateSelection";

/**
 * A click in the subject puts the cursor there even when the browser's
 * selection event comes late, as in the message (vacation-box.spec.ts).
 */
test("a click in the subject places the cursor on a busy page", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const card = page.getByRole("form", { name: "New message" });
  const subject = card.getByRole("textbox", { name: "Subject" });
  await subject.click();
  await expect(subject).toBeFocused();
  await page.keyboard.insertText("Cabin weekend");
  // Left with the cursor at the end, which is where the race puts it back.
  const message = card.getByRole("textbox", { name: "Message" });
  await message.click();
  await expect(message).toBeFocused();

  await lateSelection(subject);
  const text = await subject.locator("p").boundingBox();
  if (!text) throw new Error("the subject isn't laid out");
  await page.mouse.click(text.x + 1, text.y + text.height / 2);
  await expect(subject).toBeFocused();
  await selectionSent(page);
  await page.keyboard.insertText("Our ");
  await expect(subject).toHaveText("Our Cabin weekend");
});
