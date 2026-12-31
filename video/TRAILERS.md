# Trailers

How the trailers are put together, and how to make them again when the app's
screens change. They run at 60 fps, cut to a music track's beats. The main
trailer is about 77 seconds, the release trailer about 75, and the themed ones
about 28 each. Every picture in them is demo mode: made-up people and mail,
never a real mailbox.

| Composition | What it shows | Code |
|---|---|---|
| `Trailer` | The main trailer: the inbox, a reply written with AI, a Todoist task, the keyboard, Unsubscribe, the warning about a suspicious sender, search and the command palette, the sky toy | `src/trailer/Trailer.tsx` |
| `TrailerToybox` | Inbox Zero: bubble wrap, the pond, ASCII art, screensavers, the Toybox settings, the sky | `src/trailers/Themed.tsx` |
| `TrailerGmail` | Gmail features: label colors, rules, the vacation responder, invitations, Send again, outside recipients | `src/trailers/Themed.tsx` |
| `TrailerFast` | Search, swipes, shortcuts, the keyboard settings, the command palette, appearance | `src/trailers/Themed.tsx` |
| `TrailerRelease` | What's new in a release (now 0.7): Unsubscribe and Subscriptions, To Reply, reactions, tasks, events, Move to, find, import, the warning about a suspicious sender, contact photos | `src/trailers/Release.tsx` |

Render one from this folder (`video/`) with
`bunx remotionb render src/index.ts Trailer out/trailer.mp4 --scale=2` (about
15 minutes in 4K), or preview it with `bun run studio`. The music and the takes
described below are not in git, so a fresh checkout can't render a trailer
until they are made. The other commands here run
from the repository's top folder.

`video/render-trailers.sh Trailer TrailerRelease` renders the ones you name (all five when you name none)
and writes the copies used outside this folder: a 1440p MP4 of each in
`website/video/` (the website's
"Watch the trailer" button plays `trailer.mp4`; docs/FEATURES.md and the
README link to them on the website), and the main trailer's end card as
`website/images/trailer.webp`, the video's poster and the picture a shared
link shows. It first checks that the music and the takes are there, and
makes the backdrops with `backdrops.sh` (the light one is a frame of
macOS's Sonoma wallpaper, made on each computer and never committed; a
direct Remotion render needs it too). Watch each one before committing. The trailers'
length is typed by hand on the website's button (such as "0:28") and in the
README's and FEATURES.md's links (such as "28 seconds"); `bun run check:website` reads each
video's length from the file and fails until those match it, to the second.

Many shots are of one demo conversation, "Lisbon in May?" (called Lisbon
here): Maya Chen planning a trip, five emails long, with a summary and an
attachment.

## The look

A trailer mixes two cameras and uses each where it fits (owner, 2026-12-31).
The main and the release trailer do. The three themed ones are older and use
only the tilted camera: follow these rules when one is made again.

| Camera | Use it for |
|---|---|
| **Tilted**: the window at an angle, turning slowly | The intro, the outro, and a feature shown as a still, where nothing on screen is used |
| **Flat**: the window head-on, the camera going to what is being used, with a drawn pointer | A feature shown by using it: a click, typing, a menu, a result |

Decide for each feature: if the trailer shows someone doing it, use flat; if
it shows a screen to look at, use tilted. Don't put more than two tilted
views in a row, and don't turn the window while the pointer is working.

The flat camera is modeled on the trailer in HyperFrames' README
(<https://github.com/heygen-com/hyperframes>) and that repository's notes on
motion.

### The flat camera

Each feature is one small task, shown from start to result:

1. **Wide.** The window is in view for about a beat, so people see where
   they are. The pointer sets off.
2. **Close in** (`travel`, half a beat to a beat). The camera follows the
   pointer to the control and gets there first. Zoom until the control and the
   words around it are easy to read on a phone: usually 2 to 3 times.
3. **Hold.** The camera stands still while the pointer clicks or the text is
   typed, and for about half a second before the result.
4. **Go to the result.** Move along the window to it, or pull back when it
   changes more than one place.

Rules:

- **No turns within a task.** `rx`, `ry` and `rz` stay 0 from its wide view to
  its result. Going from a tilted view to a flat one, straighten the window as
  the camera moves in.
- **Every move has a reason on screen:** the pointer goes somewhere, a click
  opens something, or a result appears. If nothing happens, the camera
  doesn't move. No slow drift to fill time.
- **Moves are quick, holds are still.** A move takes 0.3 to 0.7 seconds
  and eases both ways. Motion blur comes from `CameraMotionBlur`, so it shows
  only while something moves.
- **Go on from where the last feature ended** when both are in the same
  window: cross to the next control instead of cutting. When the screen has to
  change, let a click do it: zoom into the button until it fills the screen
  (`through`), and open the next view from there. Use three or four kinds of
  change in a trailer, and a plain cut for no more than a third of them.
- **The pointer is drawn.** Record the take without the Mac's pointer and give
  its track to the shot (`track`): the drawn one then goes where the real one
  went and clicks when it did. It shrinks a little as it clicks; don't add
  rings or bounces.
- **Captions sit along the bottom** (`low` on the caption) and don't move once they are in. Keep
  what the camera shows above them (`y: -90` or so). A caption stays for the
  whole task, at least half a second plus 0.3 seconds a word.
- **Use 2x sources.** Record the task in one take on a Retina screen. A 1x
  gallery picture goes soft past about 1.3 times, so keep it for wide views,
  and never use a loop's published MP4 in a flat view: it is already compressed.
- **Check the motion before the render.** The mockups below show framing
  only. For a new kind of move, render that part and watch it.

### Use the app like a person

Takes and loops show someone using the app, not a script (owner, 2026-12-31).
Record them with `scripts/screenshots/perform.swift`, which plays a whole list
of steps in one go: the pointer travels and slows down before it clicks, and
text is typed at an uneven pace. Never record steps that warp the pointer
(`mouse`, `click`) or send a whole text at once (`ui type`).

- Find every position before the recording. Nothing is looked up during it.
- Pause only where a person would: about a second to read a short dialog, and
  the time the app needs to answer. If a wait shows on screen and says
  nothing, shorten it.
- Start with the pointer resting where someone would leave it, such as over the list.

### Resolution

Render trailers in 4K (`--scale=2`), 60 fps. The website's copies are 1440p;
the 4K master is for places that take it, such as YouTube. Small text looks
rough in a 720p copy at a low bitrate, so don't go below that (owner,
2026-12-31).

## Mockups before rendering

Every new trailer, and every change to a trailer's shots or captions, starts
with mockups the owner approves before anything is rendered (owner,
2026-12-15). A full 4K render takes about 15 minutes a trailer, and wording
is cheaper to change on a still.

1. Plan the cards: one card per view (each feature's view, the opening's
   caption and anything drawn over the window). For each, write down the picture or loop and the
   moment of it shown, where the camera closes in, the eyebrow and the
   title, and how many bars it holds.
2. Make a still of each card as it will look once it has landed, with
   `bunx remotionb still src/index.ts <Composition> <out.png> --frame=<n>`
   (a frame late in the view, after the caption is in; for a flat view, one
   for each spot the camera stops at), and put them on one page in order with each card's wording and length beside it.
3. Show the page to the owner and change the wording, the framing or the
   order until they approve each card. Then render.

## The parts of a trailer

`src/kit/TrailerKit.tsx` holds what they share: the window, the camera, the
captions, the flip from dark to light and the end card. A trailer is a
`TrailerSpec`, which lists:

- `shots`: what the window shows from which frame, in which theme, and for a
  take of someone using the app its `track`, which draws the pointer. A shot
  is a picture or a loop in the feature gallery's 1600x900 layout, where the
  window sits at 87,39 and is 1426x822 (its frame is 1424x820 at 88,40; the
  one-pixel outline makes the difference). Only the window is shown, so its
  surroundings in the picture don't matter.
- `moves`: the camera. For a flat view, write each move with `travel` or
  `through`. For a tilted one, `view()` makes one cut on a downbeat, a move in
  over a beat and a half, and a slow drift until the next view. A view is
  given as a spot in the window (`fx`, `fy`, in window pixels: a point in a
  1x gallery picture minus 87,39; halve a point in a 2x take first), a zoom (`s`), turns (`rx`, `ry`) and a
  shift on screen (`x`, `y`; `x: 300` keeps the window right of the
  captions).
- `captions`: a small label over a title, each with when it comes in and
  when it has left.
- `flip`: the frame where the light half opens.
- `endBar`: the end card's first bar. The end card is the same in every
  trailer, except for how its icon arrives (`mark`): `pop`, the sails and
  hull springing in over the drawn outline (the default), or `fold`, a sheet
  of paper folding into the boat (`src/kit/PaperBoat.tsx`): in half, the top
  corners down into the sail's halves, the bottom strip up into a hat, and
  the hat opened into the icon as the tile fills, on the end card's first
  bar.

Times are written in bars and beats with `at(bar, beat)` from the trailer's
grid (`src/kit/grid.ts`), so they follow the music.

A feature shown by using it is a **task** (`src/kit/task.ts`): a take, the
pieces of it to play (waits are cut out between them, and one can play a
little faster), where the camera stops and when, and the captions. All of that
is written in the take's own seconds, and `task()` puts it on the bars. It
stops with an error when the pieces are too short for the bars. The tasks are
in `src/kit/tasks.ts`, shared by the main and the release trailer.

## The music

The track is "80s Chillwave Dreamy Outrun" by Osynthw, from Pixabay, under
the Pixabay Content License. That license allows its use in a video but not
sharing the file on its own, so it is not in git: download it from
<https://pixabay.com/music/upbeat-80s-chillwave-dreamy-outrun-345498/> and
save it as `public/music/80s Chillwave Dreamy Outrun.mp3`. The page marks
the track as registered with YouTube's Content ID, so a video posted there
may get a claim; Pixabay says one can usually be cleared by showing its
license.

What the timing depends on: 93 BPM (92.98), the
first downbeat at 0.666 s, the beats coming in on the track's bar 5
(11.0 s), a hit on bar 8 (18.75 s) followed by a bar with no beat, and the
full groove from bar 9 (21.31 s). Every trailer starts on the track's bar
3 (`startBar`). For the themed ones, 11 bars long (`src/trailer/beats.ts`):

| Trailer bar | Music | What goes there |
|---|---|---|
| 1–2 | The end of the soft opening | The opening: the inbox rises in and holds |
| 3 | The beats come in | The first feature |
| 4–5 | | Features |
| 6 | The hit, then the hold | A feature that can hold still |
| 7 | The groove comes in | The flip to light |
| 8 | | The last feature |
| 9–11 | | The end card, then a fade |

The music comes up over its first 80 ms, since it starts mid-track, and goes
out over the last bar on a curve (the square of a straight fade), which
sounds even to the ear; a straight fade stays loud and then drops at the end
(`musicVolume` in `src/kit/TrailerKit.tsx`).

To use another track, measure it as this one was: the BPM and the first
downbeat from the beats, and each section's start from where the loudness
jumps. Check the jumps against the grid, since a grid one beat off puts
every cut a beat early or late. Then change the numbers each trailer passes
to `makeGrid` (`src/kit/grid.ts`).

## Where the pictures and loops come from

There are two kinds, and both are made from the demo (`bun run demo`).

**The feature gallery** (`docs/images/features/` and `docs/images/loops/`,
1600x900 at 1x) comes from `scripts/screenshots/` (its README says how to
run it). `gallery.sh` takes a theme and the features to take, and writes to
`$OUT/gallery/<theme>/` and `$OUT/loops/`; `install.sh` then copies them
into `docs/images/`, adding the theme to each name (`feature_rules`, run
dark and light, becomes `rules-dark.png` and `rules-light.png`). A trailer
uses the file in `docs/images/` as it is, so installing a retake updates
the trailer.

**Takes** (`video/public/rec/`, 3200x1800 at 2x, not in git) are recordings and
stills of the demo in use, for the main and the release trailer. They need the
main display to be a Retina one, and they use it: leave it alone while they
run. `gallery.sh` records them through `perform.swift`, and `prep-takes.sh`
makes them the size the trailers need.

1. Start a fresh demo and place it as `scripts/screenshots/README.md` ("Each
   time") says: the update notice off, `build.sh`, `place.sh`. Wait for the
   sign-in code.
2. `OUT=/tmp/shots scripts/screenshots/gallery.sh dark takes`. This changes the
   demo's mail, so quit the demo when it's done.
3. Apply the sky's patch (the same README, "The sky from day to night"), start
   and place a fresh demo, and run
   `OUT=/tmp/shots scripts/screenshots/gallery.sh light takes_light`. Then take
   the patch out again.
4. `OUT=/tmp/shots video/prep-takes.sh`.

To retake one, name it: `gallery.sh dark take_reply`, then
`prep-takes.sh reply`.

Each recording has a track beside it (`src/takes/<name>.json`, in git): where
the pointer was, and when it clicked and which keys were pressed. After a
retake, read the new times from it and put them in the task.

`TrailerFast` uses one take, `palette-light.mp4`, that comes from
`video/capture.sh` instead. That script takes a Retina screen's top-left corner in
points, for example the built-in screen to the right of a 2560-wide monitor:

```sh
OUT=/tmp/shots SCREEN_X=2560 SCREEN_Y=342 video/capture.sh setup palette
```

Use a fresh demo for each run of `capture.sh` and don't try a step out before taking it: a
reply opened and closed leaves a draft that changes the next take. The
script stops if the demo isn't the frontmost app or its window has moved,
before any click, key or capture and all through a recording's waits; when
it stops (or on Ctrl-C), it ends the recording and deletes the part made. Look at every take before using it.

On a Mac, a click on a window behind another app (the terminal running the
script, say) only brings that window forward, and the page never sees the
click: a row under the pointer looks selected but doesn't open, and a
button isn't pressed. Keys go to the app in front too. That is macOS's
default, and the app keeps it on purpose (`docs/ARCHITECTURE.md`,
decisions, 2026-11-27), so it isn't a bug to report. In a script, bring the
demo to the front before the first click (`capture.sh` does, with `focus`),
or click once more. By hand, click the window once to bring it forward
before clicking what you want.

| Take | What it is |
|---|---|
| `inbox-dark.png`, `inbox-plain-dark.png` | The unified Inbox, with and without the sign-in code alert |
| `conversation-light.png`, `suspicious-light.png` | Lisbon open; an email from a lookalike sender, with its warning |
| `reply` | Lisbon opened and its summary read, a reply written with AI, then sent |
| `task`, `event` | An email turned into a Todoist task, and into a calendar event |
| `keys` | J and E through the Inbox, then V to file a conversation |
| `unsubscribe` | A mailing list left from its email, then the Subscriptions lists |
| `search` | A search of all accounts, then ⌘K |
| `to-reply`, `reactions`, `find`, `import` | One feature of the release trailer each |
| `sky` | The Sky toy, sped up from afternoon to night, then a click for a shooting star |
| `palette-light.mp4` | From `capture.sh`: Lisbon open; ⌘K opens the palette at 2.07 s, and "a", "r", "c", "h" are typed at 3.57, 4.03, 4.47 and 4.93 s |

The times inside a loop decide where in it a shot starts (`from`, in
seconds) and how fast it plays (`rate`). After retaking a loop, measure them
again: this prints the moments the picture changes (the crop is the part to
watch, in pixels of the take):

```sh
ffmpeg -v error -i video/public/rec/palette-light.mp4 -vf "fps=30,crop=1600:900:800:200,scale=160:90" \
  -f rawvideo -pix_fmt gray - | python3 -c "
import sys
d=sys.stdin.buffer.read(); n=160*90; f=[d[i*n:(i+1)*n] for i in range(len(d)//n)]
for i in range(1,len(f)):
    c=sum(abs(a-b) for a,b in zip(f[i],f[i-1]))/n
    if c>0.6: print(f'{i/30:5.2f}s {c:5.1f}')"
```

## Shots of the main trailer

30 bars. It follows one morning's mail, and each step leads to the next
(owner, 2026-12-31).

| Bars | Shot | Camera | Caption |
|---|---|---|---|
| 1–2 | The inbox rises in (`inbox-dark.png`) | tilted | Unified inbox / One inbox for all your Gmail |
| 3–10 | `reply` | flat | Summaries / Get the gist of a long conversation; Write with AI / Say what to write and get a draft |
| 11–13 | `task` | flat | Tasks / Turn an email into a Todoist task |
| 14–16 | `keys`, the pressed keys above the caption | flat | Keyboard first / Clear the inbox without the mouse; Move to / Press V to file a conversation |
| 17–19 | `unsubscribe` | flat | Unsubscribe / Leave a mailing list from its email; Subscriptions / See which lists write to you most |
| 20–21 | The flip to light, onto `suspicious-light.png` | tilted | Suspicious mail / Get a warning about lookalike senders |
| 22–24 | `search` | flat | Search / Search all your accounts at once; Command palette / Press ⌘K to find any action |
| 25–27 | `sky` | flat, small enough for the land to stay above the caption's shade | Toys / Watch day turn to night at Inbox Zero |
| 28–30 | The end card | | All your Gmail accounts in one calm inbox |

## Shots of the themed trailers

They are 11 bars long, with the main trailer's opening (bars 1–2) and end card (bars 9–11).
Bars 3 to 8 hold one feature each, the window turning one way, then the
other; the flip to light comes on bar 7.

**`TrailerToybox`**

| Bar | Shot | Source | Camera spot | Caption |
|---|---|---|---|---|
| 3 | Bubble wrap popped across a row | loop `bubble-wrap.mp4` from 6.6 s (the sweep starts at 7.0 s) | 820,300 | Bubble wrap / Inbox Zero, with bubble wrap |
| 4 | Koi in the pond | loop `koi-pond.mp4` from 2 s | 820,400 | Pond / Koi under an empty inbox |
| 5 | ASCII jellyfish | loop `jellyfish-ascii.mp4` from 2 s | 820,420 | ASCII art / Every toy and screensaver, in ASCII art too |
| 6 | The screensaver scenes and colors | `screensaver-settings-dark.png` | 667,290 | Screensavers / Eleven scenes, six color schemes |
| 7 | The Toybox settings, in light | `toybox-light.png` | 730,290 | Toybox / All the toys, in one settings page |
| 8 | The sky behind an empty label | `inbox-zero-sky-light.png` | 820,420 | Sky / A quiet sky behind an empty inbox |

When the toys or screensavers change, retake their gallery pictures and
loops in the theme the trailer shows, then install them:

```sh
OUT=/tmp/shots scripts/screenshots/gallery.sh dark bubbles sky screensaver screensaver_ascii screensaver_settings toybox loop_bubbles loop_koi loop_jellyfish
OUT=/tmp/shots scripts/screenshots/gallery.sh light sky toybox   # the only two shown in light
OUT=/tmp/shots scripts/screenshots/install.sh
```

Check that each loop still shows its toy in the seconds the shot uses, and
that the captions' counts (scenes, color schemes) still match the app.

**`TrailerGmail`**

| Bar | Shot | Source | Camera spot | Caption |
|---|---|---|---|---|
| 3 | A label's color menu in the sidebar | `labels-dark.png` | 330,640 | Label colors / Gmail's label colors, set from the sidebar |
| 4 | The rule editor | `rules-dark.png` | 706,400 | Rules / Gmail rules, working while the app is closed |
| 5 | The vacation responder | `vacation-dark.png` | 818,360 | Vacation responder / Gmail's out-of-office reply, without a browser |
| 6 | An invitation answered in the email | `invitation-dark.png` | 1040,330 | Invitations / Answer a meeting invite inside the email |
| 7 | Send again, in light | `send-again-light.png` | 1160,450 | Send again / Send an email again, attachments included |
| 8 | The outside-recipient warning | `outside-light.png` | 1040,520 | Outside recipients / A warning before mail leaves your organization |

**`TrailerFast`**

| Bar | Shot | Source | Camera spot | Caption |
|---|---|---|---|---|
| 3 | A search and its results | `search-dark.png` | 700,120 | Search / Search all your Gmail accounts at once |
| 4 | A row swiped away | loop `swipe-archive.mp4` from 0.2 s (the swipe is about a second in) | 820,230 | Swipes / Swipe a conversation away to archive it |
| 5 | The shortcuts sheet (`?`) | `shortcuts-dark.png` | 713,320 | Shortcuts / Gmail's shortcuts, and a cheat sheet on ? |
| 6 | Settings → Keyboard | `keyboard-dark.png` | 825,330 | Keyboard settings / Shortcuts, listed in Settings |
| 7 | ⌘K and "arch", in light | take `palette-light.mp4` from 1.9 s at 1.8x | 713,332 | Command palette / Actions and places, from ⌘K |
| 8 | Settings → Appearance | `appearance-light.png` | 825,460 | Appearance / Light, dark, your accent color and app icon |

## Shots of the release trailer

`TrailerRelease` is 29 bars. It keeps the shared opening, with a caption that
names the version, and the folding end card. Each feature gets at least two
bars, since one bar leaves no time to read (owner, 2026-12-14).
For a new release, change `VERSION`, the list of tasks and the stills in
`src/trailers/Release.tsx`; with more or fewer bars, change the grid's `bars`,
`END` and `flip` to match.

| Bars | Shot | Camera | Caption |
|---|---|---|---|
| 1–2 | `inbox-plain-dark.png` | tilted | New in 0.7 / What's new in (the app's name) |
| 3–5 | `unsubscribe` | flat | Unsubscribe / Leave a mailing list from its email; Subscriptions / See which lists write to you most |
| 6–7 | `to-reply` | flat | To Reply / See the questions you haven't answered |
| 8–9 | `reactions` | flat | Emoji reactions / React to an email with an emoji |
| 10–12 | `task` | flat | Tasks / Turn an email into a Todoist task |
| 13–15 | `event` | flat | Events / Turn an email into a calendar event |
| 16–17 | `keys`, its last part | flat | Move to / Press V to file a conversation |
| 18–19 | `find` | flat | Find / Search inside a conversation |
| 20–22 | `import` | flat | Import / Bring old mail from Apple Mail into Gmail |
| 23–24 | The flip to light, onto `suspicious-light.png` | tilted | Suspicious mail / Get a warning about lookalike senders |
| 25–26 | `conversation-light.png` | tilted | Contact photos / See who wrote at a glance |
| 27–29 | The end card | | All your Gmail accounts in one calm inbox |

Earlier releases' trailers are in git history.

## When a screen changes

1. Retake its picture, loop or take (above).
2. Look at it. If what the shot is about moved, find its new place in the
   window and put that in the shot's or the stop's `fx`, `fy`.
3. For a take, read the new times from its track and update the task's
   pieces, stops and captions. For a loop, measure the moments again and update
   `from` and `rate`.
4. Check that the caption still says what the screen shows.
5. Render, and watch it with the sound on.
