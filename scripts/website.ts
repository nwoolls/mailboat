// Checks for the website in website/ (run by `bun run check:website`, part of
// every check). Pure functions: scripts/check-website.ts reads the files and
// passes them in, so the rules are tested in scripts/website.test.ts.
//
// What they guard: a link or picture that points at a file that isn't there,
// anything the site's Content Security Policy would block (inline scripts,
// inline styles, files from other servers), a policy loosened past the site's
// own files, and the basics a page needs (language, title, description, image
// sizes and descriptions).
import { posix } from "node:path";
import brand from "../brand.json";

/** The pages, by path inside website/ (`index.html`), with their text. */
export type Pages = Record<string, string>;

/** The style sheets, by path inside website/ (`site.css`), with their text. */
export type Sheets = Record<string, string>;

/**
 * Pages that are served at any address (the 404 page), not at their own. A
 * relative link in one would resolve against whatever address was asked for,
 * so every file it names must start with a slash.
 */
const SERVED_ANYWHERE = new Set(["404.html"]);

const EXTERNAL = /^(https?:)?\/\//i;
const OTHER_SCHEME = /^(mailto|tel):/i;

/** What a `<link rel>` fetches when the page loads; the other kinds (canonical, alternate…) are only metadata. */
const FETCHED_LINK_RELS = new Set([
  "stylesheet",
  "icon",
  "shortcut",
  "apple-touch-icon",
  "mask-icon",
  "manifest",
  "preload",
  "modulepreload",
  "prefetch",
  "preconnect",
  "dns-prefetch",
]);

/** An attribute list's names and values: double-quoted, single-quoted or bare. */
function attrs(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(
    /([a-zA-Z][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g,
  )) {
    out.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

function ids(html: string): Set<string> {
  const found = new Set<string>();
  for (const m of html.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    found.add(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return found;
}

/** Whether this HTML has a link whose text is "Security" (tags inside it ignored) and that has an address. */
function hasSecurityLink(html: string): boolean {
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    // Strip tags until nothing changes (one pass can leave a new "<tag" behind).
    let inner = m[2]!;
    for (let before = ""; before !== inner;) {
      before = inner;
      inner = inner.replace(/<[^>]*>/g, "");
    }
    const text = inner.replace(/\s+/g, " ").trim();
    const href = attrs(m[1]!).get("href")?.trim() ?? "";
    if (text === "Security" && href !== "" && href !== "#") return true;
  }
  return false;
}

/** Where a link in `from` leads: the file's path and the #fragment, if any. */
function resolve(from: string, href: string): { path: string; fragment: string } {
  // `split` always gives at least one part.
  const [target = "", fragment = ""] = href.split("#");
  const [file = ""] = target.split("?");
  if (file === "") return { path: from, fragment }; // "#features": this page
  // "/site.css" is the site's root; anything else starts from the page's folder.
  let path = file.startsWith("/")
    ? posix.normalize(file.replace(/^\/+/, ""))
    : posix.normalize(posix.join(posix.dirname(from), file));
  // A folder ("./", "/") is its index page.
  if (path === "." || path.endsWith("/")) path = posix.join(path === "." ? "" : path, "index.html");
  return { path, fragment };
}

/**
 * The What's new pages, one folder per version (`whats-new/0.7.0/`). The app
 * shows them in a frame in its own window, so they are the only pages another
 * origin may frame.
 */
export const WHATS_NEW_RULE = "/whats-new/*";

/**
 * The app's own window, the only origin allowed to frame the What's new
 * pages: `tauri://localhost` on macOS and Linux, `http(s)://tauri.localhost`
 * on Windows (src-tauri/src/navigation.rs names the same origins), and the
 * dev server a development build runs from (`devUrl` in tauri.conf.json),
 * so the sheet can be tried in `bun tauri dev`. A page on that port of
 * someone's own computer framing a public page gains nothing.
 */
export const APP_ORIGINS = [
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:1420",
];

/**
 * The site's own address, which the What's new pages' policy names beside
 * 'self' for what the page loads. The app frames them sandboxed, so their
 * origin is opaque, and WebKitGTK 2.52 (Ubuntu 26.04) then matches 'self'
 * with nothing: the page showed without its pictures and styles.
 */
export const SITE_ADDRESS = brand.website;
export const NAMES_THE_SITE = ["img-src", "font-src", "style-src"];

/**
 * A page without its comments, which aren't served as content. Strips until
 * nothing changes: one pass can leave a new "<!--" behind (<!<!-- x -->-->),
 * which a browser reads differently from this check.
 */
function withoutComments(source: string): string {
  let html = source;
  // (A do-while, not `for (…;;)`, and `\x2d\x2d` for "--" after "<!":
  // Semgrep's parser reads neither an empty update slot nor "<!--" in a
  // regular expression, and skipped code it couldn't parse.)
  let before: string;
  do {
    before = html;
    html = html.replace(/<!\x2d\x2d[\s\S]*?-->/g, "");
  } while (before !== html);
  return html;
}

/**
 * The `_headers` file's rules: each address pattern and the lines under it.
 * Blocks for the same pattern are one rule, as Cloudflare applies them, so a
 * second block can't add a second policy unnoticed.
 */
function headerRules(headers: string): { pattern: string; lines: string[] }[] {
  const rules: { pattern: string; lines: string[] }[] = [];
  let current: { pattern: string; lines: string[] } | undefined;
  for (const raw of headers.split("\n")) {
    if (/^\s*(#|$)/.test(raw)) continue;
    if (/^\S/.test(raw)) {
      const pattern = raw.trim();
      current = rules.find((r) => r.pattern === pattern);
      if (!current) rules.push((current = { pattern, lines: [] }));
    } else current?.lines.push(raw.trim());
  }
  return rules;
}

/**
 * A Content Security Policy source list may name only the site itself (or
 * nothing, or a quoted keyword). Two exceptions, both in the What's new pages'
 * policy: it may let the app's window frame them (`frame-ancestors` with
 * `APP_ORIGINS`), and name the site by its address (`SITE_ADDRESS`). A
 * narrower rule must take the broad policy off first
 * (`! Content-Security-Policy`), since Cloudflare joins two values of a
 * header with a comma, and a browser enforces both policies.
 */
function policyProblems(headers: string): string[] {
  const problems: string[] = [];
  const rules = headerRules(headers);
  let found = false;
  for (const { pattern, lines } of rules) {
    const touches = lines.filter((l) => /^(!\s+)?Content-Security-Policy\b/i.test(l));
    if (touches.length && pattern !== "/*" && pattern !== WHATS_NEW_RULE) {
      problems.push(
        `_headers: ${pattern}: only /* and ${WHATS_NEW_RULE} may set or take off the Content-Security-Policy`,
      );
    }
    if (lines.filter((l) => /^Content-Security-Policy:/i.test(l)).length > 1) {
      problems.push(`_headers: ${pattern}: more than one Content-Security-Policy`);
    }
    for (const line of lines) {
      if (!/^Content-Security-Policy:/i.test(line)) continue;
      found = true;
      const policy = line.replace(/^Content-Security-Policy:\s*/i, "");
      const say = (what: string) =>
        problems.push(`_headers: ${pattern === "/*" ? "" : `${pattern}: `}${what}`);
      if (pattern !== "/*" && !lines.some((l) => /^!\s+Content-Security-Policy\s*$/i.test(l))) {
        say(
          "sets a Content-Security-Policy without `! Content-Security-Policy` first, so it would be joined to the site's",
        );
      }
      // default-src must begin with 'self'; any extra source is reported below.
      if (!/(^|;)\s*default-src\s+'self'(\s|;|$)/.test(policy)) {
        say("the policy does not start from default-src 'self'");
      }
      const seen = new Set<string>();
      for (const directive of policy.split(";")) {
        const [raw, ...sources] = directive.trim().split(/\s+/);
        if (!raw) continue;
        const name = raw.toLowerCase();
        if (seen.has(name)) say(`${name} is given twice`);
        seen.add(name);
        for (const source of sources) {
          if (/^'unsafe-(inline|eval)'$/.test(source) || /^unsafe-(inline|eval)$/.test(source)) {
            say(`${name} allows ${source}`);
          } else if (
            pattern === WHATS_NEW_RULE &&
            ((name === "frame-ancestors" && APP_ORIGINS.includes(source)) ||
              (NAMES_THE_SITE.includes(name) && source === SITE_ADDRESS))
          ) {
            continue;
          } else if (!/^'[a-z-]+'$/.test(source) && !/^(data|blob):$/.test(source)) {
            say(`${name} allows ${source}, which is not the site's own files`);
          }
        }
      }
    }
  }
  if (!found) return ["_headers: no Content-Security-Policy"];
  // The What's new pages' policy is the site's with frame-ancestors changed
  // and the site's address added, and nothing else, so loosening one can't go
  // unnoticed in the other.
  const policyOf = (pattern: string) =>
    rules
      .find((r) => r.pattern === pattern)
      ?.lines.find((l) => /^Content-Security-Policy:/i.test(l))
      ?.replace(/^Content-Security-Policy:\s*/i, "")
      .split(";")
      .map((d) => d.trim().replace(/\s+/g, " "))
      .map((d) => d.replace(/^\S+/, (name) => name.toLowerCase()))
      .filter((d) => d && !d.startsWith("frame-ancestors"))
      .toSorted()
      .join("; ");
  const site = policyOf("/*");
  const whatsNew = policyOf(WHATS_NEW_RULE)?.replaceAll(` ${SITE_ADDRESS}`, "");
  if (whatsNew !== undefined && whatsNew !== site) {
    problems.push(
      `_headers: ${WHATS_NEW_RULE}: its Content-Security-Policy must be the site's with only frame-ancestors changed and ${SITE_ADDRESS} added`,
    );
  }
  return problems;
}

/**
 * The framing the shipped `_headers` must keep (checked on the real file, by
 * scripts/check-website.ts): every page refuses to be framed
 * (`frame-ancestors 'none'` in the site's policy), and the What's new pages
 * take that policy off and set it again with `frame-ancestors` naming exactly
 * the app's window (`APP_ORIGINS`), and with the site's address for what the
 * page loads (`NAMES_THE_SITE`). The app's sheet needs the second, and every
 * other page needs the first.
 */
export function framingProblems(headers: string): string[] {
  const problems: string[] = [];
  const rules = headerRules(headers);
  const sources = (pattern: string, wanted: string) => {
    const policy = rules
      .find((r) => r.pattern === pattern)
      ?.lines.find((l) => /^Content-Security-Policy:/i.test(l));
    const directive = policy
      ?.replace(/^Content-Security-Policy:\s*/i, "")
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .find(([name]) => name?.toLowerCase() === wanted);
    return directive?.slice(1);
  };
  const site = sources("/*", "frame-ancestors");
  if (site?.join(" ") !== "'none'") {
    problems.push("_headers: /*: the site's policy must say frame-ancestors 'none'");
  }
  const whatsNew = rules.find((r) => r.pattern === WHATS_NEW_RULE);
  if (!whatsNew) {
    problems.push(
      `_headers: no ${WHATS_NEW_RULE} rule, so the app can't show the What's new pages`,
    );
    return problems;
  }
  if (!whatsNew.lines.some((l) => /^!\s+Content-Security-Policy\s*$/i.test(l))) {
    problems.push(`_headers: ${WHATS_NEW_RULE}: it must take the site's policy off first`);
  }
  const app = sources(WHATS_NEW_RULE, "frame-ancestors");
  if (!app || app.toSorted().join(" ") !== APP_ORIGINS.toSorted().join(" ")) {
    problems.push(
      `_headers: ${WHATS_NEW_RULE}: its policy must say frame-ancestors ${APP_ORIGINS.join(" ")}`,
    );
  }
  for (const name of NAMES_THE_SITE) {
    if (!sources(WHATS_NEW_RULE, name)?.includes(SITE_ADDRESS)) {
      problems.push(
        `_headers: ${WHATS_NEW_RULE}: ${name} must name ${SITE_ADDRESS}, since 'self' matches nothing in the app's sandboxed frame on some Linux systems`,
      );
    }
  }
  return problems;
}

/** The first version with a What's new page; older ones have only their GitHub release. */
export const FIRST_WHATS_NEW = "0.7.0";

/**
 * A version's major, minor and patch, or undefined unless the whole string
 * is a version the release tooling accepts (`SEMVER` in
 * scripts/releaseFiles.ts: a pre-release part and build metadata allowed).
 */
function versionParts(version: string): [number, number, number] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Whether version a is b or later (major, minor, patch). */
function atLeast(a: number[], b: number[]): boolean {
  return a[0]! !== b[0]! ? a[0]! > b[0]! : a[1]! !== b[1]! ? a[1]! > b[1]! : a[2]! >= b[2]!;
}

/**
 * The What's new pages (`whats-new/<version>/index.html`). The version in
 * package.json, from FIRST_WHATS_NEW on, must have its page: a beta shows the
 * page of the version it leads to (`0.7.0-beta.2` shows 0.7.0's), and the
 * app opens it after an update, so the page has to be on the site before the
 * release (or beta) reaches anyone. The pages are shown in a frame in the
 * app's window, which only they allow, so a link from one to anything outside
 * `whats-new/` opens in a new window (`target="_blank"`): followed inside the
 * frame, it would show a page that refuses to be framed.
 */
export function whatsNewProblems(pages: Pages, version: string): string[] {
  const problems: string[] = [];
  for (const [page, html] of Object.entries(pages)) {
    if (!page.startsWith("whats-new/")) continue;
    const say = (what: string) => problems.push(`${page}: ${what}`);
    if (!/^whats-new\/\d+\.\d+\.\d+\/index\.html$/.test(page)) {
      say("a What's new page must be whats-new/<major>.<minor>.<patch>/index.html");
    }
    // The app's frame runs no scripts, and a video there doesn't play by
    // itself: a loop is an animated image (docs/DEVELOPMENT.md).
    if (/<video\b/i.test(withoutComments(html))) {
      say(
        "a loop on a What's new page is an animated image (WebP), not a <video>: the app shows the page without scripts, where a video doesn't play",
      );
    }
    for (const tag of withoutComments(html).matchAll(/<(?:a|area)\b([^>]*)>/gi)) {
      const a = attrs(tag[1]!);
      const href = a.get("href");
      if (href === undefined || href.startsWith("#")) continue;
      const inside =
        !EXTERNAL.test(href) &&
        !OTHER_SCHEME.test(href) &&
        resolve(page, href).path.startsWith("whats-new/");
      if (inside || OTHER_SCHEME.test(href)) continue;
      const rel = (a.get("rel") ?? "").toLowerCase().split(/\s+/);
      if (a.get("target")?.toLowerCase() !== "_blank" || !rel.includes("noopener")) {
        say(
          `the link to ${href} leaves the What's new pages, so it needs target="_blank" rel="noopener"`,
        );
      }
    }
  }
  const current = versionParts(version);
  if (!current)
    problems.push(`package.json's version ${version} isn't a version the release tooling accepts`);
  const first = versionParts(FIRST_WHATS_NEW)!;
  if (current && atLeast(current, first)) {
    const needed = `whats-new/${current.join(".")}/index.html`;
    if (!pages[needed]) {
      problems.push(
        `${needed} is missing: package.json is ${version}, and the app shows that version's What's new page`,
      );
    }
  }
  return problems;
}

/**
 * Every problem found, as one line each (empty when the site is fine).
 * `exists` says whether a file is in website/; `headers` is the `_headers`
 * file; `sheets` are the style sheets, whose url() and @import files must
 * exist too.
 */
export function checkSite(
  pages: Pages,
  exists: (path: string) => boolean,
  headers: string,
  sheets: Sheets = {},
): string[] {
  const problems: string[] = [];
  const pageIds = new Map(Object.entries(pages).map(([p, html]) => [p, ids(html)]));

  for (const [page, source] of Object.entries(pages)) {
    const say = (what: string) => problems.push(`${page}: ${what}`);
    // A comment is not served as page content.
    const html = withoutComments(source);
    if (html.includes("<!--"))
      say("a comment that is never closed, or one written so this check can't read it");

    if (!/<html[^>]*\slang\s*=\s*["']?[^\s"'>]+/i.test(html)) say("<html> has no lang");
    if (!/<title>[^<]+<\/title>/i.test(html)) say("no <title>");
    if (!/<meta\s+name\s*=\s*["']description["']\s+content\s*=\s*["'][^"']+["']/i.test(html)) {
      say("no meta description");
    }
    // Every footer carries the Security link (the address of the security policy).
    if (/class\s*=\s*["'][^"']*\bsite-footer\b/i.test(html)) {
      const footer =
        /<footer\b[^>]*class\s*=\s*["'][^"']*\bsite-footer\b[^>]*>([\s\S]*?)<\/footer>/i.exec(html);
      if (!footer) {
        say("the site-footer class is not on a <footer> element");
      } else if (!hasSecurityLink(footer[1]!)) {
        say('the footer has no "Security" link with an address');
      }
    }
    if (/<style[\s>]/i.test(html))
      say("an inline <style> block (the Content Security Policy blocks it)");
    if (/<script\b(?![^>]*\ssrc\s*=)[^>]*>/i.test(html)) {
      say("an inline <script> (the Content Security Policy blocks it)");
    }

    for (const tag of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
      const name = tag[1]!.toLowerCase();
      const a = attrs(tag[2]!);

      if (a.has("style"))
        say(`<${name}> has a style attribute (the Content Security Policy blocks it)`);
      for (const key of a.keys()) {
        if (/^on[a-z]+$/.test(key))
          say(`<${name}> has an ${key} handler (the Content Security Policy blocks it)`);
      }

      // A <base> would change where every relative address leads.
      if (name === "base")
        say("a <base> tag (it changes every relative address; the site uses none)");

      if (name === "img") {
        if (!a.has("alt")) say(`<img src="${a.get("src")}"> has no alt`);
        if (!a.has("width") || !a.has("height"))
          say(`<img src="${a.get("src")}"> has no width and height`);
      }

      if (a.has("data-zoom")) {
        for (const theme of ["dark", "light"]) {
          const file = `${a.get("data-zoom")}-${theme}.webp`;
          if (!exists(file)) say(`data-zoom picture ${file} is missing`);
        }
      }

      // Each place a tag names a file or a spot on a page.
      const links: { value: string; resource: boolean }[] = [];
      if (name === "a" && a.has("href")) links.push({ value: a.get("href")!, resource: false });
      if (name === "link" && a.has("href")) {
        const rels = (a.get("rel") ?? "").toLowerCase().split(/\s+/);
        links.push({ value: a.get("href")!, resource: rels.some((r) => FETCHED_LINK_RELS.has(r)) });
      }
      if (["use", "image"].includes(name)) {
        const value = a.get("href") ?? a.get("xlink:href");
        if (value !== undefined) links.push({ value, resource: true });
      }
      if (
        ["img", "script", "source", "video", "audio", "iframe", "frame", "embed"].includes(name) &&
        a.has("src")
      ) {
        links.push({ value: a.get("src")!, resource: true });
      }
      if (name === "object" && a.has("data")) links.push({ value: a.get("data")!, resource: true });
      // A video's still, shown until it plays (and instead of it, when it never does).
      if (name === "video" && a.has("poster"))
        links.push({ value: a.get("poster")!, resource: true });
      if (["img", "source"].includes(name) && a.has("srcset")) {
        for (const candidate of a.get("srcset")!.split(",")) {
          const url = candidate.trim().split(/\s+/)[0];
          if (url) links.push({ value: url, resource: true });
        }
      }

      for (const { value, resource } of links) {
        if (EXTERNAL.test(value)) {
          if (resource)
            say(
              `<${name}> loads ${value} from another server (the Content Security Policy blocks it)`,
            );
          continue;
        }
        if (OTHER_SCHEME.test(value)) continue;
        const { path, fragment } = resolve(page, value);
        // A page served at any address can't use a relative file name.
        if (SERVED_ANYWHERE.has(page) && !value.startsWith("#") && !value.startsWith("/")) {
          say(
            `<${name}> uses the relative address ${value}; this page is served at any address, so it must start with /`,
          );
        }
        if (value.startsWith("#") || (path === page && value.includes("#"))) {
          if (fragment && !pageIds.get(page)?.has(fragment))
            say(`link ${value} has no matching id on the page`);
          continue;
        }
        if (!exists(path)) {
          say(`<${name}> points at ${value}, which is not in website/`);
        } else if (fragment && pageIds.has(path) && !pageIds.get(path)!.has(fragment)) {
          say(`link ${value} has no matching id in ${path}`);
        }
      }
    }
  }

  for (const [sheet, css] of Object.entries(sheets)) {
    // `@import url(x)` matches both patterns: report each file once.
    const files = new Set([
      ...[...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((m) => m[1]!),
      ...[...css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)].map((m) => m[1]!),
    ]);
    for (const file of files) {
      if (EXTERNAL.test(file)) {
        problems.push(
          `${sheet}: loads ${file} from another server (the Content Security Policy blocks it)`,
        );
      } else if (!file.startsWith("data:") && !exists(resolve(sheet, file).path)) {
        problems.push(`${sheet}: ${file} is not in website/`);
      }
    }
  }

  problems.push(...policyProblems(headers));
  return problems;
}

/** Where a security contact file must be served, as RFC 9116 sets it. */
export const SECURITY_TXT_PATH = ".well-known/security.txt";

const DAY = 24 * 60 * 60 * 1000;

/** How long before its `Expires` date the file may be left (RFC 9116 advises under a year). */
const SECURITY_TXT_MAX_DAYS = 366;

/**
 * An `Expires` value as milliseconds, or undefined unless it is a real RFC 3339
 * date and time (the format RFC 9116 asks for): all the parts, seconds
 * included, a calendar date that exists (no 30 February), and an offset or Z.
 */
function parseExpires(value: string): number | undefined {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!m) return undefined;
  // Groups 1 to 6 are required by the pattern.
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  // A day that rolled over into the next month does not exist.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  if (m[9] !== undefined && (Number(m[9]) > 23 || Number(m[10]) > 59)) return undefined;
  const time = Date.parse(value.toUpperCase());
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Problems with `/.well-known/security.txt` (RFC 9116), one line each; `text`
 * is undefined when the file is missing. `Expires` must be a real date, still
 * ahead, and no more than a year away, so the file is renewed rather than
 * forgotten. `now` is a parameter so the tests can pin the date.
 */
export function securityTxtProblems(text: string | undefined, now: Date = new Date()): string[] {
  if (text === undefined) return [`${SECURITY_TXT_PATH} is missing`];
  const problems: string[] = [];
  const say = (what: string) => problems.push(`${SECURITY_TXT_PATH}: ${what}`);
  // RFC 9116: every line, the last included, ends in LF or CRLF.
  if (!text.endsWith("\n")) say("the last line has no line ending");
  const fields = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z-]+):\s*(.+?)\s*$/.exec(line);
    if (m) fields.set(m[1]!.toLowerCase(), [...(fields.get(m[1]!.toLowerCase()) ?? []), m[2]!]);
  }

  const contacts = fields.get("contact") ?? [];
  if (!contacts.some((c) => /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/i.test(c))) {
    say("no Contact that is a mailto: or https:// address");
  }

  const expires = fields.get("expires") ?? [];
  if (expires.length !== 1) {
    say("it needs exactly one Expires");
  } else if (parseExpires(expires[0]!) === undefined) {
    say(`Expires ${expires[0]} is not an RFC 3339 date and time (such as 2027-11-01T00:00:00Z)`);
  } else {
    const days = (parseExpires(expires[0]!)! - now.getTime()) / DAY;
    if (days <= 0) say(`Expires ${expires[0]} has passed: renew the file`);
    else if (days > SECURITY_TXT_MAX_DAYS) say(`Expires ${expires[0]} is more than a year away`);
  }

  if (!(fields.get("policy") ?? []).some((v) => /^https:\/\/\S+$/i.test(v))) {
    say("no Policy that is an https:// address");
  }
  if (
    !(fields.get("canonical") ?? []).some((v) =>
      /^https:\/\/\S+\/\.well-known\/security\.txt$/i.test(v),
    )
  ) {
    say("no Canonical https:// address ending in /.well-known/security.txt");
  }
  return problems;
}

/** Days left before `Expires` (undefined when there is none to read), for a warning ahead of the deadline. */
export function securityTxtDaysLeft(text: string, now: Date = new Date()): number | undefined {
  const m = /^Expires:\s*(\S+)\s*$/im.exec(text);
  const when = m ? parseExpires(m[1]!) : undefined;
  return when === undefined ? undefined : Math.floor((when - now.getTime()) / DAY);
}

/**
 * The home page's chip names the released version ("v0.2 · macOS and
 * Windows · …"), typed by hand: nothing updates it when a version is
 * released. So a stable version in package.json (what `version-packages`
 * writes in a release pull request) must match the chip's major and minor.
 * A beta (a version with a pre-release part, `0.3.0-beta.0`) is skipped:
 * the site names the stable version until it ships.
 */
export function versionChipProblems(index: string, version: string): string[] {
  const chip = /<p class="chip"[^>]*>\s*v(\d+)\.(\d+)\b/.exec(index);
  if (!chip) return ['index.html: no version chip (`<p class="chip">v0.2 · …`) found'];
  const release = /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (!release) return [];
  const [, major, minor] = release;
  return chip[1] === major && chip[2] === minor
    ? []
    : [
        `index.html: the chip says v${chip[1]}.${chip[2]} but package.json is ${version}: change it to v${major}.${minor}`,
      ];
}

/**
 * An MP4's length in seconds, from its movie header (`moov` → `mvhd`): the
 * timescale and the duration in it. Undefined when the file has no such box.
 */
export function mp4DurationSeconds(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = (at: number) => String.fromCharCode(...bytes.subarray(at + 4, at + 8));
  // The boxes from `start` to `end`: each a size, a type, then its contents.
  const find = (start: number, end: number, want: string): [number, number] | undefined => {
    let at = start;
    while (at + 8 <= end) {
      let size = view.getUint32(at);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end) return undefined;
        size = Number(view.getBigUint64(at + 8));
        header = 16;
      } else if (size === 0) {
        size = end - at;
      }
      if (size < header || at + size > end) return undefined;
      if (type(at) === want) return [at + header, at + size];
      at += size;
    }
    return undefined;
  };
  const moov = find(0, bytes.byteLength, "moov");
  if (!moov) return undefined;
  const mvhd = find(moov[0], moov[1], "mvhd");
  if (!mvhd) return undefined;
  const [at, end] = mvhd;
  const version = bytes[at];
  // After the version and flags: two dates, then the timescale and the
  // duration, 32-bit each in version 0 and 64-bit dates and duration in 1.
  const need = version === 1 ? 32 : 20;
  if (at + need > end) return undefined;
  const timescale = view.getUint32(at + (version === 1 ? 20 : 12));
  const duration = version === 1 ? Number(view.getBigUint64(at + 24)) : view.getUint32(at + 16);
  return timescale > 0 ? duration / timescale : undefined;
}

/** A link to a trailer on the website (the domain is the app's short name, from brand.json). */
const TRAILER_URL = new RegExp(
  `https://get${brand.shortName}\\.app/video/(trailer[\\w-]*\\.mp4)`,
  "g",
);

/**
 * The trailers' length is typed by hand where they're linked: the website's
 * button ("Watch the trailer 0:28") and the README's and FEATURES.md's links
 * ("28 seconds", "28-second"). Each must match the video it points at, to the
 * second, as read from the files in website/video/ (`lengths`, seconds by file
 * name). On the home page, the button's `m:ss` and the file its link opens; in
 * Markdown, each paragraph that links a trailer: every "N seconds" or
 * "N-second" in it must match each trailer it links.
 */
export function trailerLengthProblems(
  index: string,
  markdown: Record<string, string>,
  lengths: Record<string, number>,
): string[] {
  const problems: string[] = [];
  const seconds = (file: string, where: string): number | undefined => {
    const length = lengths[file];
    if (length === undefined)
      problems.push(
        `${where} links ${file}, which isn't in website/video/ (or has no readable length)`,
      );
    return length === undefined ? undefined : Math.round(length);
  };
  const button =
    /href="video\/(trailer[\w-]*\.mp4)"[\s\S]*?class="trailer-length">\s*(\d+):(\d\d)\s*</.exec(
      index,
    );
  if (button) {
    const [, file, minutes, secs] = button;
    const want = seconds(file!, "index.html");
    const said = Number(minutes) * 60 + Number(secs);
    if (want !== undefined && said !== want) {
      const right = `${Math.floor(want / 60)}:${String(want % 60).padStart(2, "0")}`;
      problems.push(
        `index.html: the trailer button says ${minutes}:${secs} but ${file} runs ${right}: change it to ${right}`,
      );
    }
  }
  for (const [name, text] of Object.entries(markdown)) {
    for (const paragraph of text.split(/\n\s*\n/)) {
      const files = [...paragraph.matchAll(TRAILER_URL)].map((m) => m[1]!);
      if (files.length === 0) continue;
      const said = [...paragraph.matchAll(/\b(\d+)[- ]seconds?\b/g)].map((m) => Number(m[1]));
      for (const file of new Set(files)) {
        const want = seconds(file, name);
        if (want === undefined) continue;
        for (const n of said) {
          if (n !== want) {
            problems.push(
              `${name}: says ${n} seconds next to ${file}, which runs ${want}: change it to ${want}`,
            );
          }
        }
      }
    }
  }
  return problems;
}
