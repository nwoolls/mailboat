import { expect, type Page, test } from "@playwright/test";

/**
 * Remote images outside the reader follow the reader's rule.
 *
 * A reply's or forward's quote is sanitized by `quote_preview` under the
 * quoted message's rule (tested in Rust:
 * `a_quote_loads_images_only_as_its_message_would`); here, the writer asks
 * for it and shows the reader's notice.
 *
 * A reopened draft's text is parsed by the editor, so its images go
 * through the editor's gate: none is fetched until Rust has sorted its
 * address and the rule allows it. These tests watch two ways an image
 * could be fetched: an address set on an image in the page (even one not
 * placed, which fetches all the same) and requests reaching the host.
 */

const DRAFT = [
  // The break has the body parsed once more on its way in (`lineBreaks.ts`).
  "<p>Thanks, I'll check.<br></p>",
  "<blockquote><p>Here's the map.</p>",
  '<p><img src="http://img.x.example/map.png" alt="Trail map" width="200" height="100"></p>',
  '<p><img src="https://t.x.example/open.gif" width="1" height="1"></p>',
  '<p><img src="http://192.168.1.2/cam.jpg" alt="Camera"></p>',
  "</blockquote>",
].join("");

type Watch = { hosts: string[] };

/** Records every remote address set on an image in the page, and every request to the made-up hosts. */
async function watchImages(page: Page): Promise<Watch> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __imageSrcs: string[] }).__imageSrcs = seen;
    const note = (el: Element, value: string) => {
      // Only the page's own document fetches; ProseMirror's and the
      // editor's detached documents don't.
      if (el.ownerDocument === document && /^\s*(https?:)?\/\//i.test(value)) seen.push(value);
    };
    const setAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (this instanceof HTMLImageElement && /^src(set)?$/i.test(name)) note(this, String(value));
      return setAttribute.call(this, name, value);
    };
    for (const prop of ["src", "srcset"] as const) {
      const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, prop)!;
      Object.defineProperty(HTMLImageElement.prototype, prop, {
        ...desc,
        set(value: string) {
          note(this as HTMLImageElement, String(value));
          desc.set!.call(this, value);
        },
      });
    }
  });
  const watch: Watch = { hosts: [] };
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route(/(img|t)\.x\.example|192\.168\./, (route) => {
    watch.hosts.push(new URL(route.request().url()).host);
    return route.fulfill({ contentType: "image/png", body: png });
  });
  return watch;
}

// (ProseMirror's own `ProseMirror-separator` images, with no address,
// sit beside inline images, so the editor's images are counted in their
// holders.)
const imageSrcs = (page: Page) =>
  page.evaluate(() => (window as unknown as { __imageSrcs: string[] }).__imageSrcs);

/** The email a reopened draft answers: its `In-Reply-To`. */
const SOURCE = "<lisbon@x.example>";

/**
 * Reopens a draft of `DRAFT` answering `source`, whose rule is `rule`.
 * One that asked about no email would be held until Show here.
 */
async function reopenDraft(
  page: Page,
  rule: unknown,
  { source = SOURCE as string | null, events = false } = {},
) {
  // `summary=live` also fakes the app's events (`window.__mailMoved`).
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${events ? "&summary=live" : ""}`);
  // The window is up (and the harness with it).
  await expect(page.getByRole("option").filter({ hasText: "Lisbon in May?" })).toBeVisible();
  await page.evaluate(
    ([html, imageRule, inReplyTo]) => {
      const w = window as unknown as {
        __draftHtml: string;
        __imageRule: unknown;
        __draftInReplyTo: unknown;
      };
      w.__draftHtml = html as string;
      w.__imageRule = imageRule;
      w.__draftInReplyTo = inReplyTo;
    },
    [DRAFT, rule, source],
  );
  await page.evaluate(() =>
    (window as unknown as { __resumeDraft: (id: number) => Promise<unknown> }).__resumeDraft(500),
  );
  return page.getByRole("textbox", { name: "Message" });
}

const maya = { email: "maya@x.example", name: "Maya Chen" };

test("a forward's quote is shown under its own message's image rule", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.evaluate((sender) => {
    const w = window as unknown as {
      __imageRule: unknown;
      __quoteImages: number;
    };
    w.__imageRule = { policy: "blockedInTrash", sender };
    w.__quoteImages = 2;
  }, maya);
  await page.getByRole("option").filter({ hasText: "Lisbon in May?" }).click({ button: "right" });
  await page
    .getByRole("menu", { name: "Conversation" })
    .getByRole("menuitem", { name: "Forward" })
    .click();
  // A forward opens its quote at once.
  await expect(page.getByTitle("Quoted message")).toBeVisible();
  const seen = await page.evaluate(() => {
    const w = window as unknown as {
      __previews?: (number | null)[];
      __replySource?: number;
    };
    return { previews: w.__previews ?? [], source: w.__replySource };
  });
  expect(seen.source).toEqual(expect.any(Number));
  expect(seen.previews).toContain(seen.source);

  // The reader's notice, about the email it sits on.
  await expect(page.getByText("2 images hidden: this email is in Trash")).toBeVisible();
  await page.getByRole("button", { name: "Load images" }).click();
  // The choice is saved for the sender, and the quote is read again under it.
  await expect(page.getByText("Images shown")).toBeVisible();
  await expect(page.getByText("2 images hidden")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Block images" })).toBeVisible();
  const choices = await page.evaluate(
    () => (window as unknown as { __senderChoices?: unknown[] }).__senderChoices,
  );
  expect(choices).toEqual([{ email: maya.email, allow: true }]);
});

test("a reopened draft fetches none of its images when the rule blocks them", async ({ page }) => {
  const watch = await watchImages(page);
  const editor = await reopenDraft(page, {
    policy: "blockedInSpam",
    sender: maya,
  });
  await expect(editor).toBeVisible();
  await expect(
    page.getByText("1 image hidden: the email you're answering is in Spam · 1 tracker removed"),
  ).toBeVisible();
  // The rule of the email the draft answers, as found when it was opened.
  const asked = await page.evaluate(
    () => (window as unknown as { __ruleAsked?: unknown[] }).__ruleAsked,
  );
  expect(new Set(asked)).toEqual(new Set([SOURCE]));
  // Spam: nothing to load them with.
  await expect(page.getByRole("button", { name: "Load images" })).toHaveCount(0);
  // A placeholder where each hidden image was; none for the tracker.
  await expect(editor.locator(".image-placeholder")).toHaveCount(2);
  await expect(editor.getByRole("img", { name: "Trail map (image not loaded)" })).toBeVisible();
  await expect(editor.getByRole("img", { name: "Camera (image not loaded)" })).toBeVisible();

  // Typing writes the message's HTML on every change; that mustn't fetch them either.
  // Into the first line's text, by a click alone: 20 ms after the editor
  // takes focus, ProseMirror puts the page's cursor back where its own
  // state has it. A key that moved the cursor before that state caught up
  // was undone on a busy machine, and the text went in where the click
  // had left it (local check, 2026-12-06).
  await editor.getByText("Thanks, I'll check.").click();
  await page.keyboard.insertText("Hello. ");
  await expect(editor).toContainText("Hello. ");
  await expect.poll(() => imageSrcs(page)).toEqual([]);
  expect(watch.hosts).toEqual([]);
  // Hidden only on screen: the draft saved (and sent) keeps every image as written.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __savedHtml?: string }).__savedHtml))
    .toContain("Hello. ");
  const html = await page.evaluate(
    () => (window as unknown as { __savedHtml: string }).__savedHtml,
  );
  for (const src of [
    "http://img.x.example/map.png",
    "https://t.x.example/open.gif",
    "http://192.168.1.2/cam.jpg",
  ])
    expect(html).toContain(` src="${src}"`);
});

test("a reopened draft shows the images its rule allows, never trackers or local ones", async ({
  page,
}) => {
  const watch = await watchImages(page);
  const editor = await reopenDraft(page, {
    policy: "loadedByDefault",
    sender: maya,
  });
  await expect(editor.locator(".message-image img")).toHaveCount(1);
  // From the address Rust gave: HTTPS, as the reader loads it.
  await expect(editor.locator(".message-image img")).toHaveAttribute(
    "src",
    "https://img.x.example/map.png",
  );
  await expect(editor.getByRole("img", { name: "Camera (image not loaded)" })).toBeVisible();
  await expect(page.getByText("Images shown · 1 tracker removed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Block images" })).toBeVisible();
  // Only that address was ever set (twice under StrictMode, which mounts
  // the editor twice).
  await expect
    .poll(async () => [...new Set(await imageSrcs(page))])
    .toEqual(["https://img.x.example/map.png"]);
  expect(watch.hosts.filter((h) => h !== "img.x.example")).toEqual([]);
});

test("a draft whose email isn't here holds its images until Show here", async ({ page }) => {
  const watch = await watchImages(page);
  // Images load for everyone otherwise: a draft that lost track of its
  // email still mustn't load them.
  const editor = await reopenDraft(
    page,
    { policy: "loadedByDefault", sender: maya },
    {
      source: null,
    },
  );
  await expect(
    page.getByText("1 image hidden until you show it · 1 tracker removed"),
  ).toBeVisible();
  expect(await imageSrcs(page)).toEqual([]);
  await page.getByRole("button", { name: "Show here" }).click();
  await expect(editor.locator(".message-image img")).toHaveAttribute(
    "src",
    "https://img.x.example/map.png",
  );
  // Nothing remembered for a sender, and no sender to block.
  await expect(page.getByText("Images shown · 1 tracker removed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Block images" })).toHaveCount(0);
  const order = await page.evaluate(() => (window as unknown as { __order?: string[] }).__order);
  expect(order ?? []).not.toContain("sender_allow_images");
  expect(watch.hosts.filter((h) => h !== "img.x.example")).toEqual([]);
});

test("a reopened draft's images can still be picked: a shown one gets its size bar, a placeholder can be deleted", async ({
  page,
}) => {
  await watchImages(page);
  const editor = await reopenDraft(page, {
    policy: "loadedByDefault",
    sender: maya,
  });
  const map = editor.locator(".message-image img");
  await expect(map).toHaveAttribute("src", "https://img.x.example/map.png");
  await map.click();
  await expect(page.getByRole("toolbar", { name: "Image size" })).toBeVisible();
  // Esc leaves the image (its bar sits over what's below).
  await page.keyboard.press("Escape");
  await expect(page.getByRole("toolbar", { name: "Image size" })).toBeHidden();

  // A placeholder is selected by a click, as an image is, and deleting it
  // takes the image out of the draft.
  const camera = editor.getByRole("img", { name: "Camera (image not loaded)" });
  await camera.click();
  await expect(editor.locator(".message-image.ProseMirror-selectednode")).toContainText("Camera");
  // No size bar for an image that isn't on screen to measure.
  await expect(page.getByRole("toolbar", { name: "Image size" })).toBeHidden();
  await page.keyboard.press("Backspace");
  await expect(camera).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __savedHtml?: string }).__savedHtml))
    .not.toContain("cam.jpg");
  const html = await page.evaluate(
    () => (window as unknown as { __savedHtml?: string }).__savedHtml,
  );
  expect(html).toContain(' src="http://img.x.example/map.png"');
});

test("what's copied from a reopened draft keeps its images' addresses, and fetches nothing", async ({
  page,
}) => {
  const watch = await watchImages(page);
  const editor = await reopenDraft(page, { policy: "blockedInSpam", sender: maya });
  await expect(editor.locator(".image-placeholder")).toHaveCount(2);
  await editor.click();
  await page.keyboard.press("Meta+A");
  // A copy as the browser sends it: ProseMirror writes the selection to it.
  const html = await editor.evaluate((el) => {
    const event = new ClipboardEvent("copy", {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(event);
    return event.clipboardData?.getData("text/html") ?? "";
  });
  // Pasted elsewhere, the images are images again.
  for (const src of [
    "http://img.x.example/map.png",
    "https://t.x.example/open.gif",
    "http://192.168.1.2/cam.jpg",
  ])
    expect(html).toContain(` src="${src}"`);
  expect(html).not.toContain("data-image-src");
  expect(await imageSrcs(page)).toEqual([]);
  expect(watch.hosts).toEqual([]);
});

test("a selected image hidden by a new rule loses its size bar", async ({ page }) => {
  await watchImages(page);
  const editor = await reopenDraft(
    page,
    { policy: "loadedByDefault", sender: maya },
    { events: true },
  );
  const map = editor.locator(".message-image img");
  await expect(map).toHaveAttribute("src", "https://img.x.example/map.png");
  await map.click();
  const sizes = page.getByRole("toolbar", { name: "Image size" });
  await expect(sizes).toBeVisible();
  // The email moves to Spam elsewhere while the image stays selected:
  // nothing changes in the editor.
  await page.evaluate(async () => {
    const w = window as unknown as { __imageRule: unknown; __mailMoved: () => Promise<void> };
    w.__imageRule = { policy: "blockedInSpam", sender: { email: "maya@x.example", name: null } };
    await w.__mailMoved();
  });
  await expect(editor.getByRole("img", { name: "Trail map (image not loaded)" })).toBeVisible();
  await expect(sizes).toBeHidden();
});
