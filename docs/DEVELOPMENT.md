# Developing Mailboat

Building, running and checking the app. For how it fits together, see
[ARCHITECTURE.md](ARCHITECTURE.md); for what is planned, [ROADMAP.md](ROADMAP.md).

## Requirements

- macOS with Xcode command line tools (its Swift compiler builds the
  Apple Intelligence helper; Apple Intelligence itself needs macOS 26+)
- [Rust](https://rustup.rs), the latest stable. CI installs whatever is
  stable on the day it runs, so a new Rust release can bring clippy lints
  that fail CI on code that passed before. Run `rustup update stable`
  before starting work, and again after a Rust release (every six weeks),
  so `bun run check` sees the same lints as CI.
- [Bun](https://bun.sh): `brew install oven-sh/bun/bun`
- Optional but recommended: an Apple Development certificate (free Apple ID,
  Xcode → Settings → Accounts → Manage Certificates → + Apple Development),
  so macOS doesn't ask for keychain access after every rebuild.

## Run

```sh
bun install
bun tauri dev
```

The first sync of an account takes a while (Gmail's per-user quota limits
the pace); the inbox fills in first. Later syncs only fetch changes.

### Toybox playground

```sh
bun run playground
```

Opens the empty view in your browser (http://localhost:1437/playground/),
drawn by the app's own code, with sliders for every number that sets how the
glow, the pond, the sky and bubble wrap look, for how the glow moves, and for how the
pointer stirs the pond. A switch shows pixel art or ASCII art.
It has light and dark, the accent colors, and switches to hide the icon
and words or to drop stones by themselves. It lists the values changed
from the defaults so they can be copied into the code
(`ASCII_GLOW_DEFAULTS` in `src/features/mailbox/model/asciiGlow.ts`,
`PIXEL_GLOW_DEFAULTS` in `src/features/mailbox/model/pixelGlow.ts`,
`GLOW_MOTION_DEFAULTS` in `src/features/mailbox/model/glow.ts`,
`SKY_SCENE_DEFAULTS` in `src/features/emptyToys/model/skyScene.ts`,
`ASCII_SKY_DEFAULTS` in `src/features/emptyToys/model/asciiSky.ts`,
`ASCII_POND_DEFAULTS` in `src/features/emptyToys/model/asciiPond.ts`,
`PIXEL_POND_DEFAULTS` in `src/features/emptyToys/model/pixelPond.ts`,
`BUBBLE_DEFAULTS` in `src/features/emptyToys/model/bubblePop.ts`,
`SCREENSAVER_LOOK_DEFAULTS` in `src/features/screensaver/model/looks.ts`,
`DEEP_JELLY_DEFAULTS` in `src/features/screensaver/model/deepJellies.ts`,
`DEEP_STAR_DEFAULTS` in `src/features/screensaver/model/deepStars.ts`,
`DEEP_FIREWORK_DEFAULTS` in `src/features/screensaver/model/deepFireworks.ts`,
`DEEP_RAIN_DEFAULTS` in `src/features/screensaver/model/deepRain.ts`,
`CODE_RAIN_DEFAULTS` in `src/features/screensaver/model/codeRain.ts`,
`DEEP_FIREFLY_DEFAULTS` in `src/features/screensaver/model/deepFireflies.ts`,
`DEEP_LIFE_DEFAULTS` in `src/features/screensaver/model/deepLife.ts`,
`MURMURATION_DEFAULTS` in `src/features/screensaver/model/murmuration.ts`,
`POND_STIR_DEFAULTS` in `src/features/emptyToys/model/pond.ts`). The app
itself always uses the defaults.

### Demo mode

```sh
bun run demo
```

Starts the app full of made-up mail, with no Google connection: two
accounts (personal and work), about three dozen conversations with attachments,
labels (one of them empty), a meeting invitation, a draft, spam, trash, list
summaries, Gmail rules, and a vacation reply set to start in a few days.
None of your own mail can show. Archiving, labels, rules and the rest all
work. Sending is faked: the message lands in Sent and the person answers
about 8 seconds later. A sign-in code arrives 45 seconds after the window
opens. Each shows a real notification with its buttons, if the system allows
the app's notifications.

Newer features to try in the demo:

- **Outside recipients.** In the work account, open "Fernhill rebrand:
  round 2 feedback" and Reply all: the client's colleague on Cc, who isn't
  in the contacts, is marked, with a note above the message. The personal
  account counts as a personal Gmail account (`"personal": true` in the demo
  data; the app otherwise treats any address not on `gmail.com` or
  `googlemail.com` as Google Workspace), so it never warns.
- **Details.** "Benefits enrollment closes Friday" went to eight people;
  Details shows them all.
- **Emoji reactions.** In the work account, open "Fernhill rebrand: round 2
  feedback": Lena and Jordan each reacted to your email. Point at Lena's last
  email and click the smiley to send one of your own.
- **Suspicious mail.** In the work account, "Our bank details have changed"
  comes from `fernhi11.example`, not the client's `fernhill.example`. In the
  personal account, a link in "Confirm your card to keep your booking" goes to
  another site than it says. Both have a warning above the email.
- **Translate.** "A sua oficina de azulejos", in the personal account, is in
  Portuguese. Choose Translate in the email's ⋯ menu. With no Portuguese
  downloaded in macOS's translation settings, and on Windows and Linux, it
  needs Claude or ChatGPT. The translation is still there when you come back
  to the email, until you close its card. On a Mac set to English, an English
  email says the text is already in that language.
- **Find in this conversation.** In the personal account, open "Lisbon in
  May?" and press `⌘F` (`Ctrl+F` on Windows and Linux). "tomas" finds Tomás
  in the open email and in a closed one, which opens when you step to it.
- **A conversation in its own window.** Double-click one in the list, or press
  `⌘O` (`Ctrl+O` on Windows and Linux). Start a reply in the main window, and
  the conversation's window says a draft is saved.
- **Stacked toasts.** Send a reply, then archive four conversations with `e`
  within a few seconds. "Sending…" keeps its Undo, and the older toasts wait
  behind the top one until you point at them. `⌘Z` (`Ctrl+Z` on Windows and
  Linux) undoes the newest first.
- **Links without tracking codes.** The link in "Autumn notebooks are here"
  carries `utm_` codes; it opens in the browser without them.
- **Tasks.** The Connect button in Settings → Integrations connects a made-up
  Todoist without opening the browser. Then open "Can you review the onboarding
  flow?" and press `⇧T`. Adding, Undo and the line on the email work; Open
  task says there's nothing to open. Apple Intelligence (or the provider
  chosen in Settings → AI → Tasks and events) really reads the demo's email.
- **Events.** Right-click "Reminder: your cleaning on Thursday" and choose
  Create an event…. It goes on the demo's own calendar. Adding, Undo and the
  line on the email work; Open event says there's nothing to open. "Your stay
  at Casa Azul" has one over several days: with AI on for tasks and events,
  the form opens with May 16 to May 23. From mid-May to mid-November that is
  too far off for the app to be sure of the year, so choose the days yourself.
- **Notify about people.** In Settings → Notifications, the work account is
  on People, with Priya and Lena listed. Open "Fernhill rebrand: round 2
  feedback" and point at a name to see the bell on the person's card.
- **The notification area (Windows).** Turn on Settings → General → "Keep
  running when the window closes". The icon appears, with a dot by the choice
  in Settings → Notifications → "Unread dot". Closing the window hides it, and
  the "still running" notification shows once each time the demo runs.
- **The update notice.** About 20 seconds after the demo opens, if Settings
  → About → "Check for updates automatically" is on (it is at first), the
  notice offers an update; "Check for updates" offers it at any time. The
  version offered is the app's own, so What's new shows that version's page
  from the website, as outside the demo (a branch whose version has no page
  yet shows "Couldn't load what's new"). Install shows a made-up download,
  then says the demo installs nothing; no update is fetched.
  `MAILBOAT_DEMO_UPDATE_AFTER=<seconds>` changes when the notice
  comes, and `=off` leaves it out (the screenshots do).
  `MAILBOAT_DEMO_WHATS_NEW=1` shows the version's What's new page when the
  demo starts, as the first start after an update does (once the page is
  on the website).

The made-up mail lives in `demo/mail.json` (reserved `.example` addresses
only). Like the clean start below, the demo keeps to its own folder
(`com.nwoolls.mailboat.demo`) and starts over at every launch, dated
relative to now. It takes the flag `--demo` in the same ways.

A new feature that the demo can show goes into the demo in the feature's own
pull request, with a line in the list above when it isn't in plain sight.
That usually means made-up mail in `demo/mail.json`. Where the real feature
would show the computer's own files or need a real service, it means a
demo-only path in the code. If the demo can't show it, say why in the
feature's roadmap item.

To see what happens when Google signs an account out, start the demo with
`MAILBOAT_DEMO_SIGN_OUT_AFTER=30 bun run demo`: 30 seconds after the demo
opens, the second account's sign-in ends, as one of Google's can. The
account finds out at its next sync pass (within a minute, or at once with
"Sync now"). Then the notice, the red dot and the avatar menu appear, and
"Sign in again" lets the account back in. The demo counts as the free
route, so the notice also carries the tip about the paid route's sign-in.
"Don't show this again" hides it only until the demo quits, since the
demo's web storage is its own and isn't kept.

To see the paid option's first launch, start the demo with
`MAILBOAT_DEMO_PAID=first-run bun run demo`. It opens on the welcome, with no
accounts, and works in any build, with or without the paid client (owner,
2026-12-16). Freemius is a stand-in that asks no one and opens no page, and
answers by a word in the key: one with `UNKNOWN` isn't recognized, one with
`LIMIT` or `ENDED` can't be used on this computer, one with `OFFLINE` can't
reach Freemius, and any other key is accepted (`MADEUP-1F37`, say). Each
**Sign in with Google** then adds the next of the demo's accounts. The other
route's card leads to the usual Google Cloud setup, which the demo can't
finish. Once a key is in, Settings → Subscription shows the license, and
**Remove this Mac** gives it up.

`MAILBOAT_DEMO_PAID=ended bun run demo` starts with the demo's accounts on
the paid route and the subscription ended, so their sync is paused and the
banner above the mail shows. A key entered from the banner's Enter a key (any
key the demo's stand-in for Freemius accepts) brings the sync back, and puts
Email us in the Help menu and ⌘K. Renew opens nothing in the demo, but shows
the line with Subscribe again.

`MAILBOAT_DEMO_PAID=update bun run demo` starts as a copy whose built-in
secret was turned off (docs/PAID.md → Rotating the secret): the "update is
required" notice shows, the accounts read "Update required", and a message
you write is kept on this computer. The notice offers the demo's made-up
update, whose Install ends by saying the demo installs nothing. What was kept
is gone when the demo quits, so it doesn't open again as it would after a real
update.

The pictures in the README and in [FEATURES.md](FEATURES.md) are taken from
the demo, with scripts you can run again:
[scripts/screenshots/README.md](../scripts/screenshots/README.md).

### A first launch, again and again (clean start)

```sh
bun run clean-start
```

Starts the app as if it had never run: no accounts, no settings, no OAuth
client file. It keeps to a folder of its own
(`~/Library/Application Support/com.nwoolls.mailboat.clean-start`), its own
keychain name (`com.nwoolls.mailboat.clean-start`) and web storage that's
gone when it quits, and all of it is emptied at the next clean start.
Your own accounts, mail and settings aren't touched, and the AI apps
connection (MCP) stays with the normal copy.

`bun run clean-start` starts its own dev server, so stop `bun tauri dev`
first, or start the built dev copy next to it:
`target/debug/Mailboat.app/Contents/MacOS/mailboat --clean-start`. An installed
copy takes the same flag: `open -n -a Mailboat --args --clean-start` on the
Mac, `mailboat.exe --clean-start` on Windows.

### Trying an import without importing (test run)

```sh
MAILBOAT_IMPORT_TEST_RUN=5 bun tauri dev
```

File → Import Mail… then works as usual on a real export and a real
account, with one difference: nothing is sent to Gmail. The export is read
and every email is fingerprinted and recorded, the progress, pause, stop,
minimized tab and report all run, and each email that would be sent counts
as done after the number of milliseconds given (`0` for none; 5 takes a few minutes for tens
of thousands of emails). Set to anything else, it's still a test run, with
no pause. No label is made, and the account's record of what's already in
Gmail is left as it was, so a later real import sends what it would have.
Every screen of the import, the minimized tab, the Stop question and the
report say it's a test run, and the sync log notes it. A test run stays one
when it's resumed, even after the app is started again without the variable;
only imports started while it's set are test runs.

It works in an installed copy too:
`MAILBOAT_IMPORT_TEST_RUN=5 open -n -a Mailboat` on the Mac. Close the
report before starting a real import, as after any import.

## A universal Mac build (Intel and Apple silicon)

The released Mac app is universal: one app with an Apple silicon half and an
Intel half. `bun tauri dev` builds only this Mac's half. To build the
release's kind, once:

```sh
rustup target add x86_64-apple-darwin
```

Then:

```sh
bun tauri build --target universal-apple-darwin --bundles app,dmg --config src-tauri/tauri.notices.conf.json
```

The app and disk image land in `target/universal-apple-darwin/release/bundle/`.
To try the Intel half on an Apple silicon Mac, run it under Rosetta:
`arch -x86_64 <path to the app>/Contents/MacOS/mailboat --clean-start`.
Rosetta runs it, but it isn't an Intel Mac: Apple Intelligence still works
there, as the hardware is Apple silicon.

Two things the dev copy and this build share:

- The notices file. A universal build writes it for
  `universal-apple-darwin`, and the dev app takes only one made for this
  Mac's own target, so run
  `bun scripts/make-notices.ts --target aarch64-apple-darwin` again before
  looking at the licenses in `bun tauri dev`.
- The Apple Intelligence helper in `src-tauri/binaries/`. Debug and
  release builds write the same files, and a debug build leaves the
  helper's symbols in. Before a local release build that follows dev
  builds, `touch src-tauri/macos/ai-helper.swift`, so the release build
  makes the helper again and strips it. The release workflow starts from
  a clean checkout, so this only matters for a local build.

## Windows (built on the Mac)

Mailboat for Windows is built on the Mac and tried in a Windows VM. One-time
setup:

```sh
rustup target add aarch64-pc-windows-msvc x86_64-pc-windows-msvc
brew install llvm lld nsis
cargo install cargo-xwin --locked
```

Then:

```sh
scripts/windows.sh check   # does it compile for Windows, with no lint warnings
scripts/windows.sh build   # makes the installer (.exe)
```

The installer lands in `target/aarch64-pc-windows-msvc/release/bundle/nsis/`.
Copy it into the VM and run it. It's for Windows on ARM (a VM on an Apple
silicon Mac); for an Intel/AMD PC, set
`WINDOWS_TARGET=x86_64-pc-windows-msvc` first. The Google client file
goes in `%APPDATA%\com.nwoolls.mailboat\google-oauth-client.json`.

The installer registers Mailboat as an email app. To have email links open
it, choose Mailboat for `MAILTO` in Settings → Apps → Default apps (the
Choose in Windows Settings button in Mailboat's Settings → General → System
opens that page).

The installed app also fills its taskbar icon's right-click menu (New
message and the unified folders). Only the installed copy does it, so try it
from the installer, not a build run from `target\`. To redraw the menu's
icons from the sidebar's, run `bun scripts/build-jump-list-icons.ts`.

## Linux (built in Docker on the Mac)

Tauri's Linux build needs GTK and WebKitGTK, so it can't be cross-compiled
from macOS as the Windows build is. `scripts/linux.sh` runs it in a Docker
container instead: Ubuntu 22.04, the oldest Ubuntu Tauri supports, which CI
and the test builds use too. Start Docker Desktop, then:

```sh
scripts/linux.sh check   # clippy and the Rust tests, on Linux
scripts/linux.sh build   # the .deb, .rpm and AppImage, into target/linux/bundle/
scripts/linux.sh shell   # a shell in the container
```

The first run builds the image, which takes a few minutes. The container
works on a copy of the repository, so the Mac's `node_modules` and its own
build in `target` are left alone; it writes only `target/linux` (the packages
land in `target/linux/bundle`, replaced on each build); Rust's build and Bun's packages stay in Docker volumes
(`mailboat-linux-*`) between runs. Those take about 20 GB once both `check`
and `build` have run, and each checkout (a worktree too) has its own, so
Docker Desktop's disk needs room for them (Settings → Resources);
`docker volume rm` them to get it back. The container has the Mac's processor, so
on Apple silicon the packages are for Arm Linux; the test builds on a pull
request make both Arm and Intel/AMD ones.

To try a package, install it in a Linux VM (UTM or Parallels on the Mac) or
on a Linux computer: `sudo apt install ./Mailboat_<version>_arm64.deb` on
Debian or Ubuntu, `sudo dnf install ./Mailboat-<version>-1.aarch64.rpm` on
Fedora, or make the AppImage executable and run it. Sign-in needs the
desktop's keyring (GNOME Keyring or KWallet) running and unlocked, as it is
on an ordinary GNOME or KDE desktop. The Google client file goes in
`~/.config/com.nwoolls.mailboat/google-oauth-client.json`.

On Linux the window keeps the desktop's own title bar, and is painted with
the theme's base color, since WebKitGTK has no blur behind a window.
Apple Intelligence is a Mac feature, so AI uses Claude or ChatGPT there.
The `.deb` and `.rpm` register the app for `mailto:` links (an AppImage
can't: it installs no desktop entry), and Settings → General makes it the
default through `xdg-settings`. A click on a new-mail notification opens its
conversation, as on the Mac, where the desktop's notification service
supports actions (GNOME and KDE do). ChatGPT runs inside bubblewrap where
it's installed and the system allows it (`docs/AI.md`).

## Check

```sh
bun run check:quick   # while working: only what changed, fast tests only
bun run check         # everything (format, lint, types, Vitest, clippy, cargo test, Playwright)
```

Before a push, run the checks for what the branch changed: a change to docs
needs only `bun run check:privacy` and `bun run fmt:check`, and one to the
interface needs all of `bun run check`. The table at the top of `AGENTS.md`
has the rest.

`bun run check` (`scripts/check.sh`) runs the web checks and the Rust checks
side by side and prints each one's output when both are done, then runs the
browser tests, on one worker per performance core (off a Mac, half the
processors). The browser tests never run beside a Rust build,
since their timing tests fail more often on a busy Mac. If
`target/debug/deps` holds more than 200,000 files, it runs `cargo clean`
first: on macOS, Rust leaves a few thousand object files there with every
rebuild and never removes the old ones, and a folder that size slows
anything that lists it. The full build after a clean takes about a minute and
a half. Set `CHECK_MAX_DEPS` to use a different limit.

The Rust tests in `crates/core/tests` are built as one program,
`tests/all.rs`, since linking one per file took most of the time. Add a new
file there as a module (a test fails if you forget), and run one file's tests
with `cargo test -p mail-core --test all sync::`. The live tests, and the one
that sets environment variables for its whole process, are programs of their
own.

On CI, the browser tests run in four parts, each on its own Linux runner with
two workers (`--shard`): four jobs, `browser-1` to `browser-4`, that each
call `.github/workflows/browser-tests.yml` with their part's number. The job
named "Browser tests (WebKit, Chromium)" runs with `always()`, so it still
runs on a canceled run, though not on a force-cancel. It passes only when
all four parts passed, or when all four were skipped because the pull
request changed only docs, the website, or Rust code and scripts
(`scripts/ci-app-changed.sh`).

Only a run on a Mac tests WebKit as macOS has it, so the full check there
before a push that changes the UI matters. Playwright's WebKit for Linux says
it is a Mac, and the test page does too, so shortcuts are the Mac's: press
`Meta` in a test, not `ControlOrMeta`, which is Ctrl on Linux. Select all in
a plain text field is the browser's own, so that one is `ControlOrMeta`, and
so are the `windows-*` tests' (Chromium). To run the
tests on Linux from a Mac, use Playwright's Docker image
(`mcr.microsoft.com/playwright`, the version in `package.json`) on a copy of
the repository with its own `bun install`.

The tests' page is built once at the start of a run
(`tests/browser/vite.config.ts`, about a second) and served as files, so a
change to the code during a run isn't seen. A file that a test opens by its
address has to be on that config's list.

The browser tests (`tests/browser`, Playwright) need WebKit and Chromium once:

```sh
bunx playwright install webkit chromium
```

A browser test that measures motion or timing should pass on a slow machine
too. `bun run test:browser:slow` runs the tests with the page kept busy most
of the time (`tests/browser/slowMachine.ts`), as on a loaded CI runner, so
check such a test with it before trusting it; the whole suite takes about 25
minutes this way. A test that measures motion drives the page's clock
(`tests/browser/time.ts`) rather than waiting real time. Use `holdTime` and
`advance` from there, not `page.clock.pauseAt` or `page.clock.runFor`:
Playwright's own calls wait on every frame of the page, and WebKit never
answers in an email's frame, which runs no script, so once an email is open
they wait forever. With the clock held, a hover works like any other step:
move the pointer, `advance` by less than the hover's delay to see that
nothing has changed yet, then past it (the email buttons' test in
`email-actions.spec.ts` does this). `driveTime` holds each CSS transition
from the moment it starts, so a slow page can't run one to its end before
the test moves time on. A test that checks
what shows while the harness's fake Rust side is still answering (stand-ins
while the AI's reply ideas load, for example) has the harness hold that
answer until the test releases it (`&ideas=held` and
`window.__releaseIdeas()`), so the check can't come too late. The slowed page
doesn't catch that race, since the harness's timer slows with the page;
adding a pause between the action and the check does. To run a second set
of browser tests beside a long one, give it another port:
`BROWSER_TESTS_PORT=1437 bun run test:browser …`.

### A browser test that fails now and then

These steps come from the fixes written up in `docs/ROADMAP.md` → Flaky
tests:

1. Read what CI kept. A failed part of the browser tests uploads
   `playwright-report-<part>` (1 to 3) with a trace of the failing test:
   `gh run download <run> -n playwright-report-<part> -D <dir>`.
   Each `*.trace` file in `trace.zip` is one JSON event per line, and the
   `after` events carry what each step returned (every value a poll read,
   for example). Read with the step times, they usually show what was late.
   A trace from a run on a Mac has DOM snapshots but no screenshots: they
   crashed macOS's window server (`playwright.config.ts`). To get them for
   one test, run it alone on 1 worker with `PW_TRACE_SCREENSHOTS=1`.
2. Work in a separate worktree (`git worktree add`), branched from `main`
   when the test and the code it covers are on `main`.
3. Try to make it fail: `--repeat-each=20`, then the slowed page
   (`bun run test:browser:slow`), then `--workers=8`, then with the
   machine busy. For the last, run `gitleaks git` on the repository in a
   loop beside the tests, with no more workers and loops in total than the
   Mac has performance cores (`sysctl -n hw.perflevel0.physicalcpu`); ask the
   owner before starting it.
4. If it still passes, force the timing instead of waiting for luck. A
   throwaway spec that sweeps the suspect delay (when a stall starts and
   how long it lasts, a pause before a check) and prints the result of
   each run finds the timing that fails. Then confirm the cause by taking
   it away (a timer moved far out, say) and seeing the failure go.
5. Fix the cause, whether it is in the app or in the test. Wait on frames
   or events, not on the clock. A test can drive the page's clock
   (`tests/browser/time.ts`) or have the harness hold an answer until it
   releases it (`&ideas=held`, in the paragraph before this section). A
   test that waits for animations to end counts only running ones (one that
   holds its end state stays in `getAnimations()` after it ends), and also
   takes the start events as motion (on a slow machine an animation can
   start and end between two frames). Give such a wait a cap in frames, so
   it fails with its own message instead of the test's timeout.
6. Make the test fail without the fix (a longer stall, a held answer), so
   it no longer needs a slow runner to catch the problem. Then run it with
   the fix: repeated, slowed, on several workers and under load, and record the
   counts in the roadmap entry.
7. Pick the changeset by what the fix changed. A fix only to tests, the
   test harness or docs takes an empty one (`bun run changeset --empty`).
   A fix that changes the app's code takes a real one, usually a `patch`,
   even when the problem only shows on a slow machine (`AGENTS.md` →
   Versions). Its sentence says what a person using the app would notice,
   and if they'd notice nothing, it says that plainly.

### Test coverage

```sh
bun run coverage
```

Prints how much of the code the tests run, by area: the TypeScript logic
(`src/**/model`), the components (`src/**/ui`), the build and release
scripts, the rest of `src` (the app shell, shared code, the platform
layer), and the Rust core (`crates/core`). The components are thin and are
exercised by the browser tests, which this doesn't measure, so read their
number with that in mind. The Rust part needs `cargo-llvm-cov` once:

```sh
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --locked
```

Coverage is measured on demand, not checked: nothing fails below a set
number.

### Fuzzing

The code that reads untrusted email is also fuzzed with cargo-fuzz, which
needs the nightly toolchain: see `fuzz/README.md`. You don't need it for the
checks above. The same safety checks run as property tests in `cargo test`,
and a weekly job (`.github/workflows/fuzz.yml`) fuzzes for longer.

## The encrypting SQLite

The mail cache's SQLite is SQLite3 Multiple Ciphers, an encrypting build of
SQLite. rusqlite doesn't offer it, so `vendor/libsqlite3-sys/` holds a copy
of rusqlite's `libsqlite3-sys` that compiles it instead of plain SQLite, and
the workspace's `Cargo.toml` swaps the copy in with `[patch.crates-io]`. The
copy changes five things, each marked `app:` in its `build.rs` and
`Cargo.toml`: the source it compiles (from the `sqlite3mc-src` crate);
temporary tables and sorts kept in memory (`SQLITE_TEMP_STORE=2`), as
SQLite3 Multiple Ciphers doesn't encrypt temporary files; for Windows builds
with clang-cl, a flag that works around
[utelle/SQLite3MultipleCiphers#319](https://github.com/utelle/SQLite3MultipleCiphers/issues/319);
on Linux, hidden symbols (`-fvisibility=hidden`), so WebKitGTK and libsoup
keep using the system's SQLite rather than the app's; and Cargo watches
`sqlite3/wasm32-wasi-vfs.c` only when the WASI build compiles it. The copy
leaves that file out, and Cargo counts a missing watched file as changed;
while the line watched it always, every Cargo command rebuilt SQLite,
rusqlite and everything that depends on them.
The copy leaves out SQLite's own source files. The code for SQLCipher and
the other build modes stays in its `build.rs` and `Cargo.toml`, unused: the
app uses only the bundled build.

When plain SQLite is linked, the app stops at startup before it reads or
changes its mail data (the database and its folders), and the database
doesn't open
(`db::require_cipher`, `db::cipher_version`). The test
`the_cipher_is_linked` fails then too, and also when the SQLite inside
SQLite3 Multiple Ciphers isn't the version the bindings were made for, so
a build that skipped the patch can't pass the checks.

When a rusqlite upgrade asks for a new `libsqlite3-sys`, Cargo stops using
the copy and that test fails (on a Dependabot pull request too). Then:

1. Copy the new version's `build.rs`, `wrapper.h`, `src/`, `LICENSE`,
   `Cargo.toml` and the two `sqlite3/bindgen_bundled_version*.rs` files from
   `~/.cargo/registry/src/*/libsqlite3-sys-<version>/` into
   `vendor/libsqlite3-sys/`, in place of the old ones.
2. After step 1, `git diff` shows the `app:` lines as removed. Put them
   back.
3. Check that the SQLite version in the bindings (`SQLITE_VERSION` in
   `sqlite3/bindgen_bundled_version.rs`) is the one `sqlite3mc-src` wraps:
   the crate version's suffix names it
   (`207.1.0+sqlite3mc-2.7.1-sqlite-3.54.1` in `Cargo.lock`). If not, move
   `sqlite3mc-src` to a release that matches.
4. Run `bun run check` and `scripts/windows.sh check`.

To move to a newer SQLite3 Multiple Ciphers alone, change the
`sqlite3mc-src` version in `vendor/libsqlite3-sys/Cargo.toml`, with the
same rule as step 3, and check the roadmap's "Issues filed upstream" for a
workaround the new release makes unnecessary.

### The encrypted mail cache

The mail cache (`mail.sqlite3` in the app's data folder) is encrypted with
a random 256-bit key, kept in the system keychain beside the Google tokens,
under the entry `cache-key` (Credential Manager on Windows, the desktop's
keyring on Linux). `mail_core::db::cache::open_cache` opens it at startup:

- No cache and no key: it makes both.
- A plain cache, from a version before encryption: it moves it into an
  encrypted one, once. It copies it with the key, checks the copy, and
  only then puts the copy in place of the plain file. A move that stops
  halfway leaves the plain cache as it was, and the next start tries again.
- An encrypted cache whose key is gone, or doesn't fit: it sets the cache
  aside and starts a new one, and the window says so at each start until
  the notice is dismissed, which deletes the set-aside cache. Mail comes
  back from Gmail; the account list, Settings and everything else only the
  cache held don't.
- A keychain that doesn't answer: the mail database is left alone, and the
  window shows only a message with Try again and Quit.

Every running copy of the app holds a shared lock on `mail.lock` in the
data folder, so a second copy (a development build beside the installed
app) still works. Moving or setting the cache aside takes the exclusive
lock: while another copy is open, the move waits for a start with no other
copy, and a cache that needs setting aside shows a screen asking to quit
the other copy. Every change is made under the exclusive lock, after
reading the keychain and the files again under it. A version from before
encryption doesn't take the lock; while one has the cache open, the cache
opens plain and the move waits for a later start. Once a copy has
encrypted the cache, a version from before encryption can't read it and
doesn't start.

Two copies starting at the same moment, or one starting while another
moves or resets the cache, aren't handled beyond stopping: a copy may say
another one is open when it is only starting, and Try again then opens the
cache. Only a developer runs two copies on one cache (macOS opens one copy
of an app, and Windows' single-instance check quits a second one), so it
stays simple (owner, 2026-11-26). Before the first launch of a development
build that encrypts the cache, quit the installed app, so the move happens
with nothing else holding it.

The cache never gives a deleted email's or conversation's ID to a new one
(`schema::MIGRATION_V26`): a trigger aborts an insert that would. A copy from
before that rule, open on the same cache, inserts the old way: when it
would give a new email or conversation a deleted one's ID, its sync fails
instead, and its Delete all data leaves the cache's record of used IDs
(`row_ids`, which ignores deletes). Quit the older copy; the newer one
syncs that mail.

Downloaded attachments and images are encrypted too (`mail_core::sealed`),
in the cache folder's `attachments-v2` and `images-v2`, with AES-256-GCM
and a key derived from the cache's key. Each file is bound to its account
and to what it is: for an attachment, Gmail's message ID and the part;
for an image, its address. So one moved or changed doesn't open, and is
fetched again. Attachments don't use the database's row IDs, as SQLite
gives an ID out again after its row is deleted; an attachment is named by
a hash, not its own name. An image file is named by its row's ID, but a
file under a reused ID doesn't open, as it's bound to the address. Opening an attachment in another app, or in Quick Look,
writes a decrypted copy to `opened` in the cache folder, which is emptied
at every start and quit (on Windows, a copy another app still has open
goes at a later start); saving one writes it to Downloads. The folders from before encryption
(`attachments`, `images`) are deleted at every start while they're there,
except while a version from before encryption is open. When the cache
stayed plain this run and the keychain has no key yet, no files are kept:
attachments are fetched each time and images load live.

So a development build run in the normal mode encrypts your real cache,
and the installed app then needs this version too. To try changes to the
cache, use demo mode (`bun run demo`: its own folder, made-up mail, and a
keychain kept in memory) or a clean start (`bun run clean-start`: its own
folder and its own keychain entries, its key included).

## A signed Windows installer

The Windows build above is unsigned unless you ask. Signing uses Azure
Artifact Signing (a Public Trust certificate profile, individual identity
validation) from this Mac, with `jsign`. Needs `brew install jsign`, `az
login` as an account that has the "Artifact Signing Certificate Profile
Signer" role on the signing account, and these three settings (the values
belong to your Azure account, so they stay out of the repository):

```sh
WINDOWS_SIGN=1 \
WINDOWS_SIGN_ENDPOINT="<region>.codesigning.azure.net" \
WINDOWS_SIGN_ALIAS="<signing account>/<certificate profile>" \
scripts/windows.sh build
```

`scripts/sign-windows.sh` is the signing step: Tauri's
`bundle.windows.signCommand` runs it for each file. That command lives in its
own file, `src-tauri/tauri.sign-windows.conf.json`, which `scripts/windows.sh`
adds only when `WINDOWS_SIGN=1`, so checks, CI and ordinary builds never
mention it. (It once sat in `tauri.windows.conf.json`; on GitHub's Windows
runner `bash` is the WSL launcher, which has no Linux installed, and the
build failed.) The access token for Azure is short-lived and
goes to `jsign` through the environment, never to disk or the command line.

Good to know:

- One build makes about eight signatures: the app, the installer, the
  uninstaller, and the installer's helper libraries. The plan allows a
  monthly number of them, so don't loop it.
- The signed app is inside the installer. Tauri puts the unsigned
  `mailboat.exe` back in `target/.../release/` afterwards, so check the
  installer, not that file.
- Microsoft's timestamp service only works with `jsign`'s `--tsmode RFC3161`,
  which the script sets.
- To check a signature, copy the installer to the Windows VM and use the
  file's Properties → Digital Signatures, or `Get-AuthenticodeSignature` in
  PowerShell. The publisher should be your name. Whether SmartScreen warns
  also depends on reputation, which builds up over time.

## A signed build on the Mac

Needs the Developer ID Application certificate (with its private key) in the
login keychain and a notarization profile saved with `xcrun notarytool
store-credentials` (here `mailboat-notary`, from an App Store Connect API
key). The certificate, the key file and the password for them live in the
owner's password manager, never in the repository.

```sh
# List your signing identities and copy the name of the Developer ID one.
# Nothing listed means the certificate (or its private key) isn't in this
# keychain, so stop there. Pick the name yourself: with two, guessing could
# sign a release with the wrong certificate.
security find-identity -v -p codesigning | grep "Developer ID Application"

# Build and sign (the hardened runtime is on by default); no notarization yet.
ID="Developer ID Application: <name from the list> (<team id>)"
APPLE_SIGNING_IDENTITY="$ID" bun tauri build --bundles app

# Notarize with the saved profile, then attach the ticket.
APP=target/release/bundle/macos/Mailboat.app
ditto -c -k --keepParent "$APP" /tmp/Mailboat-notarize.zip
xcrun notarytool submit /tmp/Mailboat-notarize.zip --keychain-profile mailboat-notary --wait
xcrun stapler staple "$APP"

# Check: the first says "The validate action worked!", the second prints
# "source=Notarized Developer ID" (and the signer's name, locally).
xcrun stapler validate "$APP"
spctl --assess --type execute -vv "$APP"
```

Tauri can also notarize during the build, but it reads the key's file path
and IDs from `APPLE_API_*` variables and can't use the saved profile; the
release workflow does it that way (see below).

Try the signed app before trusting it, starting with demo mode (made-up mail,
and no keychain), then without it:

```sh
"$APP/Contents/MacOS/mailboat" --demo
open -n "$APP"
```

Use these two commands, not `bun run demo` or `open -a Mailboat`: those start
a dev build or an installed copy, not the one you just signed. The second
run asks once for the keychain item your dev builds made: they are signed
with the Apple Development certificate, so a Developer ID build looks like a
different app to macOS. "Always Allow" ends the question for this signature.

## The release workflow

`.github/workflows/release.yml` builds, signs and notarizes the Mac app,
builds and signs the Windows installers (x64 and ARM64) on GitHub's own
macOS runners, and builds the Linux packages (`.deb`, `.rpm` and AppImage,
for x86-64 and Arm) on its Ubuntu 22.04 runners, so a release doesn't depend
on one laptop. Linux packages aren't code-signed (Linux has no common
system for it); like every download they are covered by the checksums and
the build provenance, and each carries an update signature. They are built
without the signing secrets (when the channel's paid Google client is set,
the build step gets the client's file; every download of that build carries
the client anyway, in scrambled form), with the AppImage's tools checked against recorded
digests first (`scripts/appimage-tools.sh`, which also runs in the test
builds and `scripts/linux.sh build`), the AppImage's runtime pinned the
same way (`LDAI_RUNTIME_FILE`) and checked in the finished AppImage
(`scripts/check-appimage-runtime.ts`), and a separate job signs exactly
the files it expects. When
the Tauri CLI is updated, that script stops until its tools' names and
digests are brought up to date. Each AppImage also gets a bill of materials
of its own, for the system libraries it carries
(`scripts/make-appimage-sbom.ts`). A pushed tag's run then
turns the results into a draft GitHub release (see "Releasing" below); a run
started by hand, even on a tag, only keeps the builds as artifacts for a week.

It is started by a version tag (see "Releasing" below), or by hand: Actions →
Release → Run workflow, on `main`, which only makes the builds. Either way the
builds start without waiting for an approval. The signing secrets live in the
`release` environment, which lets only `main` and `v*` tags use them and has
admin bypass off, so a pull request can't reach them. A tag ruleset lets only
an admin of the repository make, move or delete a `v*` tag.

The secrets (environment secrets, not repository ones): `APPLE_CERTIFICATE`
(the `.p12`, base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_API_KEY_CONTENT`
(the `.p8` text), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID`. Set each with
`gh secret set <name> --env release --repo <owner>/<repo>`, so a value never
sits in your shell history, and delete any file you saved afterwards:

```sh
base64 -i Certificate.p12 | gh secret set APPLE_CERTIFICATE --env release ...
gh secret set APPLE_API_KEY_CONTENT --env release ... < AuthKey_XXXXXXXXXX.p8
gh secret set APPLE_CERTIFICATE_PASSWORD --env release ...   # prompts
gh secret set APPLE_API_KEY_ID --env release ...             # prompts
gh secret set APPLE_API_ISSUER_ID --env release ...          # prompts
```

The certificate has to go in as base64 text (the first command), not the raw
file. To replace the certificate or the key, set the same names again.

What the job does: `scripts/import-apple-certificate.sh` puts the certificate
in a throwaway keychain (and stops unless there is exactly one Developer ID
identity); Tauri signs, notarizes and staples the app through `APPLE_API_*`
and signs the disk image; a separate step notarizes and staples the disk image
with `notarytool` (Tauri doesn't, and Gatekeeper calls an unnotarized image
"Unnotarized Developer ID"); the job then checks the signature, the ticket and
Gatekeeper's verdict on the app and on the disk image, and that every binary
in the app is universal (Apple silicon and Intel, each architecture checked on
its own by `scripts/check-binaries.ts`). It always deletes the keychain and
the key file at the end, and uses no build cache.

The Windows jobs cross-build the installers on a Mac runner, as
`scripts/windows.sh` does on your machine, and sign them with
`scripts/sign-windows.sh` through Azure Artifact Signing. They need no stored
password: the job asks GitHub for a short-lived token, and Azure accepts it
because of a trust set up on an Azure app registration, for runs in the
`release` environment only. The trust's subject must be exactly what GitHub puts
in the token: this repository uses immutable subjects, which include numeric
owner and repository IDs, so take the prefix from `gh api
repos/<owner>/<repo>/actions/oidc/customization/sub` and add
`:environment:release`. A login that fails with "no matching federated
identity record" is this subject being wrong. GitHub's login token lasts only
about five minutes, so the job fetches the signing service's token straight
after logging in; a build that ran for more than about an hour after that would
need to log in again. That app has one role, "Artifact Signing
Certificate Profile Signer", on the one certificate profile. The environment
holds two more secrets (`AZURE_CLIENT_ID` and `AZURE_TENANT_ID`; the login is
at tenant level, since signing needs no subscription) and two variables, which are names and not secrets
(`WINDOWS_SIGN_ENDPOINT`, `WINDOWS_SIGN_ALIAS`: the signing account and the
certificate profile, as in the signed Windows installer section). Afterwards
`scripts/check-windows-signature.ts` fails the job unless the installer and
the app and uninstaller inside it are all signed. Each build makes about eight
signatures per installer.

Every build job (macOS, Windows and Linux) can also carry the paid option's
Google client (`docs/PAID.md`), from one of two more environment secrets:
`PAID_GOOGLE_CLIENT_JSON` (the stable client) and `BETA_PAID_GOOGLE_CLIENT_JSON`
(the beta client), each the JSON file Google Cloud downloads for the client,
as it is. A step of its own, with no secrets, runs `scripts/paid-client.sh
pick`: only a pushed stable version tag (`v1.0.0`) gets the stable client, and
every other run gets the beta client, a run started by hand included, even on
a stable tag (such a run also makes no draft release). The build step then gets
only that channel's secret, writes it to a file only the runner's user can
read, and points `PAID_GOOGLE_CLIENT_FILE` at it; the file is deleted when the
step ends. `crates/core/build.rs` scrambles the client into the app with a key
made for each build, so neither value is in the program as plain text. Without
the channel's secret, a build offers only the free route, as a copy built from
the public code does, and never falls back to the other channel's. The Linux
build job joins the `release` environment only to get these secrets and the
store's variables below. Set a
channel's secret only once the paid option is ready for it, since any build
made with it carries the client, and set it again when its secret is rotated:

```sh
gh secret set PAID_GOOGLE_CLIENT_JSON --env release ... < client_secret_….json
gh secret set BETA_PAID_GOOGLE_CLIENT_JSON --env release ... < client_secret_….json
```

The same pick step passes the channel's store on Freemius to the build (see
below for what each setting does): `PAID_STORE_PRODUCT`,
`PAID_STORE_CHECKOUT` and `PAID_STORE_PORTAL` for the stable channel, and the
same names with `BETA_` before them for the beta channel. Give the beta
channel the same values as the stable one: betas use the real store (owner,
2026-12-23), and the step refuses a sandbox link. They're variables of the
`release` environment, not secrets, since a product ID and two public pages
aren't secret. A variable left unset stays out of the build. Without a
product, a build checks no license and never uses the paid client, even with
the client's secret set. Each value must be one word of letters, digits and
the characters an address uses, or the step fails. Replace each value in
quotes with your own, and keep the quotes, since a checkout link can contain
`&`:

```sh
gh variable set PAID_STORE_PRODUCT --env release --body "PRODUCT_ID"
gh variable set PAID_STORE_CHECKOUT --env release --body "CHECKOUT_LINK"
gh variable set PAID_STORE_PORTAL --env release --body "CUSTOMER_PORTAL"
gh variable set BETA_PAID_STORE_PRODUCT --env release --body "PRODUCT_ID"
gh variable set BETA_PAID_STORE_CHECKOUT --env release --body "CHECKOUT_LINK"
gh variable set BETA_PAID_STORE_PORTAL --env release --body "CUSTOMER_PORTAL"
```

The checkout is the live link of the plan's free trial (Freemius's dashboard
→ Plans → Get Checkout), in the form
`https://checkout.freemius.com/app/<product>/plan/<plan>/?trial=free`. The
step refuses a link with anything else in it (a sandbox one, say), another
product's, and a page whose price is another plan's.

The price is set only on Freemius. With the product and the checkout set, the
pick step reads the plan's monthly and yearly price from the checkout page
and passes them to the build. It reads the page because Freemius's API gives
prices only to a secret token. The page's format isn't documented, so
Freemius may change it, and the step then stops the build. It also stops if
the page can't be opened, or doesn't have exactly one price a month and one a
year in US dollars. After a price change, the app shows the new price from the
next release on: copies already installed show the old one until they update,
and Freemius's checkout always shows the real one. Each system's build reads
the page for itself, so don't change a price while a release is building.

To build the paid client into a copy on your own machine, copy the client's
JSON to a path that doesn't contain its client ID and point
`PAID_GOOGLE_CLIENT_FILE` at it (`PAID_GOOGLE_CLIENT_FILE=~/paid-client.json
bun tauri dev`). Google names the file it downloads after the client ID
(`client_secret_<ID>.json`), and Cargo records the path in plain text under
`target/`, so the build stops on a path that contains the ID. Only the path
goes through the environment: Cargo records a build script's watched
variables in plain text under `target/`, but records a watched file only by
its modification time. CI checks this build path with a made-up client
(`scripts/check-paid-build.sh`).

The license (`mail_core::license`) is checked with the Freemius product the
build names, `PAID_STORE_PRODUCT` (its ID). It's read while building, never
when the app runs, so an installed copy can't be pointed at another store. A
license is kept with the product it was activated with: a build for another
one neither honors it nor sends its key there. A build without a product
checks no license, and so never uses the paid client.

Freemius's sandbox has no address or product of its own: only the checkout
link differs, and it opens only while you're signed in to the Freemius
dashboard. A key bought there works in any build with the same product. To
try the paid route (put the product's ID in place of the made-up one):

```sh
PAID_GOOGLE_CLIENT_FILE=~/paid-client.json \
PAID_STORE_PRODUCT=1000 \
bun tauri dev
```

Two more addresses are read while building, for the screens' links:
`PAID_STORE_CHECKOUT`, the plan's checkout link (where "Start free
trial" goes), and `PAID_STORE_PORTAL`, the customer portal (where people find
their key and remove computers). Each is used only in a build with the
product, and only on HTTPS; without one, its link isn't shown.

`PAID_STORE_MONTHLY_PRICE` and `PAID_STORE_YEARLY_PRICE` are the price the two
routes' cards show, read while building too, in US dollars without the sign
(`3` or `3.50`). A release gets them from the checkout page (above); a local
build is given them by hand. Without both, or without the checkout, the cards
say "then a subscription" instead.

To go through the paid route's first launch against the sandbox, start a
clean copy with all of them (the made-up values stand for your own: the
sandbox's Free Trial Link from Plans → Get Checkout → No-code Sandbox Links,
and the portal at `https://customers.freemius.com/store/<store ID>`):

```sh
PAID_GOOGLE_CLIENT_FILE=~/paid-client.json \
PAID_STORE_PRODUCT=1000 \
PAID_STORE_CHECKOUT="https://checkout.freemius.com/app/1000/plan/1/?sandbox=true&trial=free" \
PAID_STORE_PORTAL=https://customers.freemius.com/store/1 \
PAID_STORE_MONTHLY_PRICE=3 PAID_STORE_YEARLY_PRICE=30 \
bun run clean-start
```

1. **Get started** shows the route screen: two cards, each point lined up
   with the other card's.
2. **Start free trial** opens the checkout in the browser and the key screen
   in the app, with a note to finish the checkout there and a link to open
   it again (a build without `PAID_STORE_CHECKOUT` offers **Enter a license
   key** instead). Finish the checkout (the trial asks for no card), copy
   the key from Freemius's email, and paste it. The page after the checkout
   doesn't show the key.
3. **Activate** checks the key with Freemius, then shows "You're all set".
   A key Freemius doesn't know says so; a key already on 3 computers, or one
   whose subscription ended, says it can't be used here. A line with two
   different keys in it, or several words and no key, is refused before
   Freemius is asked.
4. **Add a Gmail account**, then **Sign in with Google**: the browser shows
   Google's usual sign-in for the verified client, with no warning and no
   test-user step.

**I have a license key** on the route screen goes straight to the key screen,
without the note. On either route, **Back** at the foot of the steps list
returns to the route screen while nothing is committed: it goes away once a
key is activated or an account signs in.

A clean start deletes the database, and with it the license, but the keychain
still lists the computer's place with Freemius. The next clean start gives it
back as it opens, as long as it's built with the same product. `crates/core/tests/license_live.rs`
also runs the license code against the sandbox with a real sandbox key, by
hand (its first lines say how). It reads the key from a file only you can
read, so the key is never typed into a command or printed, and it removes every
activation it makes.

### Trying a trial's end in the sandbox

A trial lasts 14 days, but its end can be moved. In the Freemius dashboard,
open the product's **Licenses**, find the sandbox license, choose **Extend**
and give a date in the past. The app treats the license as ended once it has
asked Freemius again, which it does once a day while the last answer was a yes.
`docs/PAID.md` → Moving to Freemius lists what Freemius answers in each case.

After a trial or subscription ends, the banner shows only 7 days after Freemius
last accepted the key, or at once after **Remove this Mac**. To see it
without either, use the demo (`MAILBOAT_DEMO_PAID=ended bun run demo`).

## Updates

The app updates itself through Tauri's updater plugin, in Rust only
(`src-tauri/src/updates.rs`): the web side has no permission for the plugin,
and only calls two commands, "check" and "install". The address and the public
key are in `src-tauri/tauri.conf.json` (`plugins.updater`). The address is
`https://getmailboat.app/updates/latest.json`, a Cloudflare redirect rule (302)
to the newest release's `latest.json` on GitHub, so hosting can change without
stranding installed copies. The app installs only an update signed by the
private key that matches the public one in the config.

- **The key.** Made with `bun tauri signer generate -w ~/.tauri/updater.key`.
  The private half and its password are in the owner's password manager and in
  the `release` environment (`TAURI_SIGNING_PRIVATE_KEY` and
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`). If the private key is lost, installed
  copies can never be updated again, only reinstalled by hand, so keep it backed
  up. The public key is only a public key; it is in the config.
- **When it looks.** About 30 seconds after launch and then about daily, unless
  Settings → About → "Check for updates automatically" is off. It tells the
  window, which shows a notice; it never installs without a click. A look
  fetches one static file, so the update server and GitHub see the IP address
  and the updater's own user agent; the app's version and the kind of computer
  are not sent, and GitHub learns the kind of computer when an update is
  downloaded. A development
  build, the demo and a clean start don't look at all (the demo shows a
  made-up update instead, see Demo mode).
- **Restarting.** "Install and restart" restarts the app without asking
  again, so it first saves every open draft (they otherwise save 2.5 seconds
  after typing stops, and a message typed without a pause would never have
  been saved), and does so again once the update is downloaded, for what was
  written meanwhile (`update_download`, then `update_install`); if one can't
  be saved, nothing is installed and the notice says so. On the Mac the
  app quits and a helper opens it again once it has ended
  (`mail_core::relaunch`), so it comes back as the app in the Dock; on Linux
  the same helper starts the program once the app has ended, since a copy
  started beside it would hand over to it and quit with it. Tauri's restart
  is the fallback.
- **What a person sees from the manifest.** Only the version. The manifest
  (`latest.json`) is not signed, only the downloaded update is, so no release
  notes are shown, and `requireSignedVersion` has the plugin refuse an update
  whose signature wasn't made for the version announced (otherwise a crafted
  manifest could pair a newer number with an older, genuinely signed release).
  The Tauri CLI records the version in each signature when it builds, and the
  release workflow's publish job checks every signature for it (see Releasing).
- **The files.** A release build (the release workflow) turns on
  `createUpdaterArtifacts` through `src-tauri/tauri.updater-artifacts.conf.json`
  for the Mac and Windows, and Tauri signs each update payload with the
  private key as its last step: the Mac app as a `.app.tar.gz`, and each
  Windows installer itself (after its Authenticode signing, so the
  signature covers the final file). Each Linux package is its own payload:
  it's built without the key, and a separate job signs it with
  `tauri signer sign --app-version`. On Linux the updater installs the kind of package
  the app came as (the Tauri CLI writes it into the program when it
  bundles): it replaces an AppImage file, and installs a `.deb` or `.rpm`
  with the system's package tool, with the administrator's rights. It asks
  through `pkexec` first; if that fails or is dismissed, it asks for the
  password in a Zenity or KDialog window (where one is installed) and
  passes it to `sudo`; last it tries `sudo` alone, which fails without a
  terminal. So dismissing the first prompt can bring a second. For an `.rpm`
  the app runs `pkexec rpm -U --nosignature` itself first
  (`crates/core/src/rpm.rs`), after checking the updater's signature, because
  Fedora 45 refuses a package without an RPM signature. It asks once: a
  dismissed prompt, one that ends without the right password, or a refusal by
  `rpm` stops the update. A mistyped password can be typed again in the prompt
  itself (GNOME's keeps asking, KDE's allows three tries). The plugin's steps
  follow only when the package couldn't be written to the temporary folder or
  `pkexec` couldn't be started. The manifest has an entry for each
  (`linux-x86_64-deb`, `linux-aarch64-appimage` and so on). A normal build
  doesn't, since that needs the key. The `latest.json` the app reads is made by
  the release workflow (`scripts/make-release-files.ts`). Until a release is
  *published* the address answers 404 and a check says it couldn't reach the
  update server: a draft isn't visible to it.

- **Update channels.** Settings → About → "Update channel" is Stable (the
  default) or Beta. Stable reads the address above, which follows GitHub's
  "latest" release and so never sees a pre-release. Beta reads
  `https://getmailboat.app/updates/beta/latest.json` (the same address with
  `beta/` before the file name, made in `src-tauri/src/updates.rs`), a second
  Cloudflare redirect rule (302) to
  `https://github.com/<owner>/<repo>/releases/download/updates-beta/latest.json`.
  That file is kept by `.github/workflows/update-channel.yml`: each time a
  release is published, pre-release or not, it copies the release's
  `latest.json` to the one release tagged `updates-beta` (created the first
  time), unless the channel already points at a newer version (runs can finish out of order, and an older release can be published later: `scripts/keep-newer-manifest.ts` decides), so a Beta install is offered the newest published release, and a
  finished release once it is newer than the test version in use. Versions
  compare as semver: `0.2.0-beta.1` < `0.2.0-beta.2` < `0.2.0`, and
  `0.2.0-beta.1` is *older* than an installed `0.2.0`, so a test version
  has to be numbered above what is installed. Choosing Stable again never
  installs an older version. The manifest isn't signed, so the channel gets no
  more trust than Stable: only an update signed by the app's key, for the
  version announced, installs.
- **Trying an update before shipping it.** See Releasing. It needs the second
  redirect rule above, in place once. Tried 2026-11-10: a hand-installed
  `0.2.0-beta.0` on macOS and Windows updated in the app to `0.2.0-beta.1`.

## Releasing

A release is a version tag. The workflow (`.github/workflows/release.yml`)
builds everything, checks it, and makes a **draft** GitHub Release; nothing is
public until the owner publishes the draft. There are two kinds:

- A **beta** (`v0.2.0-beta.0`) is a test version. It is marked as a
  pre-release on GitHub, so Stable installs never see it, and Beta installs
  are offered it (Settings → About → Update channel; see Updates). Use one to
  try a change, or the update path itself, on a real install before everyone
  gets it.
- A **stable** release (`v0.2.0`) goes to everyone.

Versions come only from Changesets, never by hand (`0.0.1` and `0.0.2` were
the two exceptions). The owner decides when to cut a release, and tags and
publishes it; an agent prepares the branch and says what is left.

**Where the repository is.** If `.changeset/pre.json` exists with
`"mode": "pre"` (or `"exit"`, between `pre exit` and `version-packages`),
the repository is in beta mode: `bun run version-packages`
makes the next beta, not a stable version. Leave beta mode only to ship a
stable release (below), and only when the owner says to.

**A beta** (the first beta of a version, or the next one)
1. Branch `changeset-release/<version>-beta` from an up-to-date `main`.
2. For the first beta of a version, run `bunx changeset pre enter beta`. For
   a later one, skip this: the mode is already on.
3. Run `bun run version-packages`. The pending changesets move into
   `.changeset/pre/`, `package.json` becomes `0.2.0-beta.0` (then `.1`, and so
   on), and `CHANGELOG.md` gets a section for that version, which becomes the
   release notes. Never edit the version by hand; curate the new section
   (see "Curating the release notes" below). A later beta needs at least one
   changeset added since the last one that asks for a release (a `patch` or
   more; an empty one doesn't): the archived ones in `.changeset/pre/` don't
   count again. If none was added, `version-packages` changes nothing, so
   there is no new beta. Read the version it wrote in `package.json`; that is
   the version, and the tag, of this beta.
   Then bring the version's What's new page up to date with what the betas
   so far have, with pictures and loops of the new features taken in demo
   mode (What's new pages, below): a beta shows the page of the version it
   leads to, so `0.8.0-beta.0` needs `website/whats-new/0.8.0/`.
4. Run `bun run check`, commit, and open a pull request (CI asks no changeset
   of a `changeset-release/…` branch). Merge it.
   Before tagging, check that the page is live: the newest "Website"
   workflow run on `main` passed (a merge that changes nothing in `website/`
   starts none), and
   `curl -sI https://getmailboat.app/whats-new/<version>/` (the version
   without its beta part) answers `200`.
5. Tag, build and publish (steps below), with the tag `v` plus the version
   from step 3 (`v0.2.0-beta.0`, then `v0.2.0-beta.1`, and so on). A tag
   that already exists is never moved or forced: make a new version instead.
6. After publishing, do the release's "On the first beta" items in
   `docs/ROADMAP.md`, if it has any: checks of features that only a release
   build runs, which the tests can't fully cover. Tick each one that passes;
   one that fails is a bug for the release.

While beta mode is on, every pull request still adds a changeset, as always.

**A stable release**
1. Branch `changeset-release/<version>` from an up-to-date `main`.
2. If the repository is in beta mode, run `bunx changeset pre exit`. Changesets
   then asks you to review the files in `.changeset/pre/`, which become the
   notes of the stable version, so keep only what that release should list.
   Don't commit this step alone: until step 3 has run, `.changeset/pre.json`
   says `"mode": "exit"` and the repository looks as if beta mode were off.
3. Run `bun run version-packages`. It makes `0.2.0` from every changeset,
   betas included, and writes the `## 0.2.0` section of `CHANGELOG.md`. It
   is the release notes: curate it (below) for people coming from the last
   stable version, with the betas' curated sections as the source of the
   wording, since it lists every changeset again. A feature improved over
   several betas is one entry, and a bug that only betas had isn't listed.
   Change the version in `README.md` (the notice near the top,
   `Version 0.2.1 is out, …`), and for a new major or minor version also the
   one on the home page (the chip at the top of `website/index.html`,
   `v0.2 · …`): `bun run check` fails until both match `package.json`.
   Finish the version's What's new page (What's new pages, below), from the
   curated notes, with pictures and loops for anything the betas didn't
   picture.
4. Run `bun run check`, commit, open a pull request, merge it.
   Before tagging, check that the page is live: the newest "Website"
   workflow run on `main` passed (a merge that changes nothing in `website/`
   starts none), and
   `curl -sI https://getmailboat.app/whats-new/<version>/` answers `200`.
5. Tag, build and publish (steps below), with the tag `v` plus the version
   from step 3 (`v0.2.0`).

**Curating the release notes** (on the release branch, after
`version-packages`, for a beta and a stable release alike)

`version-packages` writes one line per changeset, in no useful order, so the
new section reads as a list of pull requests. Rewrite that one section into
notes for people:

- Group the lines by topic under `###` headings, most interesting first:
  `New` (what people can do now), then the areas that changed (such as
  `Window and toolbar` or `Toybox and screensavers`), then fixes, then
  `Security and privacy`, then `Releases` (what comes with each download).
  Drop Changesets' `Minor Changes` and `Patch Changes` headings. A short
  bold lead (`**Print a conversation.**`) can start a new feature's line.
- Merge lines about the same thing into one, and say what they share once
  (one line for "every screensaver can be drawn in pixel art or ASCII art",
  not one per screensaver).
- Leave out a fix to a problem that no earlier release had, since people
  never saw it, and details only the change's author would notice. Check
  every line that describes a fix, however the changeset words it: read its
  roadmap entry and pull request for when the problem came in, and if they
  don't say, look at the code in the release before this one
  (`git show "v<version>:<file>"`). For a beta, that is the version before
  it, beta or stable. For a stable release, it is the last stable one (next
  item). If only part
  of a fix was in an earlier release, describe only that part (owner,
  2026-12-30: 0.7.0-beta.7's draft listed a freeze that came in after beta.6
  and was fixed before beta.7).
- Write a stable release's notes for someone who has only used the last
  stable version and never saw a beta (owner, 2026-11-29 and 2026-12-30):
  - One entry for each feature, describing it as it ships. A feature that
    came in one beta and was improved in a later one is not two entries: if
    it came in beta.0 and gained an option in beta.3, its one entry has the
    option in it.
  - No fix to a problem that only betas had. If a bug came in with beta.1
    and was fixed in beta.2, it is left out, though beta.2's notes rightly
    listed it. That includes a bug a beta caused in a feature the last
    stable version already had.
  - The betas' curated sections are where the wording comes from, not a list
    to join together. Before committing, go through the finished section
    line by line: for a fix or an improvement, check that the last stable
    version had the problem or the feature (`git show "v<version>:<file>"`).
    If it didn't, drop the fix, or move the improvement into the feature's
    entry.
  - Roll up only what the changesets show to be the same feature; when that
    isn't clear, keep the entries apart.
- Keep every change people can see or rely on, with its facts: names of
  settings and menus, shortcuts, defaults, platforms. Add nothing the
  changesets don't say.
- Change only the new section: never the version heading, the version in
  `package.json`, an older section, or the changeset files.
- Run `declauding`, then `unslop`, on the section (AGENTS.md → Writing for
  people), and `bun scripts/check-release-tag.ts v<version>`, which reads the
  section the release uses.

**Tag, build and publish** (the same for both)
1. Tag the merged commit on `main` and push the tag with the owner's GitHub
   login (an agent on the owner's machine does this when they say to):
   `git tag v<version> <commit> && git push origin v<version>`. The tag must be
   `v` and the version in `package.json`, and be on `main`; the workflow's first
   job fails in seconds otherwise, before any build.
2. The builds, the signing and the publish job then run without an approval.
   The builds take about 10 to 15 minutes. The publish job has none of the signing secrets.
3. The publish job checks every update signature against the public key in the
   app and for this version (and makes nothing if one is wrong), writes
   `latest.json` and `SHA256SUMS`, attests where the files came from, and makes
   the draft release. The release also carries a software bill of materials
   for each download, named after it: `<App>_<version>_universal.cdx.json`
   for the Mac app (both architectures' crates), `…_x64.cdx.json` and
   `…_arm64.cdx.json` for the Windows
   installers (CycloneDX: every Rust crate that platform's build ships or
   uses, and every JavaScript package, each with its hash; every shipped or
   optional one with its license, while a build-only package not installed
   on the Mac that makes the files can lack one). Each
   platform ships different Rust crates, so one file for all three would
   list crates a download doesn't contain. A read-only `sbom` job makes them
   with `scripts/make-sbom.ts`, on a Mac like every build; without all three
   the publish job makes nothing. CI makes them on every pull request that
   changes the app, so a shipped dependency without a license fails there
   first. To make them locally, on a Mac:
   `bun scripts/make-sbom.ts --version <version> --out <folder>`.
   Each build also puts the license texts of the packages it ships inside
   the app, as `THIRD-PARTY-NOTICES.txt` (in the app's Resources on the Mac,
   beside the program on Windows). `src-tauri/tauri.notices.conf.json` runs
   `scripts/make-notices.ts` to make the file for the target being built,
   and adds it to the bundle; the release, the test builds and
   `scripts/windows.sh build` all pass it. A package with no license file
   gets its license's standard text from `scripts/licenses/`; one whose
   license has none there stops the build. So does a license text holding
   a line of exactly 78 `=`, the line that starts each group in the file,
   since the app splits the file into groups at those lines. Just before bundling, `--verify`
   checks that the file was made for the target being built, and the
   release and test-build workflows check it again afterwards: in the
   finished app on the Mac, and on Windows in the copy beside the program
   (the installer reads the source file the first check covered). CI
   checks every download's notices on each pull request that changes the
   app (`bun scripts/make-notices.ts --check`). A local `bun tauri build`
   without that config makes an app without the notices. `bun tauri dev`
   and `bun run demo` on a Mac show them in Settings → General →
   Open-source licenses once the file has been made with
   `bun scripts/make-notices.ts --target aarch64-apple-darwin`:
   `scripts/dev-run.sh` copies it into the dev app when its first line
   names this Mac's target (screenshots of the sheet need this). Without it, the sheet says the list isn't in this
   build. Build one target
   at a time from a checkout: every target writes the same notices file,
   and two builds at once can bundle each other's.
4. Read the draft on GitHub (files, notes), then **Publish release**. Only a
   published release is what the update addresses redirect to. Publishing
   also runs `update-channel.yml`, which points the Beta channel at it.
5. Check the result: `curl -sI https://getmailboat.app/updates/latest.json`
   and `.../updates/beta/latest.json` each answer 302, and the file behind the
   one for this release's channel has its version. Then "Check for updates" on
   an install of that channel.
6. Stable releases only: submit the new version to winget (**winget**, below),
   and check a few hours later that the Homebrew tap has it (**Homebrew**).
   `bun run downloads packages` shows what both offer.

**Homebrew.** The tap `nwoolls/homebrew-tap` picks up a published stable
release by itself within six hours: its workflow
(`.github/workflows/update-mailboat.yml` in the tap) reads the latest release,
takes the Mac disk image's checksum from `SHA256SUMS`, tests the updated cask
and commits it. Run that workflow from the tap's Actions tab to update it at
once. It needs the disk image named `<App>_<version>_universal.dmg` and listed
in `SHA256SUMS`, so a change to either updates the tap's workflow at the same
time. Betas never reach it.

**winget.** Each stable release is submitted to winget (package
`nwoolls.Mailboat`) by hand, once the owner has published it. A job could run
on `release: published`, but it would need a
token that can open pull requests on Microsoft's repository
(`microsoft/winget-pkgs`): a classic token with `public_repo`, which could also
push to this repository. So the owner runs this on their Mac, signed in to
`gh`, with the version in place of `<version>`:

```
GITHUB_TOKEN=$(gh auth token) komac update nwoolls.Mailboat --version <version> \
  --urls https://github.com/nwoolls/mailboat/releases/download/v<version>/Mailboat_<version>_x64-setup.exe \
         https://github.com/nwoolls/mailboat/releases/download/v<version>/Mailboat_<version>_arm64-setup.exe \
  --release-notes-url https://github.com/nwoolls/mailboat/releases/tag/v<version> --submit
```

`komac` (`brew install komac`) takes the rest of the manifest from the
previous version, downloads both installers to work out their checksums, and
opens the pull request from the fork `nwoolls/winget-pkgs`. Microsoft's checks
and a moderator then merge it, usually within a few days, and `winget upgrade`
offers it after that. Betas are never submitted.

To see whether a version has been merged, run `bun run downloads packages`.
It prints the newest stable release, the versions Homebrew and winget offer,
and winget's open pull request if there is one. The download stats report
shows the same versions and pull request at the top, as of its last
snapshot. GitHub also emails the account that opened the pull request when
it's merged or a moderator asks for something, unless its notifications are
off. Check the day after submitting, since a request for changes waits for
an answer, and run `bun run downloads packages` before each stable release.
If winget is still a version behind when a new release is out, submit the
new one anyway: `komac update` needs the package to be there, not the
version just before.

The manifest depends on the installers' names
(`<App>_<version>_x64-setup.exe` and `…_arm64-setup.exe`) and on the
uninstall entry the installer writes (name Mailboat, publisher `nwoolls`),
so a change to either updates the manifest in the same release.

**Trying an update before shipping it.** Install the newest release by hand
once and set Update channel to Beta. Cut a beta numbered above it, as above.
Within a minute of publishing, "Check for updates" finds it; install it to
try the real path (download, signature check, restart) without a development
build. Betas after that arrive through the updater.

A run started by hand ("Run workflow") keeps the builds as artifacts and
publishes nothing, so the builds can be tried without a tag. Its builds carry the beta
paid client (or none, while its secret isn't set), even when started on a
stable tag.

**One-time setup** (repository settings, not in the code)
- Environment `release` must allow tags `v*` as well as `main`: `gh api -X POST
  repos/<owner>/<repo>/environments/release/deployment-branch-policies -f
  name='v*' -f type=tag`.
- An environment `publish`: admin bypass off, deployments limited to tags `v*`,
  and no secrets. Neither environment has a required reviewer.
- A tag ruleset, `version tags`, on `refs/tags/v*`: creating, updating and
  deleting are restricted, and the repository admin role can bypass it.

**Checking a download**
- `shasum -a 256 -c SHA256SUMS` in the folder with the files.
- `gh attestation verify <file> --repo <owner>/<repo>` says the file was built
  by this repository's release workflow from a given commit. The same
  attestation is on the release as files: `<App>_<version>.sigstore.json`
  (`gh attestation verify <file> --repo <owner>/<repo> --bundle <that file>`
  checks against it without asking GitHub) and `<App>_<version>.intoto.jsonl`,
  its signed statements, which OpenSSF Scorecard looks for. Both are made
  after the checksums, so `SHA256SUMS` doesn't list them.

### Trying a release

After a beta or a stable release is published, an agent tries it on the Mac
and in the Windows, Ubuntu and Fedora VMs (owner, 2026-12-30). It does what
it can on the owner's screen and asks the owner for the rest. What to try is
each roadmap item of the release that says it hasn't been tried, and what the
release's notes list. Findings go to the release's Bugs in the roadmap.

Rules:

- Ask before using the owner's screen, and say when it's free again.
- Never send an email from a real account. That covers reactions and
  calendar invitations, so the owner does those. Use demo mode for
  anything else that sends: it sends nothing.
- Ask before writing to a real account. A test calendar event is named as a
  test, has no guests, and is listed for the owner to delete.
- Never open the real mail cache from another program while the app runs, not
  even read-only: it crashes versions from 0.3.0 to 0.7.0-beta.7. Read a copy
  made while the app is closed.
- While the real app is open in a VM, never type there without first taking a
  picture that shows a window other than the real app's in front. The tool
  (below) only knows that the VM is in front, not which window inside it. A
  command meant for the terminal once went into the real app and saved a
  draft (2026-12-30).
- Pictures of real mail stay in the session's temporary folder and are
  deleted after the check.

**The tool.** `scripts/drive/drive.sh <pid> <command>...` clicks, types and
takes pictures (Mac only; the commands are listed at the top of
`scripts/drive/drive.swift`). Before a click or a key it brings the app to the
front, and it stops if it can't. It takes pictures whatever is in front. The
terminal needs Accessibility and Screen Recording in System Settings →
Privacy & Security. Places are in screen points. A full picture on a Retina
screen has two pixels per point in each direction, so halve a position read
from it. Take a picture before clicking, since lists move when mail arrives.
In the examples, `$T` is the session's temporary folder.

```sh
scripts/drive/drive.sh "$(pgrep -f 'mailboat --demo')" key:r wait:1200 'type:Sounds good' "shot:$T/reply.png"
scripts/drive/drive.sh "$(pgrep -x 'VMware Fusion')" key:cmd+n wait:1000 "shot:$T/windows.png"
```

Known problems, and ways around them:

- A date field takes one part at a time: click the month, type two digits,
  click the day, and so on, then click another field.
- In the Windows VM, the tool's first click after sending with Ctrl+Enter is
  often ignored. It isn't the app: by hand it works (owner, 2026-12-30).
  Click twice, and check which conversation is open before typing.
- In the Fedora VM, the tool's click on the app's taskbar icon did nothing.
  By hand it works. Start the app from the terminal: click the empty desktop
  and type `konsole`, which opens KDE's search.
- Before logging something odd as a bug, have the owner try it by hand.
- The answer to a demo reply comes about 14 seconds after sending: Undo
  send's wait, then 8 seconds. To wait for its banner, use
  `change:x,y,w,h,25` on the corner where banners appear (it gives up after
  25 seconds).

**On the Mac.** Quit the real app before trying the demo's notifications: the
two share an ID, and a button's press can reach the wrong one. Start the demo
with `open -n -a /Applications/Mailboat.app --args --demo`. A script can't
press the buttons on a banner. The owner says the buttons in Notification
Center can be pressed; that is still to be tried from a script.

**In the Windows VM.** The Mac's `cmd` is the Windows key.

1. Install the `arm64-setup.exe` file of the release (the VM is ARM).
2. Quit the real app from its icon by the clock (right-click, Quit).
3. In PowerShell, check the version, then start the demo (the `&` runs a
   path):

   ```
   (gi $env:LOCALAPPDATA\Mailboat\mailboat.exe).VersionInfo.ProductVersion
   & $env:LOCALAPPDATA\Mailboat\mailboat.exe --demo
   ```

4. The demo starts with "Keep running when the window closes" off, so closing
   its window quits it. Turn it on in Settings → General to try anything with
   the window closed.
5. `key:cmd+n` opens the notification center. "+N notifications" unfolds the
   app's notifications, and the arrow beside a notification's time shows its
   buttons. Earlier notifications of real mail are in the same list: use only
   the demo's. Don't press one from a demo that has quit.
6. If the tool's mouse doesn't reach the VM (nothing highlights under it),
   use keys. After waking the VM, wait about a minute before the first one.
   In the notification center, Tab three times, then Down, goes to the newest
   notification of the app at the top, and Enter presses it. From there, Tab
   goes to the arrow and then on to the buttons. `key:cmd+shift+v` goes to a
   banner while it's on screen.
7. To try a build without installing it over the release, copy its
   `mailboat.exe` into the VM and run it with `--demo`. Windows treats its
   notifications as the installed app's.

**In the Ubuntu VM.**

1. Install the `arm64.deb` file of the release, or update from the app, and
   check it with `dpkg -l mailboat`.
2. Quit the real app, then run `mailboat --demo >/tmp/demo.log 2>&1` in a
   terminal. Closing the window quits it, and Ctrl+Q does nothing.
3. A banner shows its buttons when the pointer is over it. Clicking the clock
   opens the notification list, where the arrow on a notification unfolds the
   app's notifications and shows the buttons. The list stays open after a
   button is pressed, and a second click on the clock closes it.
   A small blank page in the window's top left corner is VMware's, not the
   app's: it shows over other apps too.
4. To see whether something crashed, run `coredumpctl list`. Crashes from
   before 2026-12-30 are in `/var/log/apport.log`. `journalctl` shows when the
   app started from the dock and when it ended. Read only the stack trace: a
   memory dump can hold real mail.

**In the Fedora VM** (KDE).

1. Update from the app, or install the `aarch64.rpm` file with `dnf`, and
   check it with `rpm -q mailboat`.
2. Start the demo as on Ubuntu. The real app may open maximized, so its close
   button isn't where the demo's is.
3. A banner shows its buttons right away. The bell in the tray opens the
   notification list. When nothing is new the bell is hidden: click the arrow
   beside the clock, then Notifications. The View button does what a click on
   the notification does on other systems. Earlier notifications of real mail
   are in the same list, and it shows only a few until "Show more" is
   clicked.

**What to check for notifications**, on each system: Archive, Mark as read
and Reply, once with the window open and, on the Mac and Windows, once with it
closed (on Linux, closing it quits the app); the same from the notification
center; and a click on the notification itself, on the
banner and in the notification center, which can differ.

### What's new pages

From 0.7.0, every version has a page on the website,
`website/whats-new/<major>.<minor>.<patch>/index.html`, served at
`getmailboat.app/whats-new/0.7.0/`. The app shows it in a sheet in its
window: the update notice's What's new shows the version it offers, and the
first start after an update shows the version now running, unless that's
turned off in Settings → About (a beta shows the page of the version it leads
to, on every beta; a start that can't find the page tries again at the next). So the page has to be on the
site before a release or a beta reaches anyone, unlike the rest of the
release docs.

- The release session writes or updates it in the version pull request,
  for each beta and for the stable release (A beta, step 3; A stable
  release, step 3), along with the rest of its work there:
  - curate the release notes;
  - go through everything the page mentions, the smaller changes
    included, and check that each can be shown in demo mode
    (`bun run demo`). The feature's own pull request should have seen to it
    (Demo mode, above). Where one still can't, make it showable in the same pull
    request: made-up data in `demo/mail.json`, or a demo-only path in the
    code where the real one would show the computer's own files or need a
    real service (0.7.0's Import Mail… picks a made-up export, and the
    demo's Gmail paces the import so its progress can be seen). Pictures
    and the trailers depend on it, whether or not this version pictures
    the item;
  - take screenshots and loops in demo mode where a picture helps
    (`scripts/screenshots/README.md`), and add each one to `gallery.sh`
    so a later release can take it again;
  - put the text and pictures on the page.

  Each beta adds what it brings, so the page and its pictures are complete
  by the stable release. The website deploys when that pull request merges,
  and the page must be live before the tag (step 4 of A beta and A stable
  release says how to check). `bun run check:website` fails when `package.json` holds a
  version (or a beta of one) from 0.7.0 on that has no page.
- It is more than the changelog: headings, a few sentences for a bigger
  feature, the release's pictures and loops where they help, and a
  "Smaller changes" list. Pictures go in the page's folder, and so do
  loops, as animated WebP images (`<img>`), not videos: the app shows the
  page in a frame without scripts, where an image's animation plays and a
  video doesn't (`check:website` refuses a `<video>` there). To make one
  from a demo-mode clip, take its frames with `ffmpeg` and join them with
  `img2webp -loop 3 -lossy` (Homebrew's `webp`): it plays three times and stops on its last frame, since a reader can't pause it in the sheet. Give each loop a still for people who ask for less motion, with no script: `<picture><source media="(prefers-reduced-motion: reduce)" srcset="still.webp" /><img src="loop.webp" alt="…" /></picture>`. There's no zoom on a picture in the app, so
  size each to read at the sheet's width: a whole-window shot is too small
  there, so crop to the part that shows the feature, from the full-size
  capture (`scripts/screenshots/README.md`). Start from an earlier version's page. It says
  only what the version does, in the same words for both routes (paid and
  free), and pictures only demo mode.
- The release docs pull request after the stable release (below) reuses
  the page's pictures, loops and wording for the feature cards,
  `docs/FEATURES.md` and the README, rather than taking its own.
- It has no site header: the app's sheet shows the version and a close
  button above it. The site's other pages refuse to be framed, so every link
  from a What's new page that leads elsewhere opens in a new window
  (`target="_blank" rel="noopener"`); `check:website` checks that, and that
  `website/_headers` lets only the app's window, and the dev server for a
  development build, frame `/whats-new/*`.

### Release docs

While a release is being built, everything people see about it outside the
app waits for the release in one draft pull request (owner, 2026-11-29;
#272 did this for 0.4.0), except the three changes listed below. The website deploys when its changes merge, and
its download buttons give the latest release, so a feature card or a
policy line for a feature that isn't released yet would describe something
the app people can download doesn't do.

**What goes in it, and only in it:**
- the website: the feature cards on its home page, the privacy policy
  (`website/privacy.html`), other pages (not the What's new pages, above),
  and the images in `website/images/`
- `docs/FEATURES.md` (the features gallery), and the README's pictures and
  text about features
- the pictures in `docs/images/` (the gallery's screenshots, the README's
  main picture and GitHub's social preview) and the short looping videos in
  `docs/images/loops/`
- the trailers (`video/`)

**What a feature's pull request carries:** the code and its tests, the text
the app shows (Settings → Privacy included, since it ships with the code),
its changeset, `docs/ARCHITECTURE.md`, and its roadmap item. It doesn't
touch anything in the list above, with the two exceptions below. Instead
it adds a line to the release's "Release docs" item in `docs/ROADMAP.md`,
saying what the docs need: a card, a policy line, a FEATURES.md section, a
picture, a loop.

Three changes don't wait for the release docs pull request. A check in CI
compares them with the code on `main` or with `package.json`, so they change
in the same pull request as that code or version, and go live on the site
when it merges, before the release:
- A change to the Google permissions the app asks for (`SCOPES`), to a
  default the policy states (an entry in `CLAIMS`, `scripts/policy.ts`) or
  to behavior it states (an entry in `BEHAVIORS`) updates the policy in the
  feature's pull request: `bun run check:website` compares
  `website/privacy.html` with the code and fails CI when the two disagree.
  `check:website` also fails when a function that `BEHAVIORS` pins changes, even if the policy is still true: reread the sentence and
  update the pin in the same pull request.
- The version notice in `README.md` and the version chip on the home page
  change in the release's own version pull request (Releasing → A stable
  release, step 3): `bun run check:readme` and `check:website` compare them
  with `package.json`.
- The version's What's new page is written in the release's version pull
  request, for each beta and for the stable release (What's new pages,
  above): `check:website` fails when the version in `package.json` has no
  page.

**How it runs:**
1. When the owner says to, an agent session of its own (not the one
   building a feature) branches
   `release-docs-<version>` from `main` and opens a draft pull request,
   with an empty changeset (it changes nothing the app does).
2. It works through the "Release docs" item as features merge to `main`.
   From 0.7.0, its pictures, loops and wording come mostly from the
   version's What's new page, which the release sessions build (What's new
   pages, above); where it needs a picture the page doesn't have, it is
   taken of the merged features in demo mode
   (`scripts/screenshots/README.md`). It rebases on `main` as it goes.
   Before it merges, each claim and picture is checked against the
   release's tag: a feature merged to `main` after the tag was cut goes to
   the next release's docs.
3. Reviews follow the usual review rounds (`AGENTS.md` → Pull requests). The
   policy and the cards must say only what the code does, as `bun run
   check:website` partly checks.
4. It merges only after the owner publishes the stable release (a beta
   doesn't count: the site's download buttons link to the latest stable
   release), and then the release docs session ticks the release's
   "Release docs" item in `docs/ROADMAP.md`. Anything
   left for later is said in its description: a picture to retake, or
   GitHub's social preview image, which is uploaded again by hand in the
   repository's settings.

## Versions and the changelog

The version is written once, in `package.json` (`0.x` until the owner calls
it 1.0). Rust reads it at build time (`mail_core::brand::VERSION`) and
`tauri.conf.json` points at it, so nothing else needs editing. A
pre-release version (`0.2.0-beta.0`) can't be built into a Windows MSI
(Tauri rejects a pre-release tag that isn't a number up to 65535), so Windows
builds only the NSIS installer (`bundle.targets` in
`src-tauri/tauri.windows.conf.json`), which is also the only one released.
That installer and the macOS bundle both take the tag: checked 2026-11-10,
when `0.2.0-beta.0` updated in the app to `0.2.0-beta.1` on both.

Each pull request adds a changeset, a small file in `.changeset/` made with
`bun run changeset` (`--empty` when people won't notice the change); CI
fails without one. At release, `bun run version-packages` turns the
changesets into the next version and a `CHANGELOG.md` entry; that release
pull request (branch `changeset-release/…`) and Dependabot's are the two
kinds CI doesn't ask a changeset of. Never edit the version by hand. The new
`CHANGELOG.md` section is curated on the release branch (Releasing →
Curating the release notes); older sections stay as they were. Details:
`.changeset/README.md`.

## Download stats

`bun run downloads report` takes a snapshot of the download counts GitHub
keeps for every file on a release, writes a report page and opens it:
update checks a day (an estimate of the copies in use), installer and
update downloads over time, and totals by release. It fetches only public
release data, and needs no sign-in (`GITHUB_TOKEN` or `GH_TOKEN` is used if
set). Each kind of count has one color on every chart: installs blue,
updates orange (dashed in the line charts), update checks aqua. The
page has three switches at the top, all off at first. "Betas" adds test
versions' downloads; the Beta channel's update checks count either way,
since beta testers' copies are in use too. "System" and "Processor" split
the downloads by macOS, Windows and Linux, by x64 and Arm, or by both, with
a chart per group on one scale and totals per group. Update checks can't be
split, since every copy reads the same `latest.json`. The Mac app has been
universal since 0.5.0, so its downloads since then have a group of their
own, "Universal".

GitHub keeps only running totals, so the history is the snapshots. Run
`bun run downloads schedule` once to take one every day at 9:00 (launchd;
if the Mac is asleep then, it runs on wake), from the checkout you want it
to keep running: it runs the script where it is when scheduled, so use the
main checkout, not a worktree. Each snapshot also rewrites the report, so
a report left open in the browser shows the new day when reloaded.
`bun run downloads snapshot` takes one by hand, `report --offline` makes
the page without fetching, and `unschedule` stops the daily one. Snapshots, the report and the job's log
live in `~/.config/mailboat/download-stats/` (`DOWNLOAD_STATS_DIR` moves
them), never in the repository.

The counts, as `scripts/downloadStats.ts` reads them:

- **Update checks** are downloads of `latest.json`: the website redirects
  the app's check to the newest release's copy, and the Beta channel's to
  the `updates-beta` release's. The app checks about 30 seconds after it
  starts and then daily, so checks a day is close to the copies in use
  each day; a copy restarted during the day counts more than once, and one
  with automatic checks off isn't counted. A test version's own
  `latest.json` is left out: only the release workflow reads it. A new
  beta replaces the Beta channel's `latest.json`, so the checks the old one
  got since the last snapshot are lost and that day reads low.
- **Installer downloads** are the version-free names the website's buttons
  link to, and the versioned disk image.
- **Update downloads** are the Mac app's `.app.tar.gz` and the versioned
  Windows installers and Linux packages (AppImage, `.deb`, `.rpm`), which
  the updater fetches. Someone picking a versioned one from the release
  page counts here too.

GitHub doesn't say who downloaded a file, so the report leaves out the
downloads that the counts show weren't a person or an update
(`withoutBots`), and says at the top how many that was:

- Something downloads every file of each release, signatures and bills of
  materials included. A release's typical count for those files comes off
  each of its files with a version in the name or a signature.
- The updater offers only the newest version of a channel. Downloads of an
  older version's update files are left out, since they come from winget,
  mirrors or scanners.
- winget uses the same versioned Windows installers as the updater. While it
  offers the newest version, all Windows downloads of those files are left
  out, real updates included.

Tests by hand and bots that download the website's installers still count.
Downloads from before the first snapshot can't be dated, so only the first
rule applies to them. The snapshots keep GitHub's own numbers, so a changed
rule applies to the whole history.

The charts show whole days. Snapshots less than 20 hours apart are joined,
and downloads since the last full day of snapshots are in the totals but not
yet in the charts.

## Files on your Mac

| What | Where |
|---|---|
| Mail cache (SQLite) | `~/Library/Application Support/com.nwoolls.mailboat/mail.sqlite3` |
| OAuth client file | `~/Library/Application Support/com.nwoolls.mailboat/google-oauth-client.json` |
| Sign-in tokens | macOS Keychain, service `com.nwoolls.mailboat` |
| Sync log | `~/Library/Logs/com.nwoolls.mailboat/sync.log` |
| AI summaries | In the mail cache (`ai_summaries`: the summary text, so it isn't generated twice) |
| AI usage | In the mail cache (`ai_usage`: sizes only, never prompts or answers) |
| AI apps' socket | `~/Library/Application Support/com.nwoolls.mailboat/mcp.sock` (while Mailboat runs) |
| AI apps' requests | In the mail cache (`mcp_log`: what was asked, never content; 30 days) |

## Files on Linux

| What | Where |
|---|---|
| Mail cache (SQLite) | `~/.local/share/com.nwoolls.mailboat/mail.sqlite3` |
| OAuth client file | `~/.config/com.nwoolls.mailboat/google-oauth-client.json` |
| Sign-in tokens | The desktop's keyring (Secret Service), service `com.nwoolls.mailboat` |
| Sync log | `~/.local/share/com.nwoolls.mailboat/logs/sync.log` |
| AI apps' socket | `~/.local/share/com.nwoolls.mailboat/mcp.sock` (while Mailboat runs) |

`~/.local/share` and `~/.config` are `$XDG_DATA_HOME` and `$XDG_CONFIG_HOME`
when those are set. Everything else is in the mail cache, as on the Mac.
