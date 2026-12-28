# Website

The site at getmailboat.app: plain HTML, CSS and JavaScript, with no build
step. It is meant to be served by Cloudflare as it is (decided 2026-11-06, see
the Architecture decisions). Its one bit of server code is a small Worker that
serves the clips in `video/` with byte ranges (below).

- `index.html`, `privacy.html`, `terms.html`: the pages. The header and
  footer are repeated in each page; change them in all of them.
- `whats-new/<version>/index.html`: What's new in each version from 0.7.0,
  served at `getmailboat.app/whats-new/0.7.0/`, which the app shows in a
  sheet in its window (`docs/DEVELOPMENT.md` → Releasing → What's new
  pages). Start a new one from the latest. They follow the same rules as
  the other pages (no inline scripts or styles, the footer's Security link),
  have no site header, and their links to anything outside `whats-new/` open
  in a new window.
- The chip at the top of `index.html` names the released version
  (`v0.2 · …`), by hand. `bun run check:website` fails when `package.json`
  holds a stable version with another major or minor, so a release pull
  request changes it too; a beta is skipped.
- `site.css`: the one stylesheet. Colors follow the visitor's system theme.
- `site.js`: fades sections in as they scroll into view, lifts the header
  once the page scrolls, and opens a screenshot in a zoomed view (a native
  `<dialog>`) when it is clicked: any `<img data-zoom="images/…">` is made
  clickable, and `data-zoom` names its full-size pictures. It also measures
  how far the page scrolls before the hero screenshot reaches the middle of
  the window, where its tilt ends (`--settle-end`), and plays a card's clip
  while it's on screen, with a Pause / Play button whose choice the browser
  remembers (`localStorage`), unless the visitor asks for reduced motion.
  The pages read fine without it.
- `oauth/todoist.json`: how the app names itself to Todoist when someone
  connects it. Todoist reads it from `getmailboat.app/oauth/todoist.json`,
  which is also the app's client ID there, so the address must not change. It
  holds nothing secret. Its logo is `images/app-icon.png`.
- `.well-known/security.txt`: where to report a security problem (RFC 9116),
  naming `SECURITY.md`. Its `Expires` date must be renewed before it passes,
  at most a year ahead: `bun run check:website` warns in the last 60 days and
  fails once it has passed. `check:website` also requires a "Security" link in
  every page's footer.
- `_headers`: security headers Cloudflare adds to every response. The
  Content Security Policy allows only the site's own files, so no inline
  scripts or `style` attributes. No page may be framed (`frame-ancestors
  'none'`), except the What's new pages: their rule, `/whats-new/*`, takes
  the site's policy off and sets it again with `frame-ancestors` naming the
  app's window (and the dev server, `localhost:1420`, so a development
  build can show them), and the rest of the policy the same.
- `fonts/`: Inter and Geist Mono (Latin), self-hosted so visitors' browsers
  never contact Google. Both are under the SIL Open Font License (the
  `OFL-*.txt` files).
- `images/`: WebP copies of the Demo-mode screenshots in `docs/images` (full size
  for the hero and the two spotlight sections, half size in `cards/` for the
  feature cards, one per section of `docs/FEATURES.md`),
  made by `scripts/build-website-images.sh`. Only Demo mode is ever
  pictured.
- `video/`: the Swipes card's clip, per theme (an MP4; its still is
  `images/swipe-archive-*.webp`), made by `video/render.sh` from the clips in
  the repository's `video/` folder. Cloudflare serves this folder through
  `.github/website/worker.js`: static assets answer a byte-range request with
  the whole file, and Safari won't play a video then. The folder holds only
  the clips; everything else, the stills included, is served as a plain
  file.

## Publishing

A push to `main` that changes this folder, `.github/website/` or the workflow itself runs `.github/workflows/website.yml`,
which checks the site and deploys it to Cloudflare. Pull requests never deploy.
`404.html` is shown, with a real 404 status, for any address that isn't a file.
Its links and files are root-absolute (`/site.css`) because it is served at the
address that was asked for.

The deploy token expires on 2027-11-07. To rotate it, create a new account-owned
token in Cloudflare with only **Workers Scripts: Edit**, replace the
`CLOUDFLARE_API_TOKEN` secret in the repository's `website` environment, then
delete the old token.

To preview, serve the folder and open it in a browser:

```
python3 -m http.server 4321 --directory website
```
