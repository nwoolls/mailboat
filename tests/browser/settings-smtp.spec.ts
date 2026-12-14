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
  await expect(dialog.getByRole("alert")).toHaveText(
    "Enter the email address to send from, such as name@example.com.",
  );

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

  // Listed with its server.
  const row = page.getByRole("listitem").filter({ hasText: "maya@studio.example" });
  await expect(row).toContainText("smtp.studio.example · 587 · STARTTLS");
  await expect(row).toHaveCount(1);

  // An edit opens with the password left as it is.
  await row.getByRole("button", { name: "Edit maya@studio.example" }).click();
  const edit = page.getByRole("dialog", { name: "Edit address" });
  await expect(edit.getByLabel("Server")).toHaveValue("smtp.studio.example");
  await expect(edit.getByLabel("Password")).toHaveValue("");
  // Another server needs the password again: the note says so, and Save
  // goes to the field without saving.
  await edit.getByLabel("Server").fill("mail.studio.example");
  const password = edit.getByLabel("Password");
  await expect(password).toHaveAccessibleDescription(
    "The server or user name changed, so enter the password again.",
  );
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(password).toBeFocused();
  await expect(edit.getByRole("alert")).toHaveCount(0);
  await edit.getByRole("button", { name: "Test connection" }).click();
  await expect(edit.getByRole("status")).toHaveCount(0);
  await edit.getByLabel("Server").fill("smtp.studio.example");
  await expect(password).toHaveAccessibleDescription(
    "Kept in the system keychain. Use an app password if your provider has them.",
  );

  await edit.getByLabel("Port").fill("2525");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toHaveCount(0);
  await expect(row).toContainText("smtp.studio.example · 2525 · STARTTLS");

  await row.getByRole("button", { name: "Remove maya@studio.example" }).click();
  await page
    .getByRole("dialog", { name: "Remove maya@studio.example?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(row).toHaveCount(0);
});
