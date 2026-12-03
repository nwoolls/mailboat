import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Images dropped or pasted into a message go in its text, where they land
 * (owner request, 2026-10-22); other files still attach. A selected image
 * has a bar under it with Gmail's three sizes and Remove.
 */

/** Makes a PNG of the given size in the page, and the transfer that carries it (and a PDF if asked). */
async function transfer(page: Page, width: number, withPdf = false, height = 40) {
  return page.evaluateHandle(
    async ({ w, h, pdf }) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#4a86e8";
      ctx.fillRect(0, 0, w, h);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!)));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "map.png", { type: "image/png" }));
      if (pdf) dt.items.add(new File(["%PDF-1.4"], "plan.pdf", { type: "application/pdf" }));
      return dt;
    },
    { w: width, h: height, pdf: withPdf },
  );
}

async function dropOn(target: Locator, page: Page, width: number, withPdf = false, height = 40) {
  const dt = await transfer(page, width, withPdf, height);
  const box = (await target.boundingBox())!;
  const at = { clientX: box.x + 10, clientY: box.y + 10 };
  await target.dispatchEvent("dragover", { dataTransfer: dt, ...at });
  await target.dispatchEvent("drop", { dataTransfer: dt, ...at });
}

test("a dropped image goes in the text at best fit, and a PDF with it attaches", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();

  // The overlay says what the drop will do.
  const dt = await transfer(page, 1200, true);
  await editor.dispatchEvent("dragover", { dataTransfer: dt });
  await expect(form.getByText("Drop to add")).toBeVisible();
  await editor.dispatchEvent("dragleave", { dataTransfer: dt });

  await dropOn(editor, page, 1200, true);
  const img = editor.locator("img[src^='data:']");
  await expect(img).toHaveAttribute("data-size", "fit");
  await expect(img).toHaveAttribute("src", /^data:image\/png;base64,/);
  // Best fit: as wide as the message, not the image's own 1200 pixels.
  const messageWidth = await editor.evaluate((el) => el.clientWidth);
  await expect(img).toHaveAttribute("width", String(messageWidth));
  const chips = form.getByRole("list", { name: "Attachments" });
  await expect(chips.getByRole("listitem")).toHaveCount(1);
  await expect(chips).toContainText("plan.pdf");
});

test("an image's size bar resizes and removes it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await dropOn(editor, page, 1200);
  const img = editor.locator("img[src^='data:']");
  await expect(img).toHaveAttribute("data-size", "fit");

  await img.click();
  const bar = page.getByRole("toolbar", { name: "Image size" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Best fit" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await bar.getByRole("button", { name: "Small" }).click();
  const messageWidth = await editor.evaluate((el) => el.clientWidth);
  await expect(img).toHaveAttribute("width", String(Math.round(messageWidth / 4)));
  await expect(bar.getByRole("button", { name: "Small" })).toHaveAttribute("aria-pressed", "true");
  // The bar follows the image at its new size (a new element on screen).
  await expect
    .poll(async () => {
      const [i, b] = [(await img.boundingBox())!, (await bar.boundingBox())!];
      return Math.round(b.y - (i.y + i.height));
    })
    .toBe(8);
  await bar.getByRole("button", { name: "Original size" }).click();
  await expect(img).toHaveAttribute("width", "1200");
  // Shown no wider than the message, whatever size it's sent at.
  expect((await img.boundingBox())!.width).toBeLessThanOrEqual(messageWidth + 1);

  // Esc leaves the image, not the message.
  await editor.press("Escape");
  await expect(bar).toBeHidden();
  await expect(form).toBeVisible();

  // Tab from the selected image moves into its bar.
  await img.click();
  await expect(bar).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(bar.getByRole("button", { name: "Small" })).toBeFocused();
  await bar.getByRole("button", { name: "Remove" }).click();
  await expect(editor.locator("img[src^='data:']")).toHaveCount(0);
});

/**
 * The bar stays inside the part of the message that scrolls: it never
 * covers the fields above it or the buttons below, and it's hidden while
 * the image is out of sight.
 */
test("an image's size bar stays inside the message as it scrolls", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  // Taller than the part of the message that scrolls, so there's no room
  // above or below it there (though there is in the window).
  await dropOn(editor, page, 200, false, 600);
  const img = editor.locator("img[src^='data:']");
  await expect(img).toHaveCount(1);
  // Lines under the image, enough to scroll it away.
  await editor.evaluate((el) => el.focus());
  await page.keyboard.press("ControlOrMeta+End");
  for (let i = 0; i < 40; i++) await page.keyboard.press("Enter");
  await img.click();
  const bar = page.getByRole("toolbar", { name: "Image size" });
  await expect(bar).toBeVisible();

  /** The box that scrolls, its edges on screen, and where the bar and image are. */
  const measure = () =>
    editor.evaluate((el) => {
      let box: HTMLElement | null = el.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      const area = box!.getBoundingClientRect();
      const sizes = document.querySelector('[role="toolbar"][aria-label="Image size"]')!;
      const onBar = sizes.getBoundingClientRect();
      const onImage = el.querySelector("img[src^='data:']")!.getBoundingClientRect();
      return {
        top: area.top,
        bottom: area.bottom,
        barTop: onBar.top,
        barBottom: onBar.bottom,
        imgTop: onImage.top,
      };
    });
  const scrollBy = (dy: number) =>
    editor.evaluate((el, d) => {
      let box: HTMLElement | null = el.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      box!.scrollTop += d;
    }, dy);

  const inside = async () => {
    const m = await measure();
    return m.barTop >= m.top && m.barBottom <= m.bottom;
  };
  // Selected with no room around it: on the image, not on the buttons below.
  await expect.poll(inside).toBe(true);

  // Scrolled so only the image's lower part shows: the bar stays inside,
  // off the fields above.
  const start = await measure();
  await scrollBy(start.imgTop - start.top + 120);
  await expect.poll(inside).toBe(true);
  await expect(bar).toBeVisible();

  // Scrolled out of sight: hidden.
  await scrollBy(2000);
  await expect(bar).toBeHidden();
});

test("a pasted image goes in the text", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.insertText("See ");
  const dt = await transfer(page, 80);
  await editor.evaluate((el, data) => {
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, dt);
  const img = editor.locator("img[src^='data:']");
  await expect(img).toHaveAttribute("alt", "map.png");
  // Smaller than the message: its own width.
  await expect(img).toHaveAttribute("width", "80");
  // After the text typed, where the cursor was.
  const order = await editor.evaluate((el) =>
    [...el.querySelector("p")!.childNodes]
      .filter((n) => !(n instanceof HTMLElement && n.matches(".ProseMirror-separator, br")))
      .map((n) => (n instanceof HTMLImageElement ? "img" : (n.textContent ?? "").trim())),
  );
  expect(order).toEqual(["See", "img"]);
});

test("pasted web content keeps out an embedded image of a type that isn't sent", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/html", '<p>Logo<img src="data:image/svg+xml;base64,PHN2Zy8+"></p>');
    data.setData("text/plain", "Logo");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(editor).toContainText("Logo");
  await expect(editor.locator("img[src^='data:']")).toHaveCount(0);
});

/** Holds every image read until `__releaseRead()` is called in the page. */
async function holdReads(page: Page) {
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL;
    const w = window as unknown as { __releaseRead?: () => void };
    FileReader.prototype.readAsDataURL = function (this: FileReader, blob: Blob) {
      new Promise<void>((resolve) => (w.__releaseRead = resolve)).then(
        () => read.call(this, blob),
        () => {},
      );
    };
  });
}

async function releaseRead(page: Page) {
  await page.evaluate(() => (window as unknown as { __releaseRead: () => void }).__releaseRead());
}

/**
 * An image is read before it goes in. Typing meanwhile mustn't move it
 * (a large photo takes a moment), and Send waits for it. The read is held
 * until the test lets it go, so the typing always comes first.
 */
test("an image keeps its place while it's read, and Send waits for it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.insertText("first");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("second");
  await holdReads(page);

  // Dropped at the end of the second line.
  const second = editor.locator("p").nth(1);
  const box = (await second.boundingBox())!;
  const dt = await transfer(page, 60);
  const at = {
    clientX: box.x + box.width - 4,
    clientY: box.y + box.height / 2,
  };
  await editor.dispatchEvent("dragover", { dataTransfer: dt, ...at });
  await editor.dispatchEvent("drop", { dataTransfer: dt, ...at });
  await page.waitForFunction(() => "__releaseRead" in window);

  // Typing at the start of the first line meanwhile (enough to carry the
  // old place into the first line if it weren't kept).
  const first = editor.locator("p").first();
  const firstBox = (await first.boundingBox())!;
  await page.mouse.click(firstBox.x + 1, firstBox.y + firstBox.height / 2);
  await page.keyboard.insertText("0123456789");
  await form.getByRole("button", { name: "Send" }).click();
  await expect(form.getByText("An image is still being added.", { exact: false })).toBeVisible();

  await releaseRead(page);
  await expect(second.locator("img[src^='data:']")).toHaveCount(1);
  await expect(first.locator("img")).toHaveCount(0);
  await expect(first).toHaveText("0123456789first");
});

test("an image read while the keyboard moved on leaves the keyboard where it is", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await holdReads(page);
  await dropOn(editor, page, 60);
  await page.waitForFunction(() => "__releaseRead" in window);
  const subject = form.getByRole("textbox", { name: "Subject" });
  await subject.click();
  await releaseRead(page);
  await expect(editor.locator("img[src^='data:']")).toHaveCount(1);
  await expect(subject).toBeFocused();
});

test("a message minimized while its image is read opens again without it, ready to send", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const form = page.getByRole("form", { name: "New message" });
  const editor = form.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await holdReads(page);
  await dropOn(editor, page, 60);
  await page.waitForFunction(() => "__releaseRead" in window);
  await page.locator('section.compose-card button[aria-label="Minimize"]').click();
  await expect(page.locator("section.compose-card")).toHaveCount(0);
  await releaseRead(page);
  await page.locator("[data-compose-tab] button").first().click();
  const restored = page.getByRole("form", { name: "New message" });
  await expect(restored.getByRole("textbox", { name: "Message" })).toBeVisible();
  await expect(restored.locator("img[src^='data:']")).toHaveCount(0);
  // Nothing left waiting: Send goes on to the next check.
  await restored.getByRole("button", { name: "Send" }).click();
  await expect(restored.getByText("Add at least one recipient.")).toBeVisible();
});
