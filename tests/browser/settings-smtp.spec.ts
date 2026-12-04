import { expect, test } from "@playwright/test";

/**
 * Settings → Accounts → "Send through your own mail server": adding an
 * address with its server, testing the connection, and saving it.
 */
test("an address with its own mail server is tested, then saved", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&settings=accounts");
  await page.getByRole("button", { name: "Add address…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add an address" });
  await expect(dialog.getByLabel("Email address")).toBeFocused();

  // Missing details are named before anything is asked of the server.
  await dialog.getByRole("button", { name: "Test connection" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter the email address to send from.");

  await dialog.getByLabel("Email address").fill("maya@studio.example");
  await expect(dialog.getByLabel("User name")).toHaveValue("maya@studio.example");
  await dialog.getByLabel("Server").fill("smtp.studio.example");
  await expect(dialog.getByLabel("Port")).toHaveValue("465");
  await dialog.getByRole("radio", { name: "STARTTLS" }).click();
  await expect(dialog.getByLabel("Port")).toHaveValue("587");
  await dialog.getByLabel("Password").fill("made-up");

  await dialog.getByRole("button", { name: "Test connection" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Connected and signed in. Nothing was sent.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
});
