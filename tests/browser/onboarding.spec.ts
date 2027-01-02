import { expect, type Page, test } from "@playwright/test";

const open = (page: Page, query: string) =>
  page.goto(`/tests/browser/harness.html?mode=onboarding&${query}`);

/** Drops a file named `name` holding `text` on the window, as Finder would. */
async function dropFile(page: Page, name: string, text: string) {
  await page.evaluate(
    // Runs in the page, with its own copies of the two values.
    (file) => {
      const data = new DataTransfer();
      data.items.add(new File([file.text], file.name, { type: "application/json" }));
      for (const type of ["dragenter", "dragover", "drop"])
        window.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true }));
    },
    { name, text },
  );
}

test("the welcome leads to choosing how to connect to Google", async ({ page }) => {
  await open(page, "stage=welcome");
  await expect(page.getByText("All your Gmail accounts in one calm inbox.")).toBeVisible();
  await expect(
    page.getByText("Straight from Google to your computer. Nothing in between."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(
    page.getByRole("heading", { name: "Set up your Google Cloud project" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Guide me/ })).toBeFocused();
});

test("ticking a step opens the next one", async ({ page }) => {
  await open(page, "stage=google&path=guide");
  await expect(page.getByText("A project is a free space")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("A project is a free space")).toBeHidden();
  await expect(page.getByText(/^These let .* read/)).toBeVisible();
});

test("a dropped Web client is explained, a Desktop one connects", async ({ page }) => {
  await open(page, "stage=google&path=have");
  await expect(page.getByText("Drop your credentials file here")).toBeVisible();
  await dropFile(page, "client_secret_web.json", '{"web":{}}');
  await expect(page.getByRole("alert")).toHaveText('This is a "Web application" client.');
  await dropFile(page, "client_secret_1.json", '{"installed":{}}');
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add your Gmail accounts" })).toBeVisible();
  await expect(page.getByText("your project “mail-k3x9qa”")).toBeVisible();
});

test("the guide ends with test users, never with publishing", async ({ page }) => {
  await open(page, "stage=google&path=guide&done=project,apis,branding");
  await expect(page.getByText("Add your Gmail addresses as test users")).toBeVisible();
  await expect(page.getByText(/Publish the app|Publish app/)).toHaveCount(0);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Create and download OAuth credentials")).toBeVisible();
});

test("the first sign-in is prepared for Google's real screens", async ({ page }) => {
  await open(page, "stage=accounts&configured=1");
  await expect(page.getByText("What Google will show you")).toBeVisible();
  await expect(page.getByText("currently being tested")).toBeVisible();
  await expect(page.getByText(/Advanced/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeFocused();
});

test("the intro paragraph is as wide as the cards under it", async ({ page }) => {
  for (const query of ["stage=google", "stage=accounts&configured=1"]) {
    await open(page, query);
    const paragraph = await page.locator("header p").first().boundingBox();
    const column = await page.locator(".onb-stage").boundingBox();
    expect(paragraph!.width).toBeCloseTo(column!.width, 0);
  }
});

test("each Google Cloud step shows a picture of the page, framed like a browser", async ({
  page,
}) => {
  await open(page, "stage=google&path=guide");
  await expect(page.getByText("console.cloud.google.com/projectcreate")).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("console.cloud.google.com/apis/library")).toBeVisible();
});

test("while mail is still syncing, the accounts screen says you can continue", async ({ page }) => {
  await open(page, "stage=accounts&configured=1&accounts=1");
  await expect(
    page.getByText(
      "You can continue now. Syncing carries on in the background, and your mail appears as it arrives.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
});

test("the rail doesn't promise that everything is in Settings", async ({ page }) => {
  await open(page, "stage=google");
  await expect(page.getByText(/in Settings afterwards/)).toHaveCount(0);
});

test("the last step's card ends with the place to drop the file, and has no Done", async ({
  page,
}) => {
  await open(page, "stage=google&path=guide&done=project,apis,branding,users");
  const card = page.locator("li", { hasText: "Create and download OAuth credentials" });
  // Shown as soon as the step opens, inside its card: the file is what finishes it.
  await expect(card.getByText("Drop your credentials file here")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Done$|Not done yet/ })).toHaveCount(0);
  await expect(page.getByText(/Last, give the credentials/)).toHaveCount(0);
});

test("the drop zone isn't there while an earlier step is still open", async ({ page }) => {
  await open(page, "stage=google&path=guide&done=project");
  await expect(page.getByText("Turn on the Gmail, People and Calendar APIs")).toBeVisible();
  await expect(page.getByText("Drop your credentials file here")).toHaveCount(0);
});

test("a file dropped on the last step's card connects", async ({ page }) => {
  await open(page, "stage=google&path=guide&done=project,apis,branding,users");
  await expect(page.getByText("Drop your credentials file here")).toBeVisible();
  await dropFile(page, "client_secret_1.json", '{"installed":{}}');
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
});

/**
 * "Use a different file" on "Google Cloud is set up" goes to the place to
 * give a file, not back to the start of the walkthrough the person first
 * followed (docs/ROADMAP.md, Later → Milestone 12's item, fixed in 0.3.0);
 * and the file in use can be kept.
 */
test("Use a different file asks for the file, not the walkthrough again", async ({ page }) => {
  await open(page, "stage=google&path=guide&configured=1");
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
  await page.getByRole("button", { name: "Use a different file" }).click();
  await expect(page.getByText("Drop your credentials file here")).toBeVisible();
  await expect(
    page.getByText("Give the credentials file you downloaded from Google Cloud."),
  ).toBeVisible();
  // Not the walkthrough's first step.
  await expect(page.getByText("console.cloud.google.com/projectcreate")).toHaveCount(0);
  // Changed their mind: the file in use stays, and nothing was saved.
  const saves = () =>
    page.evaluate(
      () =>
        ((window as unknown as { __order?: string[] }).__order ?? []).filter(
          (c) => c === "oauth_client_save",
        ).length,
    );
  await page.getByRole("button", { name: "Keep the current file" }).click();
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
  expect(await saves()).toBe(0);
  // From the other ways too (Change), it can be kept (review).
  await page.getByRole("button", { name: "Use a different file" }).click();
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("button", { name: "Guide me" })).toBeVisible();
  await page.getByRole("button", { name: "Keep the current file" }).click();
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
  expect(await saves()).toBe(0);
  // A new file replaces it, as before.
  await page.getByRole("button", { name: "Use a different file" }).click();
  await dropFile(page, "client_secret_1.json", '{"installed":{}}');
  await expect(page.getByRole("heading", { name: "Google Cloud is set up" })).toBeVisible();
  expect(await saves()).toBe(1);
});

/** The commands the harness recorded, in order. */
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("a build with the paid option asks which way to connect, row by row", async ({ page }) => {
  await open(page, "stage=welcome&paid");
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.getByText("Nothing to set up or maintain")).toBeVisible();
  await expect(page.getByText("You create and look after the project")).toBeVisible();
  await expect(page.getByText(/switch later/)).toHaveCount(0);
  await page.getByRole("button", { name: "Set up my own project" }).click();
  await expect(
    page.getByRole("heading", { name: "Set up your Google Cloud project" }),
  ).toBeVisible();
});

test("each point stays level with the other card's, at any window width", async ({ page }) => {
  // Without the entrance, which slides sideways: WebKit works out where a
  // moving card is at each read, so two reads in one frame can differ by a
  // fraction of a pixel, and one column read as two.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The window's smallest size, a middle one where lines wrap, and a wide one.
  for (const [width, price] of [
    [420, ""],
    [700, ""],
    [1200, ""],
    [420, "&price"],
    [700, "&price"],
    [1200, "&price"],
  ] as const) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, `stage=route&paid${price}`);
    const cards = page.locator("section");
    await expect(cards).toHaveCount(2);
    await expect(cards.getByText("$3 a month")).toHaveCount(price ? 1 : 0);
    const [paid = [], own = []] = await cards.evaluateAll((sections) =>
      sections.map((card) =>
        [...card.querySelectorAll("li")].map((li) => {
          const r = li.getBoundingClientRect();
          return { top: r.top, height: r.height, fits: li.scrollWidth <= li.clientWidth };
        }),
      ),
    );
    expect(paid, `${width}px`).toHaveLength(5);
    expect(paid.every((r) => r.fits) && own.every((r) => r.fits), `${width}px`).toBe(true);
    const side = await cards.evaluateAll((s) => s.map((c) => c.getBoundingClientRect().left));
    // One column only where two don't fit.
    expect(side[0] !== side[1], `${width}px`).toBe(width > 420);
    if (side[0] !== side[1]) {
      // Side by side: row for row, the same top and height (to the pixel).
      expect(own).toHaveLength(paid.length);
      paid.forEach((r, i) => {
        const other = own[i]!;
        expect(Math.abs(r.top - other.top), `${width}px, row ${i + 1}`).toBeLessThan(1);
        expect(Math.abs(r.height - other.height), `${width}px, row ${i + 1}`).toBeLessThan(1);
      });
    } else {
      // One under the other: the second card starts below the first.
      expect(own[0]!.top, `${width}px`).toBeGreaterThan(paid.at(-1)!.top);
    }
  }
});

test("a build that knows the price shows it at the top of each card", async ({ page }) => {
  await open(page, "stage=route&paid&price");
  const [paid, own] = [page.locator("section").first(), page.locator("section").last()];
  await expect(paid.getByText("$3 a month or $30 a year")).toBeVisible();
  await expect(own.getByText("Free", { exact: true })).toBeVisible();
  await expect(paid.getByText("Free for 14 days, no card needed")).toBeVisible();
  await expect(own.getByText("No subscription", { exact: true })).toBeVisible();
  // The card's row says it, so the note under the cards doesn't.
  await expect(page.getByText(/trial needs no card/)).toHaveCount(0);
  await expect(page.getByText(/Freemius sells the subscription/)).toBeVisible();
});

test("a build that doesn't know the price says there's a subscription", async ({ page }) => {
  await open(page, "stage=route&paid");
  await expect(page.getByText("Free for 14 days, then a subscription")).toBeVisible();
  await expect(page.getByText("Free, with no subscription")).toBeVisible();
  await expect(page.getByText("Free", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/trial needs no card/)).toBeVisible();
});

test("the trial opens Freemius's checkout and waits for the key", async ({ page }) => {
  await open(page, "stage=route&paid");
  await page.getByRole("button", { name: "Start free trial" }).click();
  await expect(page.getByLabel("License key")).toBeFocused();
  expect(await order(page)).toEqual(["license_open:checkout"]);
  // The key screen says to finish the checkout, and can open it again.
  await expect(page.getByRole("status")).toContainText("Finish the checkout in your browser");
  await expect(page.getByRole("status")).toContainText(
    "copy the license key from Freemius’s email",
  );
  await page.getByRole("button", { name: "Open the checkout again" }).click();
  expect(await order(page)).toEqual(["license_open:checkout", "license_open:checkout"]);
});

test("I have a license key goes to the key without the checkout's note", async ({ page }) => {
  await open(page, "stage=route&paid");
  // After a trial was started and Back pressed, too.
  await page.getByRole("button", { name: "Start free trial" }).click();
  await expect(page.getByRole("status")).toContainText("Finish the checkout");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "I have a license key" }).click();
  await expect(page.getByRole("heading", { name: "Paste your license key" })).toBeVisible();
  await expect(page.getByText(/Finish the checkout/)).toHaveCount(0);
  expect(await order(page)).toEqual(["license_open:checkout"]);
});

test("if the browser can't open the checkout, the key screen doesn't say it's open", async ({
  page,
}) => {
  await open(page, "stage=route&paid&browser=0");
  await page.getByRole("button", { name: "Start free trial" }).click();
  await expect(page.getByRole("heading", { name: "Paste your license key" })).toBeVisible();
  await expect.poll(() => order(page)).toEqual(["license_open:checkout"]);
  // Its own link to the checkout is there to try again.
  await expect(page.getByRole("button", { name: "Open Freemius’s checkout" })).toBeVisible();
  await expect(page.getByText(/Finish the checkout/)).toHaveCount(0);
});

test("without a checkout, the paid card only takes a key", async ({ page }) => {
  await open(page, "stage=route&paid&checkout=0");
  await expect(page.getByRole("button", { name: "Start free trial" })).toHaveCount(0);
  await expect(page.getByText(/trial needs no card/)).toHaveCount(0);
  await page.getByRole("button", { name: "Enter a license key" }).click();
  await expect(page.getByLabel("License key")).toBeFocused();
  expect(await order(page)).toEqual([]);
});

test("the key screen sends people to the store's email for the key", async ({ page }) => {
  // The store's page after the checkout doesn't show the key.
  await open(page, "stage=key&paid&route=paid");
  await expect(page.getByText(/^Freemius emails you a license key when/)).toBeVisible();
  await expect(page.getByText(/^In the email Freemius sends right after/)).toBeVisible();
});

test("a key is checked with Freemius, then Gmail accounts sign in the app's own way", async ({
  page,
}) => {
  await open(page, "stage=key&paid&route=paid");
  const key = page.getByLabel("License key");
  const activate = page.getByRole("button", { name: "Activate" });
  const error = page.locator("#license-key-error");

  // Each refusal says why, and leaves the field ready to correct the key.
  for (const [typed, says] of [
    ["UNKNOWN-0000", "wasn't recognized"],
    ["LIMIT-0000", "as many computers as it allows"],
    ["OFFLINE-0000", "Can’t reach Freemius right now"],
  ] as const) {
    await key.fill(typed);
    // Clicked, so focus has left the field and must come back to it.
    await activate.click();
    await expect(error).toContainText(says);
    await expect(key).toHaveAttribute("aria-invalid", "true");
    await expect(key).toBeFocused();
  }

  await key.fill("A1B2C3D4-0000-4000-8000-000000000001");
  await activate.click();
  await expect(page.getByRole("heading", { name: "You’re all set" })).toBeVisible();
  await page.getByRole("button", { name: "Add a Gmail account" }).click();
  await expect(page.getByText("What Google will show you")).toHaveCount(0);
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  // The accepted key asks for a sync first, for accounts it unpaused.
  await expect.poll(() => order(page)).toEqual(["sync_now:null", "account_add:true"]);
});

test("a paid route saved without a license comes back to the key, then goes on", async ({
  page,
}) => {
  await open(page, "stage=accounts&paid&route=paid");
  await page.getByLabel("License key").fill("A1B2C3D4-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByRole("heading", { name: "You’re all set" })).toBeVisible();
  await page.getByRole("button", { name: "Add a Gmail account" }).click();
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

test("the own route's sign-in doesn't ask for the paid client", async ({ page }) => {
  await open(page, "stage=accounts&configured=1&paid&route=own");
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect.poll(() => order(page)).toEqual(["account_add:false"]);
});

test("Back sits at the foot of the rail on both routes, and leads to the choice", async ({
  page,
}) => {
  for (const [query, heading] of [
    ["stage=google&paid&route=own", "Set up your Google Cloud project"],
    ["stage=key&paid&route=paid", "Paste your license key"],
  ] as const) {
    await open(page, query);
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    const back = page.getByRole("navigation", { name: "Setup" }).getByRole("button", {
      name: "Back",
      exact: true,
    });
    // At the foot of the rail, as Settings has its Back: below the steps,
    // and within the rail's bottom padding.
    const rail = page.getByRole("navigation", { name: "Setup" });
    const steps = await rail.locator("ol").boundingBox();
    const [box, foot] = [await back.boundingBox(), await rail.boundingBox()];
    expect(box!.y).toBeGreaterThan(steps!.y + steps!.height);
    expect(foot!.y + foot!.height - (box!.y + box!.height)).toBeLessThan(20);
    await back.click();
    await expect(page.getByText("Nothing to set up or maintain")).toBeVisible();
  }
});

test("Back waits for a sign-in still open in the browser", async ({ page }) => {
  await open(page, "stage=accounts&configured=1&paid&route=own&signIn=held");
  await page.getByRole("button", { name: "Sign in with Google" }).click();
  await expect.poll(() => order(page)).toEqual(["account_add:false"]);
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as { __releaseSignIn: () => void }).__releaseSignIn(),
  );
  // Once it went through, the route stays, even before the account is listed.
  await expect(back).toHaveCount(0);
});

test("Back goes once a key is activated", async ({ page }) => {
  await open(page, "stage=key&paid&route=paid");
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeVisible();
  await page.getByLabel("License key").fill("A1B2C3D4-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByRole("heading", { name: /all set/ })).toBeVisible();
  await expect(back).toHaveCount(0);
});

test("a checkout answered late can't take a later trial's note away", async ({ page }) => {
  await open(page, "stage=route&paid&browser=held");
  const trial = page.getByRole("button", { name: "Start free trial" });
  const release = (n: number) =>
    page.evaluate(
      (i) => (window as unknown as { __releaseBrowser: (n: number) => void }).__releaseBrowser(i),
      n,
    );
  await trial.click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await trial.click();
  await expect.poll(() => order(page)).toEqual(["license_open:checkout", "license_open:checkout"]);
  await release(1);
  await expect(page.getByRole("status")).toContainText("Finish the checkout");
  await release(0);
  // Two frames, for the first answer to land: the note stays.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await expect(page.getByRole("status")).toContainText("Finish the checkout");
});

test("the route screen opens at its top, even in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 420 });
  await open(page, "stage=route&paid");
  await expect(page.getByRole("button", { name: "Start free trial" })).toBeFocused();
  await expect(page.getByRole("heading", { name: /reach your Gmail/ })).toBeInViewport();
});

test("What’s involved brings its text into view, even in a short window", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 420 });
  await open(page, "stage=route&paid");
  // As someone would see it: the link just in view at the window's bottom
  // edge. (Playwright's click would scroll it to the middle first.)
  const involved = page.getByRole("button", { name: "What’s involved" });
  await involved.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await involved.dispatchEvent("click");
  await expect(page.getByText(/In Google Cloud’s console/)).toBeInViewport({ ratio: 1 });
});

test("without the paid option, Google Cloud has no way back", async ({ page }) => {
  await open(page, "stage=google");
  await expect(
    page.getByRole("heading", { name: "Set up your Google Cloud project" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
});
