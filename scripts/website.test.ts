import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import brand from "../brand.json";
import {
  APP_ORIGINS,
  checkSite,
  framingProblems,
  securityTxtDaysLeft,
  securityTxtProblems,
  mp4DurationSeconds,
  NAMES_THE_SITE,
  type Pages,
  SITE_ADDRESS,
  trailerLengthProblems,
  versionChipProblems,
  whatsNewProblems,
} from "./website";

const HEAD = `<!doctype html><html lang="en"><head><title>T</title>
<meta name="description" content="D" /><link rel="stylesheet" href="site.css" />
<script src="site.js" defer></script></head>`;

const page = (body: string) => `${HEAD}<body>${body}</body></html>`;
// The same page for a folder or for the 404 page: its files are root-absolute.
const ROOT_HEAD = HEAD.replace('href="site.css"', 'href="/site.css"').replace(
  'src="site.js"',
  'src="/site.js"',
);
const rootPage = (body: string) => `${ROOT_HEAD}<body>${body}</body></html>`;

const FILES = new Set([
  "index.html",
  "privacy.html",
  "site.css",
  "site.js",
  "images/a-dark.webp",
  "images/a-light.webp",
]);
const exists = (p: string) => FILES.has(p);
const CSP = "/*\n  Content-Security-Policy: default-src 'self'; img-src 'self' data:\n";

const good: Pages = {
  "index.html": page(
    `<section id="features"><a href="privacy.html">P</a> <a href="https://example.com/x">E</a>
     <a href="#features">F</a>
     <svg><use href="#i-x" /></svg><svg><symbol id="i-x"></symbol></svg>
     <img src="images/a-light.webp" data-zoom="images/a" width="8" height="4" alt="A" /></section>`,
  ),
  "privacy.html": page(`<a href="./#features">Features</a> <a href="./">Home</a>`),
};

describe("checkSite", () => {
  it("accepts a sound site", () => {
    expect(checkSite(good, exists, CSP)).toEqual([]);
  });

  it("finds a link to a page that is not there", () => {
    const pages = { ...good, "index.html": page(`<a href="nope.html">x</a><i id="features"></i>`) };
    expect(checkSite(pages, exists, CSP)).toEqual([
      expect.stringContaining("nope.html, which is not in website/"),
    ]);
  });

  it("finds a link to a spot that does not exist, on this page and on another", () => {
    const pages = {
      "index.html": page(`<a href="#missing">x</a>`),
      "privacy.html": page(`<a href="./#nowhere">x</a><section id="features"></section>`),
    };
    const out = checkSite(pages, exists, CSP);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("#missing");
    expect(out[1]).toContain("./#nowhere");
  });

  it("finds a missing picture, srcset file and zoom picture", () => {
    const pages = {
      ...good,
      "index.html": page(
        `<img src="images/b.webp" srcset="images/c.webp 2x" data-zoom="images/z" width="1" height="1" alt="" />`,
      ),
    };
    const out = checkSite(pages, exists, CSP).join("\n");
    expect(out).toContain("images/b.webp");
    expect(out).toContain("images/c.webp");
    expect(out).toContain("images/z-dark.webp is missing");
    expect(out).toContain("images/z-light.webp is missing");
  });

  it("finds what the Content Security Policy would block", () => {
    const pages = {
      ...good,
      "index.html": `${HEAD.replace("</head>", "<style>a{}</style><script>1</script></head>")}<body>
        <p style="color:red" onclick="x()">x</p>
        <img src="https://cdn.example/x.png" width="1" height="1" alt="" />
        <link rel="stylesheet" href="https://fonts.example/css" /></body></html>`,
    };
    const out = checkSite(pages, exists, CSP).join("\n");
    expect(out).toContain("inline <style>");
    expect(out).toContain("inline <script>");
    expect(out).toContain("style attribute");
    expect(out).toContain("onclick handler");
    expect(out).toContain("https://cdn.example/x.png from another server");
    expect(out).toContain("https://fonts.example/css from another server");
  });

  it("allows links to other sites, but not files from them", () => {
    const pages = {
      ...good,
      "index.html": page(
        `<a href="https://example.com">x</a><a href="mailto:a@x.example">m</a><i id="features"></i>`,
      ),
    };
    expect(checkSite(pages, exists, CSP)).toEqual([]);
  });

  it("wants the basics on every page", () => {
    const pages = {
      "index.html": `<html><head></head><body><img src="site.css" /></body></html>`,
    };
    const out = checkSite(pages, exists, CSP).join("\n");
    expect(out).toContain("no lang");
    expect(out).toContain("no <title>");
    expect(out).toContain("no meta description");
    expect(out).toContain("has no alt");
    expect(out).toContain("no width and height");
  });

  it("refuses a comment it can't read the way a browser does", () => {
    const body = (text: string) =>
      checkSite({ ...good, "index.html": good["index.html"] + text }, exists, CSP);
    // stripping once would leave <!--> behind, hiding what follows from this check
    expect(body(`<!<!-- x -->--><a href="missing.html">x</a>`)).toEqual(
      expect.arrayContaining([expect.stringContaining("a comment that is never closed")]),
    );
    expect(body(`<!-- never closed <a href="missing.html">x</a>`)).toEqual(
      expect.arrayContaining([expect.stringContaining("a comment that is never closed")]),
    );
    // ordinary comments, several in a row or around real links, are fine
    expect(body(`<!-- a --><!-- b --><p>ok</p><!-- <a href="gone.html"> -->`)).toEqual([]);
  });

  it("ignores what is inside a comment", () => {
    const pages = {
      ...good,
      "index.html": good["index.html"] + `<!-- <a href="gone.html">x</a> <p style="a:b"> -->`,
    };
    expect(checkSite(pages, exists, CSP)).toEqual([]);
  });

  it("checks the files and servers a style sheet names", () => {
    const css = `@font-face { src: url("fonts/gone.woff2") } a { background: url(https://cdn.example/x.png) } b { background: url(data:image/png;base64,AA) }`;
    const out = checkSite(good, exists, CSP, { "site.css": css });
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("fonts/gone.woff2 is not in website/");
    expect(out[1]).toContain("https://cdn.example/x.png from another server");
    expect(
      checkSite(good, exists, CSP, { "site.css": `@font-face { src: url("site.js") }` }),
    ).toEqual([]);
    expect(
      checkSite(good, exists, CSP, { "site.css": `@import "https://cdn.example/x.css";` }),
    ).toEqual([expect.stringContaining("https://cdn.example/x.css from another server")]);
    expect(checkSite(good, exists, CSP, { "site.css": `@import url(gone.css);` })).toEqual([
      expect.stringContaining("gone.css is not in website/"),
    ]);
  });

  it("reads single-quoted and unquoted attributes too", () => {
    const bad = (body: string) =>
      checkSite({ ...good, "index.html": page(body + `<i id="features"></i>`) }, exists, CSP);
    expect(bad(`<a href='missing.html'>x</a>`)).toEqual([expect.stringContaining("missing.html")]);
    expect(bad(`<a href=missing.html>x</a>`)).toEqual([expect.stringContaining("missing.html")]);
    expect(bad(`<script src='https://evil.example/x.js'></script>`)).toEqual([
      expect.stringContaining("https://evil.example/x.js from another server"),
    ]);
    expect(bad(`<p style='a:b'>x</p>`)).toEqual([expect.stringContaining("style attribute")]);
    expect(bad(`<a href='privacy.html' id=x>fine</a><a href=#x>fine</a>`)).toEqual([]);
    // an id written with single quotes, bare, or in capitals is still an id
    expect(bad(`<i id='a'></i><i ID=b></i><a href="#a">x</a><a href="#b">y</a>`)).toEqual([]);
  });

  it("treats link tags by what they fetch: a stylesheet is a resource, a canonical address is not", () => {
    const body = (tag: string) =>
      checkSite({ ...good, "index.html": page(tag + `<i id="features"></i>`) }, exists, CSP);
    expect(body(`<link rel="canonical" href="https://example.com/">`)).toEqual([]);
    expect(body(`<link rel="alternate" hreflang="fr" href="https://example.com/fr">`)).toEqual([]);
    expect(body(`<link rel="stylesheet" href="https://cdn.example/x.css">`)).toEqual([
      expect.stringContaining("from another server"),
    ]);
    expect(body(`<link rel="preload" as="font" href="gone.woff2">`)).toEqual([
      expect.stringContaining("gone.woff2"),
    ]);
    expect(body(`<link rel="icon" href="https://cdn.example/i.png">`)).toEqual([
      expect.stringContaining("from another server"),
    ]);
  });

  it("checks SVG use through xlink:href, and image, video, audio, iframe, embed and object", () => {
    const body = (tag: string) =>
      checkSite({ ...good, "index.html": page(tag + `<i id="features"></i>`) }, exists, CSP);
    expect(body(`<svg><use xlink:href="#nowhere" /></svg>`)).toEqual([
      expect.stringContaining("#nowhere"),
    ]);
    expect(body(`<svg><use xlink:href="https://cdn.example/s.svg#a" /></svg>`)).toEqual([
      expect.stringContaining("from another server"),
    ]);
    for (const tag of [
      `<svg><image href="gone.png" /></svg>`,
      `<video src="gone.mp4"></video>`,
      `<video poster="gone.webp"></video>`,
      `<audio src="gone.mp3"></audio>`,
      `<iframe src="gone.html"></iframe>`,
      `<embed src="gone.swf">`,
      `<object data="gone.pdf"></object>`,
    ]) {
      expect(body(tag), tag).toEqual([expect.stringContaining("which is not in website/")]);
    }
    expect(body(`<iframe src="https://evil.example/x"></iframe>`)).toEqual([
      expect.stringContaining("from another server"),
    ]);
    expect(body(`<video poster="https://cdn.example/still.webp"></video>`)).toEqual([
      expect.stringContaining("from another server"),
    ]);
    expect(body(`<picture><source srcset="gone.webp 1x"></picture>`)).toEqual([
      expect.stringContaining("gone.webp"),
    ]);
  });

  it("refuses a base tag", () => {
    const out = checkSite(
      { ...good, "index.html": page(`<base href="https://evil.example/"><i id="features"></i>`) },
      exists,
      CSP,
    );
    expect(out).toEqual([expect.stringContaining("<base>")]);
  });

  it("resolves a root-absolute address from the site's root, even from a folder", () => {
    const files = new Set([...FILES, "blog/index.html", "blog/post.html"]);
    const has = (p: string) => files.has(p);
    const pages = {
      ...good,
      "blog/index.html": rootPage(
        `<a href="/site.css">a</a><a href="/privacy.html">b</a><a href="/">c</a><a href="post.html">d</a><a href="/blog/">e</a>`,
      ),
    };
    expect(checkSite(pages, has, CSP)).toEqual([]);
    const missing = { ...pages, "blog/index.html": rootPage(`<a href="/gone.css">a</a>`) };
    expect(checkSite(missing, has, CSP)).toEqual([
      expect.stringContaining("/gone.css, which is not in website/"),
    ]);
  });

  it("requires a page served at any address (404.html) to use root-absolute file addresses", () => {
    const four = (body: string) => checkSite({ ...good, "404.html": rootPage(body) }, exists, CSP);
    expect(
      four(
        `<a href="/privacy.html">a</a><a href="/">b</a><a href="#main">c</a><a href="https://example.com">d</a>`,
      ),
    ).toEqual([
      expect.stringContaining("#main"), // no such id on this page
    ]);
    expect(four(`<a href="/privacy.html">a</a><a href="/#features">b</a>`)).toEqual([]);
    expect(four(`<a href="privacy.html">a</a>`)).toEqual([
      expect.stringContaining("must start with /"),
    ]);
    expect(four(`<link rel="stylesheet" href="site.css">`)).toEqual([
      expect.stringContaining("must start with /"),
    ]);
    // an ordinary page may use relative addresses
    expect(checkSite(good, exists, CSP)).toEqual([]);
  });

  it("checks the headers file", () => {
    const csp = (policy: string) => `/*\n  Content-Security-Policy: ${policy}\n`;
    expect(checkSite(good, exists, "")).toContain("_headers: no Content-Security-Policy");
    expect(checkSite(good, exists, csp("script-src 'self'"))).toEqual([
      expect.stringContaining("default-src 'self'"),
    ]);
    expect(checkSite(good, exists, csp("default-src 'self'; style-src 'unsafe-inline'"))).toEqual([
      expect.stringContaining("style-src allows 'unsafe-inline'"),
    ]);
    expect(
      checkSite(good, exists, csp("default-src 'self'; script-src 'self' 'unsafe-eval'")),
    ).toEqual([expect.stringContaining("script-src allows 'unsafe-eval'")]);
    // a policy widened past the site's own files
    expect(checkSite(good, exists, csp("default-src 'self' https://evil.example"))).toEqual([
      expect.stringContaining("allows https://evil.example"),
    ]);
    expect(
      checkSite(good, exists, csp("default-src 'self'; script-src https://evil.example")),
    ).toEqual([expect.stringContaining("script-src allows https://evil.example")]);
    expect(checkSite(good, exists, csp("default-src 'self'; img-src *"))).toEqual([
      expect.stringContaining("img-src allows *"),
    ]);
    // the site's real shape is fine
    expect(
      checkSite(
        good,
        exists,
        csp(
          "default-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ),
      ),
    ).toEqual([]);
  });
});

describe("the What's new pages' headers", () => {
  const SITE = "default-src 'self'; img-src 'self'; connect-src 'none'; frame-ancestors 'none'";
  const APP =
    "tauri://localhost http://tauri.localhost https://tauri.localhost http://localhost:1420";
  const headers = (whatsNew: string, detach = true) =>
    `/*\n  Content-Security-Policy: ${SITE}\n\n/whats-new/*\n${detach ? "  ! Content-Security-Policy\n" : ""}  Content-Security-Policy: ${whatsNew}\n`;
  const sameBut = (ancestors: string) =>
    SITE.replace("frame-ancestors 'none'", `frame-ancestors ${ancestors}`);

  it("lets the app's window frame them, and only them", () => {
    expect(checkSite(good, exists, headers(sameBut(APP)))).toEqual([]);
    // the site's own pages can't name the app
    expect(
      checkSite(good, exists, `/*\n  Content-Security-Policy: ${sameBut("tauri://localhost")}\n`),
    ).toEqual([expect.stringContaining("frame-ancestors allows tauri://localhost")]);
  });

  it("refuses any other origin, and any other directive naming the app", () => {
    expect(
      checkSite(good, exists, headers(sameBut("tauri://localhost https://evil.example"))),
    ).toEqual([
      expect.stringContaining("/whats-new/*: frame-ancestors allows https://evil.example"),
    ]);
    expect(
      checkSite(
        good,
        exists,
        headers(sameBut(APP).replace("connect-src 'none'", "connect-src tauri://localhost")),
      ),
    ).toEqual(
      expect.arrayContaining([expect.stringContaining("connect-src allows tauri://localhost")]),
    );
  });

  it("wants the site's policy taken off first, since Cloudflare would join the two", () => {
    expect(checkSite(good, exists, headers(sameBut(APP), false))).toEqual([
      expect.stringContaining("without `! Content-Security-Policy` first"),
    ]);
  });

  it("lets no other rule set or take off the policy", () => {
    const other = (lines: string) => `/*\n  Content-Security-Policy: ${SITE}\n\n/privacy\n${lines}`;
    expect(checkSite(good, exists, other("  ! Content-Security-Policy\n"))).toEqual([
      expect.stringContaining("/privacy: only /* and /whats-new/*"),
    ]);
    expect(
      checkSite(
        good,
        exists,
        other(`  ! Content-Security-Policy\n  Content-Security-Policy: ${SITE}\n`),
      ),
    ).toEqual([expect.stringContaining("/privacy: only /* and /whats-new/*")]);
  });

  it("refuses a directive given twice, or two policies in one rule", () => {
    expect(checkSite(good, exists, headers(`${sameBut(APP)}; img-src 'self'`))).toEqual(
      expect.arrayContaining([expect.stringContaining("img-src is given twice")]),
    );
    expect(
      checkSite(
        good,
        exists,
        `/*\n  Content-Security-Policy: ${SITE}\n  Content-Security-Policy: ${SITE}\n`,
      ),
    ).toEqual([expect.stringContaining("more than one Content-Security-Policy")]);
  });

  it("reads repeated blocks for one address as one rule", () => {
    const twice = `${headers(sameBut(APP))}\n${headers(sameBut(APP)).replace(/^\/\*[\s\S]*?\n\n/, "")}`;
    expect(checkSite(good, exists, twice)).toEqual(
      expect.arrayContaining([expect.stringContaining("/whats-new/*: more than one")]),
    );
    expect(
      checkSite(
        good,
        exists,
        `/*\n  Content-Security-Policy: ${SITE}\n\n/*\n  Content-Security-Policy: ${SITE}\n`,
      ),
    ).toEqual([expect.stringContaining("more than one Content-Security-Policy")]);
  });

  it("reads directive names without case", () => {
    const upper = (p: string) => p.replace("frame-ancestors", "Frame-Ancestors");
    expect(
      checkSite(
        good,
        exists,
        `/*\n  Content-Security-Policy: ${upper(SITE)}\n\n/whats-new/*\n  ! Content-Security-Policy\n  Content-Security-Policy: ${upper(sameBut(APP))}\n`,
      ),
    ).toEqual([]);
  });

  it("compares the two policies whatever the order of their directives", () => {
    const reordered = sameBut(APP).split("; ").toReversed().join("; ");
    expect(checkSite(good, exists, headers(reordered))).toEqual([]);
  });

  it("wants the same policy as the site's but for frame-ancestors", () => {
    expect(
      checkSite(
        good,
        exists,
        headers(sameBut(APP).replace("img-src 'self'", "img-src 'self' data:")),
      ),
    ).toEqual([expect.stringContaining("only frame-ancestors changed")]);
  });

  it("may name the site by its address where the page loads files, and nowhere else", () => {
    const named = (directive: string) =>
      headers(sameBut(APP).replace(`${directive} 'self'`, `${directive} 'self' ${SITE_ADDRESS}`));
    expect(checkSite(good, exists, named("img-src"))).toEqual([]);
    expect(checkSite(good, exists, named("default-src"))).toEqual([
      expect.stringContaining(`default-src allows ${SITE_ADDRESS}`),
    ]);
    // the site's own policy says 'self'
    expect(
      checkSite(
        good,
        exists,
        `/*\n  Content-Security-Policy: ${SITE.replace("img-src 'self'", `img-src 'self' ${SITE_ADDRESS}`)}\n`,
      ),
    ).toEqual([expect.stringContaining(`img-src allows ${SITE_ADDRESS}`)]);
  });
});

describe("framingProblems", () => {
  it("lets the development build frame the pages, from the dev server Tauri runs", () => {
    const conf = JSON.parse(
      readFileSync(resolve(__dirname, "../src-tauri/tauri.conf.json"), "utf8"),
    ) as { build: { devUrl: string } };
    expect(APP_ORIGINS).toContain(new URL(conf.build.devUrl).origin);
  });

  const SITE = "default-src 'self'; frame-ancestors 'none'";
  const APP =
    "tauri://localhost http://tauri.localhost https://tauri.localhost http://localhost:1420";
  const rule = (lines: string) =>
    `/*\n  Content-Security-Policy: ${SITE}\n\n/whats-new/*\n${lines}`;
  const LOADS = NAMES_THE_SITE.map((name) => `${name} 'self' ${SITE_ADDRESS}`).join("; ");
  const full = rule(
    `  ! Content-Security-Policy\n  Content-Security-Policy: default-src 'self'; ${LOADS}; frame-ancestors ${APP}\n`,
  );

  it("passes the shipped headers file", () => {
    const shipped = readFileSync(resolve(__dirname, "../website/_headers"), "utf8");
    expect(framingProblems(shipped)).toEqual([]);
    expect(checkSite(good, exists, shipped)).toEqual([]);
  });

  it("passes the What's new rule with the app's origins in any order", () => {
    expect(framingProblems(full)).toEqual([]);
    expect(framingProblems(full.replace(APP, APP.split(" ").toReversed().join(" ")))).toEqual([]);
  });

  it("wants the site's pages to refuse framing", () => {
    expect(
      framingProblems(full.replace("frame-ancestors 'none'", "frame-ancestors 'self'")),
    ).toEqual([expect.stringContaining("frame-ancestors 'none'")]);
    expect(framingProblems(full.replace("; frame-ancestors 'none'", ""))).toEqual([
      expect.stringContaining("frame-ancestors 'none'"),
    ]);
  });

  it("wants the What's new rule, its detach, and exactly the app's origins", () => {
    expect(framingProblems(`/*\n  Content-Security-Policy: ${SITE}\n`)).toEqual([
      expect.stringContaining("no /whats-new/* rule"),
    ]);
    // detach only: no policy, so nothing names the app
    expect(framingProblems(rule("  ! Content-Security-Policy\n"))).toContainEqual(
      expect.stringContaining(`frame-ancestors ${APP}`),
    );
    expect(framingProblems(full.replace("  ! Content-Security-Policy\n", ""))).toEqual([
      expect.stringContaining("take the site's policy off first"),
    ]);
    expect(framingProblems(full.replace(` https://tauri.localhost`, ""))).toEqual([
      expect.stringContaining("frame-ancestors"),
    ]);
    expect(framingProblems(full.replace(APP, "'self'"))).toEqual([
      expect.stringContaining("frame-ancestors"),
    ]);
  });

  it.each(NAMES_THE_SITE)("wants %s to name the site for the app's sandboxed frame", (name) => {
    expect(
      framingProblems(full.replace(`${name} 'self' ${SITE_ADDRESS}`, `${name} 'self'`)),
    ).toEqual([expect.stringContaining(`${name} must name ${SITE_ADDRESS}`)]);
  });
});

describe("whatsNewProblems", () => {
  it("wants loops as animated images, since the app's frame runs no scripts", () => {
    const pages = {
      "whats-new/0.7.0/index.html": page('<img src="loop.webp" alt="A loop" />'),
    };
    expect(whatsNewProblems(pages, "0.7.0")).toEqual([]);
    const withVideo = {
      "whats-new/0.7.0/index.html": page(
        '<VIDEO src="/video/loop.mp4" autoplay muted loop></VIDEO>',
      ),
    };
    expect(whatsNewProblems(withVideo, "0.7.0")).toEqual([
      "whats-new/0.7.0/index.html: a loop on a What's new page is an animated image (WebP), not a <video>: the app shows the page without scripts, where a video doesn't play",
    ]);
  });

  const whatsNew = (body: string) => page(body);

  it("wants a page for the app's version, from the first version with one", () => {
    expect(whatsNewProblems({}, "0.6.0")).toEqual([]);
    expect(whatsNewProblems({}, "0.7.0")).toEqual([
      expect.stringContaining("whats-new/0.7.0/index.html is missing"),
    ]);
    expect(whatsNewProblems({}, "0.10.0")).toEqual([
      expect.stringContaining("whats-new/0.10.0/index.html is missing"),
    ]);
    expect(whatsNewProblems({}, "1.0.0")).toEqual([expect.stringContaining("1.0.0")]);
    expect(whatsNewProblems({ "whats-new/0.7.0/index.html": whatsNew("") }, "0.7.0")).toEqual([]);
  });

  it("wants a beta's page to be the version it leads to", () => {
    expect(whatsNewProblems({}, "0.7.0-beta.1")).toEqual([
      expect.stringContaining("whats-new/0.7.0/index.html is missing"),
    ]);
    expect(
      whatsNewProblems({ "whats-new/0.7.0/index.html": whatsNew("") }, "0.7.0-beta.3"),
    ).toEqual([]);
  });

  it("refuses a version the release tooling wouldn't accept", () => {
    const page07 = { "whats-new/0.7.0/index.html": whatsNew("") };
    expect(whatsNewProblems(page07, "0.7.0oops")).toEqual([
      expect.stringContaining("isn't a version"),
    ]);
    expect(whatsNewProblems(page07, "v0.7.0")).toEqual([
      expect.stringContaining("isn't a version"),
    ]);
    expect(whatsNewProblems(page07, "0.7.0-beta.1+build.5")).toEqual([]);
  });

  it("wants a page per version folder", () => {
    expect(whatsNewProblems({ "whats-new/0.7.html": whatsNew("") }, "0.6.0")).toEqual([
      expect.stringContaining("whats-new/<major>.<minor>.<patch>/index.html"),
    ]);
  });

  it("opens links that leave the What's new pages in a new window", () => {
    const one = (link: string) =>
      whatsNewProblems({ "whats-new/0.7.0/index.html": whatsNew(link) }, "0.6.0");
    expect(one(`<a href="../0.6.1/">earlier</a><a href="#x">here</a>`)).toEqual([]);
    expect(one(`<a href="mailto:a@example.com">mail</a>`)).toEqual([]);
    expect(one(`<a href="../../privacy.html" target="_blank" rel="noopener">p</a>`)).toEqual([]);
    expect(one(`<a href="../../privacy.html">p</a>`)).toEqual([
      expect.stringContaining('needs target="_blank" rel="noopener"'),
    ]);
    expect(one(`<a href="https://example.com/" target="_blank">e</a>`)).toEqual([
      expect.stringContaining("https://example.com/"),
    ]);
    expect(one(`<a href="/">home</a>`)).toHaveLength(1);
    // rel and target are tokens, compared without case
    expect(one(`<a href="/" target="_blank" rel="noopener-extra">h</a>`)).toHaveLength(1);
    expect(one(`<a href="/" target="_BLANK" rel="NoOpener noreferrer">h</a>`)).toEqual([]);
    // an image map's link is a link too
    expect(one(`<area href="../../privacy.html" alt="Privacy">`)).toHaveLength(1);
    // a link inside a comment isn't on the page
    expect(one(`<!-- <a href="/">home</a> -->`)).toEqual([]);
  });
});

describe("the footer's Security link", () => {
  const footer = (links: string) =>
    page(
      `<footer class="site-footer"><nav>${links}<a href="privacy.html">Privacy</a></nav></footer>`,
    );

  it("is required wherever a page has the site footer", () => {
    const without = { ...good, "privacy.html": footer("") };
    expect(checkSite(without, exists, CSP)).toEqual([
      'privacy.html: the footer has no "Security" link with an address',
    ]);
  });

  it("is not satisfied by a Security link outside the footer", () => {
    const elsewhere = {
      ...good,
      "privacy.html": page(`<a href="https://example.com/policy">Security</a>${footer("")}`),
    };
    expect(checkSite(elsewhere, exists, CSP)).toEqual([
      'privacy.html: the footer has no "Security" link with an address',
    ]);
  });

  it("needs the link to have an address", () => {
    for (const link of ["<a>Security</a>", '<a href="">Security</a>', '<a href="#">Security</a>']) {
      expect(checkSite({ ...good, "privacy.html": footer(link) }, exists, CSP), link).toEqual([
        'privacy.html: the footer has no "Security" link with an address',
      ]);
    }
  });

  it("reads the link's text through tags inside it, and refuses longer text", () => {
    const nested = footer('<a href="https://example.com/policy"><strong>Security</strong></a>');
    expect(checkSite({ ...good, "privacy.html": nested }, exists, CSP)).toEqual([]);
    const longer = footer('<a href="https://example.com/policy">Security policy</a>');
    expect(checkSite({ ...good, "privacy.html": longer }, exists, CSP)).toEqual([
      'privacy.html: the footer has no "Security" link with an address',
    ]);
  });

  it("wants the footer class on a <footer> element", () => {
    const div = page('<div class="site-footer"><a href="https://example.com/p">Security</a></div>');
    expect(checkSite({ ...good, "privacy.html": div }, exists, CSP)).toEqual([
      "privacy.html: the site-footer class is not on a <footer> element",
    ]);
  });

  it("reads a closing tag the formatter split over two lines", () => {
    const split = footer('<a\n  href="https://example.com/policy"\n  >Security</a\n>');
    expect(checkSite({ ...good, "privacy.html": split }, exists, CSP)).toEqual([]);
  });

  it("is satisfied by a link with that text", () => {
    const withLink = {
      ...good,
      "privacy.html": footer('<a href="https://example.com/policy">Security</a>'),
    };
    expect(checkSite(withLink, exists, CSP)).toEqual([]);
  });

  it("does not ask a page without the footer (the test pages) for one", () => {
    expect(checkSite(good, exists, CSP)).toEqual([]);
  });
});

describe("securityTxtProblems", () => {
  const NOW = new Date("2026-11-07T12:00:00Z");
  const file = (expires = "2027-11-01T00:00:00.000Z") =>
    [
      "Contact: mailto:security@x.example",
      "Contact: https://x.example/advisories/new",
      `Expires: ${expires}`,
      "Preferred-Languages: en",
      "Canonical: https://x.example/.well-known/security.txt",
      "Policy: https://x.example/SECURITY.md",
      "",
    ].join("\n");

  it("accepts a complete file", () => {
    expect(securityTxtProblems(file(), NOW)).toEqual([]);
  });

  it("requires the file", () => {
    expect(securityTxtProblems(undefined, NOW)).toEqual([".well-known/security.txt is missing"]);
  });

  it("requires a contact, a policy and a canonical address", () => {
    const text = "Expires: 2027-01-01T00:00:00Z\nContact: tel:555-0100\nPolicy: http://x.example\n";
    expect(securityTxtProblems(text, NOW)).toEqual([
      expect.stringContaining("no Contact"),
      expect.stringContaining("no Policy"),
      expect.stringContaining("no Canonical"),
    ]);
  });

  it("requires exactly one Expires, and a real date", () => {
    expect(securityTxtProblems(file().replace(/Expires:.*\n/, ""), NOW)).toEqual([
      expect.stringContaining("exactly one Expires"),
    ]);
    expect(securityTxtProblems(`${file()}Expires: 2027-02-01T00:00:00Z\n`, NOW)).toEqual([
      expect.stringContaining("exactly one Expires"),
    ]);
    expect(securityTxtProblems(file("next year"), NOW)).toEqual([
      expect.stringContaining("not an RFC 3339"),
    ]);
  });

  it("refuses a date that does not exist, or lacks seconds, and accepts a leap day and lowercase t and z", () => {
    for (const bad of [
      "2027-13-45T00:00:00Z",
      "2027-02-30T00:00:00Z",
      "2027-04-31T00:00:00Z",
      "2027-02-29T00:00:00Z", // 2027 is not a leap year
      "2027-02-28T00:00Z", // RFC 3339 needs the seconds
      "2027-02-28T24:00:00Z",
      "2027-02-28T00:00:00+24:00",
    ]) {
      expect(securityTxtProblems(file(bad), NOW), bad).toEqual([
        expect.stringContaining("not an RFC 3339"),
      ]);
    }
    const leap = new Date("2028-01-15T00:00:00Z");
    expect(securityTxtProblems(file("2028-02-29T00:00:00Z"), leap)).toEqual([]);
    expect(securityTxtProblems(file("2027-02-28t00:00:00z"), NOW)).toEqual([]);
    expect(securityTxtProblems(file("2027-02-28T00:00:00.5-05:00"), NOW)).toEqual([]);
  });

  it("requires the last line to end, and accepts CRLF line endings", () => {
    expect(securityTxtProblems(file().trimEnd(), NOW)).toEqual([
      expect.stringContaining("last line has no line ending"),
    ]);
    expect(securityTxtProblems(file().replaceAll("\n", "\r\n"), NOW)).toEqual([]);
  });

  it("fails once Expires has passed, and when it is more than a year away", () => {
    expect(securityTxtProblems(file("2026-11-07T11:59:00Z"), NOW)).toEqual([
      expect.stringContaining("has passed"),
    ]);
    expect(securityTxtProblems(file("2027-11-09T00:00:00Z"), NOW)).toEqual([
      expect.stringContaining("more than a year away"),
    ]);
  });

  it("counts the days left, for a warning ahead of the deadline", () => {
    expect(securityTxtDaysLeft(file("2026-12-07T12:00:00Z"), NOW)).toBe(30);
    expect(securityTxtDaysLeft("Contact: mailto:a@x.example\n", NOW)).toBeUndefined();
  });
});

describe("versionChipProblems", () => {
  const chip = (v: string) =>
    `<main><p class="chip" data-reveal>${v} · macOS and Windows · free and open source</p></main>`;

  it("passes when the chip names the released major and minor", () => {
    expect(versionChipProblems(chip("v0.2"), "0.2.0")).toEqual([]);
    expect(versionChipProblems(chip("v0.2"), "0.2.3")).toEqual([]);
  });

  it("fails a stable version the chip doesn't name", () => {
    expect(versionChipProblems(chip("v0.1"), "0.2.0")).toEqual([
      "index.html: the chip says v0.1 but package.json is 0.2.0: change it to v0.2",
    ]);
    expect(versionChipProblems(chip("v0.2"), "1.0.0")).toHaveLength(1);
  });

  it("skips a beta: the site names the stable version until it ships", () => {
    expect(versionChipProblems(chip("v0.2"), "0.3.0-beta.0")).toEqual([]);
  });

  it("fails when the chip is gone", () => {
    expect(versionChipProblems("<main><p>macOS and Windows</p></main>", "0.2.0")).toHaveLength(1);
  });
});

/** A box: its size, its four-letter type, then its contents. */
function box(type: string, ...contents: Uint8Array[]): Uint8Array {
  const size = 8 + contents.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  );
  let at = 8;
  for (const c of contents) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
/** A movie header with this timescale and duration, in version 0 (32-bit) or 1 (64-bit). */
function mvhd(timescale: number, duration: number, version: 0 | 1 = 0): Uint8Array {
  const body = new Uint8Array(version === 1 ? 108 : 96);
  const view = new DataView(body.buffer);
  body[0] = version;
  if (version === 1) {
    view.setUint32(20, timescale);
    view.setBigUint64(24, BigInt(duration));
  } else {
    view.setUint32(12, timescale);
    view.setUint32(16, duration);
  }
  return box("mvhd", body);
}

describe("mp4DurationSeconds", () => {
  it("reads the length from the movie header, after other boxes", () => {
    const file = [
      box("ftyp", new Uint8Array(8)),
      box("free"),
      box("moov", box("udta"), mvhd(1000, 28416)),
    ];
    const bytes = new Uint8Array(file.reduce((n, b) => n + b.length, 0));
    let at = 0;
    for (const b of file) {
      bytes.set(b, at);
      at += b.length;
    }
    expect(mp4DurationSeconds(bytes)).toBeCloseTo(28.416);
  });

  it("reads a version 1 (64-bit) header", () => {
    expect(mp4DurationSeconds(box("moov", mvhd(90000, 2557440, 1)))).toBeCloseTo(28.416);
  });

  it("gives nothing for a file without one, or cut short", () => {
    expect(mp4DurationSeconds(box("ftyp", new Uint8Array(8)))).toBeUndefined();
    expect(mp4DurationSeconds(box("moov", mvhd(1000, 28416)).subarray(0, 30))).toBeUndefined();
    expect(mp4DurationSeconds(new Uint8Array(0))).toBeUndefined();
  });
});

describe("trailerLengthProblems", () => {
  const button = (said: string, file = "trailer.mp4") =>
    `<a class="trailer-button" href="video/${file}">Watch the trailer <span class="trailer-length">${said}</span></a>`;
  const url = (file: string) => `https://get${brand.shortName}.app/video/${file}`;
  const lengths = { "trailer.mp4": 28.416, "trailer-fast.mp4": 28.416 };

  it("passes lengths that match the videos, to the second", () => {
    const readme = `▶ [Watch the 28-second trailer](${url("trailer.mp4")})`;
    const features = `▶ [The speed trailer](${url("trailer-fast.mp4")}): search and the\ncommand palette (28 seconds, with music)`;
    expect(
      trailerLengthProblems(
        button("0:28"),
        { "README.md": readme, "docs/FEATURES.md": features },
        lengths,
      ),
    ).toEqual([]);
  });

  it("fails the button when its time isn't the video's", () => {
    expect(trailerLengthProblems(button("0:30"), {}, lengths)).toEqual([
      "index.html: the trailer button says 0:30 but trailer.mp4 runs 0:28: change it to 0:28",
    ]);
  });

  it("fails a number of seconds in a paragraph that links a trailer, even on the next line", () => {
    const features = `▶ [The speed trailer](${url("trailer-fast.mp4")}): search and the\ncommand palette (30 seconds, with music)`;
    expect(
      trailerLengthProblems(button("0:28"), { "docs/FEATURES.md": features }, lengths),
    ).toEqual([
      "docs/FEATURES.md: says 30 seconds next to trailer-fast.mp4, which runs 28: change it to 28",
    ]);
  });

  it("checks every trailer a paragraph links against its number", () => {
    const text = `Trailers, about 28 seconds each: [one](${url("trailer.mp4")}), [two](${url("trailer-fast.mp4")}).`;
    expect(
      trailerLengthProblems(
        button("0:28"),
        { "README.md": text },
        { ...lengths, "trailer-fast.mp4": 31.2 },
      ),
    ).toEqual([
      "README.md: says 28 seconds next to trailer-fast.mp4, which runs 31: change it to 31",
    ]);
  });

  it("leaves a paragraph without a trailer link alone, and fails a link to a missing video", () => {
    expect(
      trailerLengthProblems(button("0:28"), { "README.md": "A 90-second read." }, lengths),
    ).toEqual([]);
    expect(
      trailerLengthProblems(
        button("0:28"),
        { "README.md": `[x](${url("trailer-gone.mp4")}) 28 seconds` },
        lengths,
      ),
    ).toEqual([
      "README.md links trailer-gone.mp4, which isn't in website/video/ (or has no readable length)",
    ]);
  });
});
