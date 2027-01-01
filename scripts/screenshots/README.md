# Screenshots

How the pictures in `docs/images/features/` (and the README's hero images) are
made, so they can be made again. They are macOS only, and they are pictures of
**demo mode** (made-up people and mail), never of a real mailbox.

The window sits over a picture (a sunset for dark, macOS's own Sonoma for
light), so its see-through parts show something nice instead of whatever is on
the desktop. Each shot is 1600x900 (16:9): good for the README and for a post.

## One-time

- Xcode command line tools (the Swift compiler), `bun`, Playwright's Chromium
  (`bunx playwright install chromium`, which draws the sunset), and Python 3 with
  Pillow (`optimize.py`). The loops also need `ffmpeg` (`brew install ffmpeg`).
- A main display with room for the 1424x820 window below the menu bar, at
  any scale: a 2560x1440 monitor or a laptop's own screen. `geometry.sh`
  works out where everything goes. On a big display the window sits at
  640,300. On a smaller one it is centered, and the part of the 1600x900
  shot that falls off the screen is filled in from the same wallpaper
  (`fit.py`). A Retina capture is scaled to 1600x900, and its full-size
  capture stays in `$OUT/capture.png` (stills) and
  `$OUT/loops/<name>-raw.mov` (loops), for crops that need to stay sharp. When the main display is a 1x monitor
  and a Retina one is beside it, `SHOT_DISPLAY=1` (its number, the main one
  being 0) before each script uses that display instead.
- macOS permissions for the app that runs the scripts (Terminal, iTerm, an
  editor): **Screen & System Audio Recording** (to capture) and
  **Accessibility** (to click and type). Keys, clicks and window moves go
  through the compiled helpers (`ui`, `click`), not System Events: on macOS 27
  `osascript` may not get the Accessibility permission of the app that runs
  it, while the helpers do. The screen must be on and unlocked. If a capture says "could not create
  image", the entry in Settings may be stale (the app was rebuilt): remove it
  and add the app again.

## Each time

```sh
bun run demo                              # the demo app, with its update notice off (below); wait for its window
OUT=/tmp/shots scripts/screenshots/build.sh   # the helpers and the two wallpapers
OUT=/tmp/shots scripts/screenshots/place.sh   # puts the demo window in its spot
OUT=/tmp/shots scripts/screenshots/gallery.sh dark     # every picture but hero and codes (below), dark
OUT=/tmp/shots scripts/screenshots/gallery.sh light    # the same, light
OUT=/tmp/shots scripts/screenshots/gallery.sh dark rules vacation   # just some
OUT=/tmp/shots scripts/screenshots/gallery.sh dark loop_bubbles loop_swipe loop_koi loop_jellyfish loop_categories loop_email_menu loop_saved_searches loop_search_options loop_reader_keyboard loop_reply loop_templates loop_compose_image   # the loops
OUT=/tmp/shots scripts/screenshots/gallery.sh dark loop_write_with_ai   # on a fresh demo of its own
OUT=/tmp/shots scripts/screenshots/gallery.sh dark loop_unsubscribe loop_import   # each changes the demo's mail, so start a fresh demo first
```

The demo offers a made-up update about 20 seconds after it opens, and the
notice would sit over every picture: start the demo with the app's
`<prefix>_DEMO_UPDATE_AFTER=off` before `bun run demo` (the full name is in
docs/DEVELOPMENT.md → Demo mode). For a picture of the notice itself, start it
without that (or with `=5` to have it sooner).

Wait for the sign-in code (about 45 seconds after the demo opens) before a run:
its email arrives at the top and moves every row down one, so an earlier click
opens the wrong conversation.

Take each AI picture, and the AI loop, on a fresh demo: the writing assistant
leaves a draft reply behind, and the app's undo brings back only the latest
archived conversation. The sign-in code pictures need the popup that arrives
about 45 seconds after the demo opens: run them, and the main picture
(`hero`), with `KEEP_TOAST=1` right then, since every other feature
dismisses it.

A run starts by clicking the first account's Labels list, which opens it on a
fresh demo (the toys need it open) and would close one already open. Set
`LABELS_OPEN=1` to skip that click: on a demo that has had a run, and for the
main picture, which shows the list closed:

```sh
KEEP_TOAST=1 LABELS_OPEN=1 OUT=/tmp/shots scripts/screenshots/gallery.sh dark hero codes
```

The demo's background task, if an agent started it, may end at its time
limit; start it with the longest limit, and take everything that needs a
fresh demo in one go.

While it runs, the **main display is in use**: a picture window appears behind
the app for a few seconds per shot, and the script clicks and types at screen
positions. Leave that display alone (or move your windows off it).

Then **look at every picture**. Nothing from a real desktop or a real mailbox
may go into the repository, and a local path (a username) must not show: the
"AI apps" page prints the command path of a dev build, so that shot is scrolled
to keep it below the fold.

```sh
OUT=/tmp/shots scripts/screenshots/install.sh   # into docs/images/features/, sRGB
```

Then make the website's copies (WebP, needs `brew install webp`) and commit
what it writes to `website/images/`:

```sh
scripts/build-website-images.sh
```

The main picture (`hero`, 1504x900, the README's and the website's) is the
unified inbox with "Lisbon in May?" open and the sign-in code popup;
`install.sh` puts it in `docs/images/` beside the icon.

GitHub's social preview (`docs/images/social-preview.png`, 1280x640) keeps
its left half (icon, name, tagline), laid out by hand once, and takes the new
dark main picture on the right; the owner then uploads it in the repository's
settings:

```sh
python3 scripts/screenshots/social.py docs/images/hero-dark.png docs/images/social-preview.png
```

## The pieces

| File | What it does |
|---|---|
| `geometry.sh` | Where the window and the shot go on the main display (sourced by the others) |
| `fit.py` | Makes the 1600x900 picture from the part of the shot that was on the screen, in points |
| `ui.swift` | Keys, typing, bringing the demo forward and placing its window, without System Events |
| `screen.swift` | The main display's size, the room below the menu bar, and its scale, for `geometry.sh` |
| `build.sh` | Compiles the helpers, draws the sunset (`wallpapers/sunset.svg`) and takes a frame of Sonoma |
| `place.sh` | Finds the demo (the process started with `--demo`, never an installed copy) and puts its 1424x820 window where `geometry.sh` says |
| `shoot.sh` | One picture: backdrop window, pointer out of the way, region capture |
| `gallery.sh` | One function per feature: the clicks to get there, then `shoot` |
| `install.sh` | Copies the pictures and the loops into the repository; each PNG is recompressed without changing a pixel (`optimize.py`) and carries the plain sRGB profile |
| `social.py` | Puts the new dark main picture into GitHub's social preview |
| `click.swift` | A real click with a click count, which WebKit needs to fire `click` (`pclick` in `gallery.sh`) |
| `find_button.py` | Finds the writing assistant's Replace button by its color, in the right-hand strip of the window |
| `find_dots.py` | Finds the accounts' color dots in Settings → AI, so the writing-style boxes and the AI apps rows are found wherever the page's scroll lands (it changes as rows load) |
| `find_draft.py` | Tells whether a new message was left open or minimized, so `gallery.sh` stops before it shows in a picture |
| `backdrop.swift`, `windows.swift`, `mouse.swift`, `scroll.swift`, `drag.swift`, `swipe.swift`, `frame.swift`, `render.mjs` | Small helpers: a picture behind the window, window positions, the pointer, scrolling, a hand-like drag, a trackpad swipe, a frame of a video wallpaper, an SVG to PNG |
| `perform.swift` | Uses the app like a person: the pointer travels to each spot and text is typed at an uneven pace. Loops play their steps through it (`person` in `gallery.sh`), and trailer takes are recorded with it (`take`) |
| `sky-day-to-night.patch` | For the trailer's sky take only: the Sky toy holds an afternoon for 12 seconds, runs to night in two and stays there. The app itself follows the computer's clock. Apply it, start the demo, take `take_sky`, and take it out again (below) |
| `hover.swift` | Glides the pointer with real mouse-moved events, so the page sees a hover (`mouse` only warps it): an email's header buttons, the person card (`hover` in `gallery.sh`) |
| `pictures/` | Made-up pictures the gallery puts into the app: `leaf-bag.svg`, pasted into a reply for `compose_image` |

## The sky from day to night

The Sky toy shows the time on the computer's clock, so a take that goes from
day to night needs a changed demo:

```sh
git apply scripts/screenshots/sky-day-to-night.patch      # then start the demo, build.sh, place.sh
OUT=/tmp/shots scripts/screenshots/gallery.sh light take_sky
git apply -R scripts/screenshots/sky-day-to-night.patch   # never commit the change to src/
```

## Adding a feature

Add a `feature_<name>` function to `gallery.sh` (use `settings <page>`,
`pclick x y` in the window's own coordinates, `sclick x y` in shot coordinates,
`key`, `scrolldown`, then `shoot <name>`; a loop uses `record <name> <most seconds> <command>`),
add its name to the `features` list, and run it for `dark` and `light`. To find positions, capture just the app's
region of the window (`screencapture -R <WX>,<WY>,1424,820 /tmp/w.png`, with
`WX` and `WY` from `geometry.sh`; halve a Retina capture) and read them off
the picture: a point at (x,y) there is `pclick x y`. (The
older `click` uses window-capture coordinates and lands 10px low; it is
fine on big targets and missed small ones such as a row's ⋮.)

Demo mail is the only mail a picture may show, and what it shows must
match that mail: the demo's rows have written summaries (`summary` in
`demo/mail.json`) because the on-device model, asked live, sometimes wrote
lines the email doesn't support (a made-up code, its own field labels). Give
a new conversation one if its row shows in a picture, and check it against
the email's text.
Native dialogs show the real Mac (the print sheet names the printer), so
they stay out of the pictures.

A card that shows only while the pointer rests on something (the person
card) needs `KEEP_POINTER=1` on its `shoot`: a capture never draws the
pointer, and moving it away would close the card. `compose_image` puts
`pictures/leaf-bag.svg` on the clipboard to paste it, so whatever was on the
clipboard is gone after a run. The licenses picture needs the notices file
in the dev app: run `bun scripts/make-notices.ts --target
aarch64-apple-darwin` before starting the demo.
