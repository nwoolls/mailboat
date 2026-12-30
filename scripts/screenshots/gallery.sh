#!/bin/bash
# The feature gallery, one function per picture. Needs the demo running
# and placed (place.sh). usage: gallery.sh <dark|light> [feature ...]
# Pictures land in $OUT/gallery/<theme>/<feature>.png (1600x900, 16:9).
#
# Positions: the window is 1424x820 at $WX,$WY (geometry.sh: 640,300 on a big
# display, centered on a smaller one); every position below is relative to
# it or to the shot, so the steps work on any main display with room for the
# window. Since 0.5.0 the sidebar has the
# demo's four saved searches under All accounts, so each account's rows sit
# 152px lower than they did in 0.4.0. The older steps use
# `click`, in window-capture coordinates: such a capture has 56px of shadow at
# the sides, and `click` takes 28px above, though it is 38px, so it lands 10px
# low (harmless on big targets; it missed small ones such as a row's menu
# button). New steps use `pclick`, in the window's own coordinates: find them
# with `screencapture -R $WX,$WY,1424,820` (halve a Retina capture) and read
# them off that picture.
# No `set -e`: the small helpers (`ev`, `kill`) fail harmlessly on purpose. The
# steps that matter stop the script themselves: place.sh, check_window, shoot
# and record, so no later click lands in the wrong state.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
OUT="${OUT:-/tmp/shots}"
theme="${1:?dark or light}"; shift || true
# Put the demo window in its place first (the app can move it), then read its pid.
OUT="$OUT" "$here/place.sh" || exit 1
source "$here/geometry.sh"
sleep 1.5
pid="$(cat "$OUT/demo-pid")"
case "$theme" in
  dark) wallpaper="$OUT/bg/sunset.png"; theme_x=1133; scheme="1073 680" ;;   # Dark in Settings -> Appearance; Ocean
  light) wallpaper="$OUT/bg/sonoma.png"; theme_x=1069; scheme="880 752" ;;  # Light; Dusk (koi read better on light)
  *) echo "dark or light"; exit 1 ;;
esac
mkdir -p "$OUT/gallery/$theme"

# Keys go through the ui helper (ui.swift), not System Events: macOS 27 doesn't
# let osascript use the Accessibility permission. typing <text>; keycode <n>.
typing() { "$OUT/bin/ui" type "$1"; }
keycode() { "$OUT/bin/ui" key "$1"; }
# A region of the screen as a picture in points (a Retina capture halved), for
# the helpers that read positions off it. usage: capture_points x y w h out.png
capture_points() { screencapture -x -R "$1,$2,$3,$4" "$5" && { [ "$SCALE" = 1 ] || sips -z "$4" "$3" "$5" >/dev/null; }; }
name="$(cd "$here/../.." && bun -p "require('./brand.json').name")"
# Every click and key below is at a screen position: only go on if the demo window is where place.sh put it.
check_window() {
  "$OUT/bin/windows" "$name" | awk -v p="$pid" -v at="$WIN_AT" '$1==p && ($5=="1"||$5=="true") && $6==at{ok=1} END{exit !ok}' \
    || { echo "the demo window is not at its place (run place.sh): not clicking anything; it is at:"; "$OUT/bin/windows" "$name" | awk -v p="$pid" '$1==p'; exit 1; }
}
focus() { check_window; "$OUT/bin/ui" front "$pid"; sleep 0.6; }
key() { "$OUT/bin/ui" key "$1" ${2:+$2} || echo "the ui helper refused key $1"; sleep "${3:-1}"; }
esc() { keycode 53; sleep 0.8; }
click() { "$OUT/bin/click" $((WX - 56 + $1)) $((WY - 28 + $2)); sleep "${3:-1.5}"; }   # capture coordinates
# A real click (with a click count, which WebKit needs for `click`), in window coordinates.
pclick() { "$OUT/bin/click" $((WX + $1)) $((WY + $2)) || { echo "the click helper failed (run build.sh): stopping"; exit 1; }; sleep "${3:-1.2}"; }
shoot() {
  "$here/shoot.sh" "$wallpaper" "$OUT/gallery/$theme/$1.png" || { echo "shoot $1 failed: stopping"; exit 1; }
  echo "shot $theme/$1"
}

# Settings sidebar rows (capture y); the sidebar is at x=113.
settings_y() {
  case "$1" in
    general) echo 132 ;; accounts) echo 160 ;; subscription) echo 188 ;; notifications) echo 216 ;;
    appearance) echo 244 ;; list) echo 272 ;; viewing) echo 300 ;; composing) echo 328 ;; ai) echo 356 ;;
    integrations) echo 384 ;; signatures) echo 412 ;; templates) echo 440 ;; rules) echo 468 ;;
    vacation) echo 496 ;; keyboard) echo 524 ;; toybox) echo 552 ;; privacy) echo 580 ;; advanced) echo 608 ;;
  esac
}
dismiss_toast() { [ -n "${KEEP_TOAST:-}" ] || { "$OUT/bin/click" $((WX + 1393)) $((WY + 64)); sleep 0.8; }; }   # the demo's sign-in code alert, top right (KEEP_TOAST=1 leaves it)
settings() { focus; esc; key "," command 1.6; dismiss_toast; click 113 "$(settings_y "$1")" 1.8; }
leave_settings() { click 111 830 1.5; }   # the Back button

# Twice: on a fresh demo the first visit to Settings can miss its clicks.
set_theme() { local i; for i in 1 2; do settings appearance; click "$theme_x" 268 2.5; leave_settings; done; }
# Opening conversations must not change the unread counts shown in the sidebar.
keep_unread() { settings viewing; click 1108 340 1; leave_settings; }

# 0.6.0. Search options: the form under the search box, filled in, writing
# its search into the box. Tab takes From's suggestion (Maya's address) and
# moves on; the suggestions cover Subject until then.
search_options_fill() {
  pclick 916 20 1.5; typing "maya"; sleep 1.2; keycode 48; sleep 0.6
  pclick 774 168 0.6; typing "Lisbon"; sleep 0.8; pclick 587 372 1.8
}
search_options_close() { esc; esc; pclick 888 20 0.8; esc; }   # the form, then the search
feature_search_options() { main_view; search_options_fill; shoot search-options; search_options_close; }
# Mute: Trellis's notification, found by search (the Inbox's rows move when
# the sign-in code arrives), muted with m, then shown in All Mail with the
# crossed-out bell and the muted line. Unmuted and moved back to the Inbox
# after, so the next theme's pictures find it where it was.
feature_mute() {
  main_view; sclick 800 60 1; typing "from:trellis"; sleep 2.5
  pclick 700 110 2; key m "" 3; esc; esc; pclick 888 20 0.8; esc
  pclick 62 262 2; pclick 700 392 2.4; shoot mute
  pclick 1370 143 1.5; pclick 1131 20 1.5; main_view
}
# The demo's address with its own mail server (`mailServers` in
# demo/mail.json), its form open from Edit, then Cancel.
feature_mail_server() { settings accounts; pclick 873 660 1.8; shoot mail-server; pclick 837 636 1; leave_settings; }
# A writing style for each account: each box emptied, then phrases added
# with a click (personal: Friendly, Casual; work: Friendly, Professional, Brief).
# The page's height changes as its rows load, so the boxes are found by
# their accounts' dots (find_dots.py), scrolling until both are in view.
# Prints the dots' "blue orange" pair for the kind asked: "tall" (the
# writing-style boxes) or "short" (the AI apps rows), or nothing.
dot_pair() {
  capture_points "$WX" "$WY" 1424 820 "$OUT/dots.png"
  python3 "$here/find_dots.py" "$OUT/dots.png" | while read -r b o; do
    if [ "$1" = tall ] && [ $((o - b)) -gt 90 ]; then echo "$b $o"; break; fi
    if [ "$1" = short ] && [ $((o - b)) -le 90 ]; then echo "$b $o"; break; fi
  done
}
clear_box() { pclick 824 "$1" 0.5; key a command 0.3; keycode 51; sleep 0.4; }
feature_writing_style() {
  settings ai; sleep 2.5; scrolldown 600
  local pos="" i
  for i in 1 2 3 4 5 6 7 8; do
    pos="$(dot_pair tall)"
    if [ -n "$pos" ] && [ "${pos#* }" -le 705 ]; then break; fi
    pos=""; "$OUT/bin/scroll" $((WX + 860)) $((WY + 500)) -100; sleep 0.8
  done
  [ -n "$pos" ] || { echo "writing style: the boxes aren't in view: stopping"; exit 1; }
  local a="${pos% *}" b="${pos#* }"
  clear_box $((a + 43)); clear_box $((b + 43))
  pclick 603 $((a + 91)) 0.8; pclick 766 $((a + 91)) 0.8
  pclick 603 $((b + 91)) 0.8; pclick 686 $((b + 91)) 0.8; pclick 824 $((b + 91)) 1.2
  shoot writing-style; leave_settings
}

# ---- features -------------------------------------------------------------
feature_rules() {   # the rule editor, over the list of rules
  settings rules; click 994 306 1.8; shoot rules; esc; leave_settings
}

# Small wheel steps: one big step was sometimes ignored.
scrolldown() { local left=$1; while [ "$left" -gt 0 ]; do "$OUT/bin/scroll" $((WX + 860)) $((WY + 500)) -200; left=$((left - 200)); sleep 0.15; done; sleep 1; }
scrollup() { local i; for i in 1 2 3 4 5 6; do "$OUT/bin/scroll" $((WX - 640 + $1)) $((WY + 400)) 300; sleep 0.15; done; sleep 0.8; }

# The Toybox page down to its screensaver scenes, with Koi pond where `click 807 400`
# lands. Not to its end: the page has grown below the colors (Reduce motion).
toybox_scroll() { scrolldown 1600; sleep 1.5; "$OUT/bin/scroll" $((WX + 860)) $((WY + 500)) 250; sleep 1; }   # the wait: a step made while the page still coasts is lost
feature_vacation() { settings vacation; shoot vacation; leave_settings; }
feature_signatures() { settings signatures; shoot signatures; leave_settings; }
feature_ai() { settings ai; shoot ai; leave_settings; }
# Settings → AI down to AI apps, its account rows where they were before the
# writing style came above them (the first dot at 589), so the command
# below (it has a local path) stays under the fold.
feature_ai_apps() {
  settings ai; sleep 2.5; scrolldown 800
  local pos="" i
  for i in $(seq 1 20); do
    pos="$(dot_pair short)"
    if [ -n "$pos" ] && [ "${pos% *}" -lt 540 ]; then
      pos=""; "$OUT/bin/scroll" $((WX + 860)) $((WY + 500)) 50; sleep 0.8; continue
    fi
    if [ -n "$pos" ] && [ "${pos% *}" -le 610 ]; then break; fi
    pos=""; "$OUT/bin/scroll" $((WX + 860)) $((WY + 500)) -50; sleep 0.8
  done
  [ -n "$pos" ] || { echo "AI apps: the account rows aren't in view: stopping"; exit 1; }
  shoot ai-apps; leave_settings
}
feature_toybox() { settings toybox; click 950 626 1; shoot toybox; leave_settings; }   # Bubble wrap chosen
feature_appearance() { settings appearance; shoot appearance; leave_settings; }
feature_keyboard() { settings keyboard; shoot keyboard; leave_settings; }
feature_list() { settings list; shoot list; leave_settings; }   # rows, preview lines and swipes

# Main window: a point seen in a shot (1600x900) is at ($SX+x, $SY+y) on screen.
sclick() { "$OUT/bin/click" $((SX + $1)) $((SY + $2)); sleep "${3:-1.5}"; }
main_view() { focus; esc; esc; dismiss_toast; sclick 144 134 1.4; }   # always from the unified Inbox
feature_inbox() { main_view; shoot inbox; }

# The README's and the website's main picture (1504x900): Lisbon open with its
# summary, and the sign-in code popup in the top right. Run it with
# KEEP_TOAST=1 on a fresh demo, once the popup has come (about 45 seconds in).
feature_hero() {
  main_view; sclick 600 300 2.4; shoot hero-uncropped
  # The middle 1504 of the 1600, published as hero.png only once it worked.
  local raw="$OUT/gallery/$theme/hero-uncropped.png"
  # sips can exit 0 without writing anything, so check the size of what it wrote.
  sips -c 900 1504 "$raw" --out "$OUT/gallery/$theme/hero-crop.png" >/dev/null 2>&1
  [ "$(sips -g pixelWidth -g pixelHeight "$OUT/gallery/$theme/hero-crop.png" 2>/dev/null | awk '/pixel/{printf "%s ", $2}')" = "1504 900 " ] \
    || { rm -f "$raw" "$OUT/gallery/$theme/hero-crop.png"; echo "cropping the main picture failed: stopping"; exit 1; }
  mv "$OUT/gallery/$theme/hero-crop.png" "$OUT/gallery/$theme/hero.png"; rm -f "$raw"
}

feature_conversation() { main_view; sclick 600 300 2.2; shoot conversation; }   # Lisbon: the AI summary above the messages
feature_invitation() { main_view; sclick 600 516 2.2; shoot invitation; }         # a meeting invitation, answered in the email
feature_codes() { main_view; sclick 600 156 2.2; shoot codes; }                   # the sign-in code, on the row and in the reader
# The shipment card: "Your Paperleaf order has shipped", in the first account's
# Inbox (sidebar 56,482), the seventh row once the sign-in code email has come
# (about 45 seconds in; every gallery run starts later than that).
feature_shipment() { main_view; pclick 56 482 1.5; pclick 500 620 2.6; shoot shipment; }

# Inbox categories: Settings -> Viewing's switch for the first account (off on a
# fresh demo; turning it on picks Promotions and Social), then back off, so the
# other pictures have no tabs. Tabs in window coordinates: Primary 330, Promotions 412, Social 489 (y 62).
categories_switch() { settings viewing; pclick 1092 666 1.2; leave_settings; }
feature_categories() { categories_switch; main_view; shoot categories; categories_switch; }
step_categories() { pclick 412 62 2.2; pclick 489 62 2.2; pclick 330 62 2.2; }
feature_loop_categories() { categories_switch; main_view; record inbox-categories 12 step_categories; categories_switch; }
feature_palette() { main_view; sclick 600 300 2; key k command 1.6; shoot palette; esc; }
feature_shortcuts() { main_view; key "?" "" 1.6; shoot shortcuts; esc; }
feature_search() { main_view; sclick 800 60 1; typing "from:priya"; sleep 2.5; shoot search; esc; esc; }

# Inbox Zero: a toy behind an empty view (the demo's empty "Someday" label).
# The first account's Labels list must be open in the sidebar (the demo keeps it).
set_toy() { settings toybox; click "$1" 626 1.2; leave_settings; }   # Glow 662, Pond 806, Bubble wrap 950, Sky 1096
open_someday() { main_view; click 140 744 2; }
feature_bubbles() { set_toy 950; open_someday; shoot inbox-zero-bubbles; }
feature_sky() { set_toy 1096; open_someday; shoot inbox-zero-sky; }

# The writing assistant: a reply idea turned into a draft by Apple Intelligence.
# It leaves a draft reply in the conversation, so take each such picture on a fresh demo.
feature_write_with_ai() {
  main_view; sclick 600 300 2.2; sclick 1006 766 3.5; sclick 835 458 1; sleep 16
  scrolldown 900   # to the bottom of the message, in both themes
  shoot write-with-ai
}

feature_screensaver_settings() { settings toybox; click 950 626 1; toybox_scroll; click 807 400 1; click $scheme 1; shoot screensaver-settings; leave_settings; }   # Koi pond, and the theme's colours
# A screensaver scene over the empty view (Koi pond, Ocean colours), started from the palette.
feature_screensaver() {
  settings toybox; toybox_scroll; click 807 400 1; click $scheme 1; leave_settings
  open_someday; key k command 1.4; typing "screensaver"; sleep 1; keycode 36; sleep 5
  shoot screensaver
  focus; esc
}


# ---- added for 0.3.0 ----------------------------------------------------------
feature_privacy() { settings privacy; shoot privacy; leave_settings; }
feature_notifications() { settings notifications; shoot notifications; leave_settings; }

# Reply all to the client's newest email: her colleague on Cc isn't in the
# contacts, so the work account marks her and says so above the message.
feature_outside() {
  main_view; scrollup 900; pclick 390 404 2.2; key a "" 2.5; shoot outside
  pclick 1386 785 1.2; pclick 831 453 1.2   # the reply's trash, then Discard if it asks
}
# A label's color, from its menu in the sidebar (Receipts), over the Inbox and its label chips.
# The row's ⋮ shows only while the pointer is on the row, so hover it first; the menu opens upward.
feature_labels() {
  main_view; scrollup 900; "$OUT/bin/hover" $((WX + 150)) $((WY + 678)) 300; sleep 0.5
  pclick 209 678 1.2; pclick 63 581 1.2; shoot labels; esc; esc
}
# A new message from the change-control template, from the palette: Fill in,
# with two changes typed in, over the message. Canceled and discarded after.
feature_templates() {
  main_view; key k command 1.4; typing "change control"; sleep 1; keycode 36; sleep 2.5
  pclick 790 432 1   # the Changes box (Tab doesn't reach it: WebKit's Tab skips the date's parts and the choice)
  typing "Upgrade the build servers"; keycode 36
  typing "Move the staging database"; sleep 1
  shoot templates
  esc; pclick 1378 778 1.2; pclick 831 453 1.2   # Fill in canceled, then the message's trash and Discard
}
# Send again on an email you sent (the invoice in Sent, with its file).
feature_send_again() {
  main_view; pclick 54 178 1.5; pclick 400 404 2
  key k command 1.4; typing "send again"; sleep 1; keycode 36; sleep 2.5
  shoot send-again
  pclick 1378 778 1.2; pclick 831 453 1.2   # the copy's trash, then Discard
}
# The ASCII art style: jellyfish over the empty view. Puts Pixel art back after.
ascii_jellyfish() {
  settings toybox; pclick 968 352 1; toybox_scroll; pclick 606 490 1; click $scheme 1; leave_settings
  open_someday; key k command 1.4; typing "screensaver"; sleep 1; keycode 36
}
pixel_art_again() { settings toybox; pclick 679 352 1; leave_settings; }
feature_screensaver_ascii() { ascii_jellyfish; sleep 6; shoot screensaver-ascii; focus; esc; pixel_art_again; }

# ---- short loops (mp4 for posts, gif for a page) -----------------------------
# record <name> <seconds> <command...>: a video of the shot's region, with the
# picture behind the window, while the command plays out; then ffmpeg.
record() {
  local clip="$1" most="$2"; shift 2
  mkdir -p "$OUT/loops"
  local left=$((SX - 30)) top=$((SY - 30)) width=1660 height=960
  "$OUT/bin/backdrop" "$left" "$top" "$width" "$height" "$wallpaper" &
  local picture=$!
  trap 'kill "$picture" 2>/dev/null || true' EXIT INT TERM   # the picture goes away, whatever happens
  sleep 1.2; focus; "$OUT/bin/mouse" "$PARK_X" "$PARK_Y"; sleep 0.6
  rm -f "$OUT/loops/$clip".{mov,mp4,gif} "$OUT/loops/$clip-raw.mov"   # screencapture will not overwrite a file
  screencapture -v -V "$most" -R "$CX,$CY,$CW,$CH" -x "$OUT/loops/$clip-raw.mov" &
  local recording=$!
  sleep 1
  local began=$SECONDS
  "$@"
  sleep 0.8
  local took=$(( SECONDS - began + 2 ))   # the recording runs on to its limit: keep only what happened
  wait "$recording" 2>/dev/null || true
  kill "$picture" 2>/dev/null || true
  trap - EXIT INT TERM
  [ -s "$OUT/loops/$clip-raw.mov" ] || { echo "no recording of $clip: stopping"; exit 1; }
  # The on-screen part, in points, over the margins that were off the screen.
  python3 "$here/fit.py" - $((CX - SX)) $((CY - SY)) "$CW" "$CH" "$wallpaper" "$OUT/loops/margins.png"
  ffmpeg -y -loglevel error -loop 1 -i "$OUT/loops/margins.png" -i "$OUT/loops/$clip-raw.mov" -an \
    -filter_complex "[1:v]scale=$CW:$CH:flags=lanczos[c];[0:v][c]overlay=$((CX - SX)):$((CY - SY)):shortest=1" \
    -c:v prores_ks -profile:v 3 "$OUT/loops/$clip.mov"
  ffmpeg -y -loglevel error -i "$OUT/loops/$clip.mov" -t "$took" -an -vf "scale=1600:900" -c:v libx264 -pix_fmt yuv420p -crf 24 -movflags +faststart "$OUT/loops/$clip.mp4"
  ffmpeg -y -loglevel error -i "$OUT/loops/$clip.mov" -t "$took" -an -vf "fps=12,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" -loop 0 "$OUT/loops/$clip.gif"
  echo "loop $clip"
}
# Bubble wrap: single pops at different places and a different pace, then a few
# slow drags across a row (a shot's bubbles are about 38px apart in a row).
pop_naturally() {
  local p
  for p in "560 300" "1010 240" "800 470" "1230 380" "690 610" "1130 560" "960 700"; do
    set -- $p
    "$OUT/bin/drag" $((SX + $1)) $((SY + $2)) $((SX + $1)) $((SY + $2)) 70
    sleep 0.6
  done
  "$OUT/bin/drag" $((SX + 388)) $((SY + 196)) $((SX + 1428)) $((SY + 196)) 1700; sleep 0.7
  "$OUT/bin/drag" $((SX + 1428)) $((SY + 272)) $((SX + 388)) $((SY + 272)) 1700; sleep 0.7
  "$OUT/bin/drag" $((SX + 388)) $((SY + 462)) $((SX + 1428)) $((SY + 462)) 1700; sleep 1
}
feature_loop_bubbles() { set_toy 950; open_someday; record bubble-wrap 24 pop_naturally; }

# Swipe left on a conversation (the app's default: archive), then undo it (the
# app undoes only the latest), for three different rows: the loop ends where it
# started. Rows are about 72px apart in a shot.
swipe_and_undo() {
  local y
  for y in 227 299 443; do
    "$OUT/bin/swipe" $((SX + 700)) $((SY + y)) -520 420; sleep 1.5
    key z "" 1.3
  done
  sleep 0.4
}
feature_loop_swipe() { main_view; record swipe-archive 24 swipe_and_undo; }
feature_loop_koi() {
  settings toybox; toybox_scroll; click 807 400 1; click $scheme 1; leave_settings
  open_someday; key k command 1.4; typing "screensaver"; sleep 1; keycode 36; sleep 2
  record koi-pond 10 sleep 9
  focus; esc
}
feature_loop_jellyfish() { ascii_jellyfish; sleep 2; record jellyfish-ascii 10 sleep 9; focus; esc; pixel_art_again; }
feature_loop_write_with_ai() {
  main_view; sclick 600 300 2.2
  record write-with-ai 75 write_with_ai_steps
}
# The draft is ready when its Replace button shows. Look for it by its colour,
# in the right-hand strip of the window only (the Send button, at the left, is
# the same blue). Prints its centre on screen, "x,y".
replace_button() {
  capture_points $((WX + 1160)) "$WY" 264 800 "$OUT/replace.png" 2>/dev/null || return 0
  python3 "$here/find_button.py" "$OUT/replace.png" $((WX + 1160)) "$WY"
}
write_with_ai_steps() {
  sclick 1006 766 3.5; sclick 835 458 1
  local where="" tries=0
  while [ -z "$where" ] && [ "$tries" -lt 45 ]; do
    where="$(replace_button)"
    [ -n "$where" ] || { sleep 1; tries=$((tries + 1)); }
  done
  [ -n "$where" ] || { echo "no draft appeared"; return 1; }
  sleep 2.4                                  # time to read it
  "$OUT/bin/click" "${where%,*}" "${where#*,}"   # Replace
  sleep 1
  scrolldown 900                             # down to the text it put in the message
  sleep 2.6
}

# ---- loops added for 0.4.0 (the release trailer) -------------------------------
# A new message from the change-control template: Fill in, two changes typed,
# Insert, and the filled-in message. Discarded after.
templates_steps() {
  key k command 1.4; typing "change control"; sleep 1; keycode 36; sleep 2.2
  pclick 790 432 0.8
  typing "Upgrade the build servers"; keycode 36; sleep 0.4
  typing "Move the staging database"; sleep 1.2
  sclick 1053 612 2.8   # Insert
}
feature_loop_templates() {
  main_view; record templates 20 templates_steps
  pclick 1378 778 1.2; pclick 831 453 1.2   # the message's trash, then Discard
}
# Reading Lisbon with the keyboard: into the conversation (on its newest email,
# at the bottom), up its emails, one opened and closed, and back down.
# (Key codes: 124 right, 123 left, 125 down, 126 up.)
reader_steps() {
  local k
  for k in 124 126 126 126 124 123 125 125; do keycode $k; sleep 0.75; done
  sleep 0.8
}
# A real click (pclick) on Lisbon: after a System Events click, → doesn't move into the conversation.
feature_loop_reader_keyboard() { main_view; pclick 512 260 2.2; record reader-keyboard 16 reader_steps; esc; }
# A reply to Fernhill growing line by line, staying at the bottom as it grows.
# Discarded after with its trash button.
reply_steps() {
  typing "r"; sleep 1.6
  local line
  for line in "Thanks, Lena, direction B looks great." "The leaf works as a stamp, so let's try it on the bags." \
    "Can we see it in the darker green too?" "I can review the next round on Thursday."; do
    typing "$line"; keycode 36; sleep 0.9
  done
  sleep 1.2
}
feature_loop_reply() {
  main_view; sclick 600 444 2.2; record reply-stays 22 reply_steps
  pclick 1386 785 1.2; pclick 831 453 1.2   # the reply's trash, then Discard if it asks
}

# ---- added for 0.5.0 ----------------------------------------------------------
# A real hover (mouse-moved events), in window coordinates: `mouse` only warps
# the pointer, and the page never hears about it.
hover() { "$OUT/bin/hover" $((WX + $1)) $((WY + $2)) 300; sleep "${3:-1}"; }
# Saved searches: the single-account "Fernhill" one, edited in place (its
# search in the box, the account picker, Cancel, Save as new… and Save). Canceled after.
feature_saved_searches() { main_view; pclick 84 386 1.8; pclick 1380 60 1.5; shoot saved-searches; pclick 1217 60 1.2; esc; }
# Lisbon's newest email: hovering its header shows Reply, Reply all, Forward and ⋯; then its menu.
open_lisbon() { main_view; pclick 512 260 2.4; }
feature_email_menu() { open_lisbon; hover 1050 490 1; pclick 1389 485 1.2; shoot email-menu; esc; }
# The person card: the pointer resting on the sender's name. The shot keeps the
# pointer there, or the card would close.
feature_person_card() { open_lisbon; hover 760 486 1.6; KEEP_POINTER=1 shoot person-card; hover 1000 700 0.5; }
# An image pasted into a reply to Fernhill (a made-up mockup, pictures/leaf-bag.svg),
# selected, with its size bar. This replaces what is on the clipboard. Discarded after.
leaf_bag() {
  [ -s "$OUT/leaf-bag.png" ] || (cd "$here/../.." && bun "$here/render.mjs" "$here/pictures/leaf-bag.svg" "$OUT/leaf-bag.png") \
    || { echo "could not draw the leaf bag: stopping"; exit 1; }
  osascript -e "set the clipboard to (read (POSIX file \"$OUT/leaf-bag.png\") as «class PNGf»)" \
    || { echo "could not put the leaf bag on the clipboard: stopping before a paste"; exit 1; }
}
discard_reply() { pclick 1386 785 1.2; pclick 831 453 1.2; }   # the reply's trash, then Discard if it asks
feature_compose_image() {
  leaf_bag; main_view; sclick 600 444 2.2; key r "" 1.6
  typing "Here it is on the bags. I think it works:"; keycode 36; sleep 0.4
  key v command 2.5; pclick 1040 380 1.2
  shoot compose-image; discard_reply
}
# Settings -> General -> About -> Open-source licenses. Needs the notices file
# in the dev app: `bun scripts/make-notices.ts --target aarch64-apple-darwin` first.
# Closed with its ×.
feature_licenses() { settings general; pclick 1059 777 1.8; shoot licenses; pclick 1127 118 1.2; leave_settings; }

# Loops for 0.5.0 (the release trailer and FEATURES.md).
saved_steps() {
  pclick 84 330 1.6; pclick 84 358 1.6; pclick 84 386 1.8   # Travel in Inbox, From Maya, Fernhill
  pclick 1380 60 1.4; typing " is:starred"; sleep 2.2        # Edit, narrowed to the starred one
  pclick 1217 60 1.2                                         # Cancel
}
# Search options, as a loop: the form opens, From is typed a letter at a time
# and takes its suggestion, then Subject, each writing its part into the box
# above; then the search runs. Subject is pasted, so it's searched for once:
# typed, each partial word ("L", "Li") is searched for and matches nothing.
# The clipboard is put back afterwards.
# Has an attachment is left out: the list shows no matches while Gmail
# answers that part.
slow_type() { local t="$1" i; for ((i = 0; i < ${#t}; i++)); do typing "${t:i:1}"; sleep 0.14; done; }
search_options_steps() {
  pclick 916 20 1.6; slow_type maya; sleep 1.2; keycode 48; sleep 1.4
  local clip; clip="$(pbpaste)"; printf Lisbon | pbcopy
  pclick 774 168 0.8; key v command 2.2
  printf %s "$clip" | pbcopy
  pclick 933 429 3
}
feature_loop_search_options() { main_view; record search-options 14 search_options_steps; search_options_close; }
feature_loop_saved_searches() { main_view; record saved-searches 16 saved_steps; esc; }
email_menu_steps() { hover 1050 490 1.4; pclick 1389 485 2.2; esc; hover 1000 700 0.8; }
feature_loop_email_menu() { open_lisbon; "$OUT/bin/mouse" $((WX + 1000)) $((WY + 700)); record email-menu 10 email_menu_steps; }
image_steps() {
  key r "" 1.4; typing "Here it is on the bags. I think it works:"; keycode 36; sleep 0.6
  key v command 2; pclick 1040 380 1.4
  pclick 711 647 2.2   # Small: the bar follows the image up
  sleep 0.6
}
feature_loop_compose_image() { leaf_bag; main_view; sclick 600 444 2.2; record compose-image 18 image_steps; discard_reply; }

# 0.7.0. Contact photos: Lisbon open, the made-up photos in the list and the
# reader. Subscriptions: the view in the sidebar. Unsubscribe: from The Slow
# Web's email, the button beside Details, then the dialog's Unsubscribe; the
# loop changes the demo (the list is then unsubscribed), so it goes last.
feature_contact_photos() { open_lisbon; shoot contact-photos; }
feature_move_to() { open_lisbon; key v "" 1.5; shoot move-to; esc; }   # the Move to menu, over Lisbon
# A task and an event from an email: the form over the email, filled in by
# Apple Intelligence (the wait), then canceled. The email is found by search,
# since the Inbox's rows move when the sign-in code arrives. Todoist is
# connected first (the demo's Connect… opens no browser) and disconnected after.
todoist_switch() { settings integrations; pclick 1070 238 2; leave_settings; }   # Connect…, or Disconnect
open_found() { main_view; sclick 800 60 1; typing "$1"; sleep 2.5; pclick 480 110 2.4; }
close_found() { esc; esc; pclick 888 20 0.8; esc; }   # the form, then the search
feature_task() { todoist_switch; open_found onboarding; key T shift 12; shoot task; close_found; todoist_switch; }
feature_event() { open_found cleaning; key k command 1.4; typing "create an event"; sleep 1; keycode 36; sleep 12; shoot event; close_found; }
# Mail that waits for an answer: To Reply, with its one email open.
feature_to_reply() { main_view; sclick 154 218 2.4; sclick 520 150 2.4; shoot to-reply; }
# Saved searches in the sidebar, with the one for a single account chosen. The
# last one has the cloud of a search only Gmail can answer.
feature_saved_sidebar() { main_view; sclick 160 510 2.4; shoot saved-sidebar; }
# Emoji reactions: the Fernhill conversation (two under your own email), with
# the smiley's menu open on Lena's last one.
feature_reactions() { open_found "round 2 feedback"; hover 1050 461 1; pclick 1277 457 1.5; KEEP_POINTER=1 shoot reactions; esc; close_found; }
# A sender whose address imitates a client's.
feature_suspicious() { open_found "bank details"; shoot suspicious; close_found; }
# Find in the open conversation: Lisbon, "tomas", with its matches marked.
feature_find() { open_found "Lisbon in May"; key f command 1; typing "tomas"; sleep 1.5; shoot find; esc; close_found; }
open_subscriptions() { main_view; sclick 170 386 3; }
feature_subscriptions() { open_subscriptions; shoot subscriptions; }
unsubscribe_steps() { hover 1303 169 1.2; sclick 1391 209 2.4; hover 816 463 0.6; sclick 904 503 3; }   # hover: window points
feature_loop_unsubscribe() {
  # The Slow Web, then its email: the search's list needs a moment before a click opens it.
  open_subscriptions; sclick 614 338 4; sclick 600 155 3
  record unsubscribe 14 unsubscribe_steps; esc
  sclick 977 60 1.2   # clear the search: main_view's popup click would land on Save search
}

# Import Mail…: in demo mode Choose… picks a made-up Apple Mail export (three
# mailboxes) and the demo's Gmail takes each email slowly enough to watch the
# progress. The import adds its emails to the demo, so the loop goes last.
open_import() { focus; esc; dismiss_toast; key k command 1.2; typing "Import"; sleep 0.8; keycode 36; sleep 2; pclick 981 458 2.5; }   # Choose…
feature_import() { open_import; shoot import; pclick 858 628 1; }   # Cancel
import_steps() { pclick 958 628 0.3; "$OUT/bin/mouse" "$PARK_X" "$PARK_Y"; sleep 14; }   # Import 34 emails, then the progress to the report
feature_loop_import() { open_import; record import 22 import_steps; shoot import-report; }

features=("$@")
# The order matters a little: the toys and the screensaver last, since they change settings.
# `hero` and `codes` are not in it: they need the sign-in popup (KEEP_TOAST=1),
# which every other feature dismisses. Take them on their own (README).
[ ${#features[@]} -gt 0 ] || features=( inbox categories conversation invitation shipment palette shortcuts search
  saved_searches email_menu person_card compose_image licenses
  search_options mail_server writing_style mute contact_photos move_to task event to_reply saved_sidebar reactions suspicious find subscriptions import
  rules vacation signatures ai ai_apps appearance keyboard list privacy notifications outside labels templates send_again
  toybox screensaver_settings bubbles sky screensaver screensaver_ascii
  write_with_ai )   # last: its discard click does not always work, and a draft would stay open
focus
set_theme
keep_unread
# A fresh demo has its Labels lists closed; the toys need the first one open.
# (Set LABELS_OPEN=1 when running on a demo that has been through a pass.)
[ -n "${LABELS_OPEN:-}" ] || { main_view; sclick 148 690 1; }
for f in "${features[@]}"; do "feature_$f"; done
