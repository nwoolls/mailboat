#!/bin/bash
# One screenshot: a picture behind the window (so its translucent parts
# show it), the pointer out of the way, then the region around the window.
# 16:9 (1600x900): the 1424x820 window from place.sh with its margin.
# usage: shoot.sh <wallpaper.png> <out.png>
# The demo must be running and placed (place.sh), in the state to shoot.
set -euo pipefail
OUT="${OUT:-/tmp/shots}"
pid="$(cat "$OUT/demo-pid")"
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/geometry.sh"
# The picture: 1660x960, 30 points around the 1600x900 shot (1424x820 window).
backdrop_left=$((SX - 30)); backdrop_top=$((SY - 30)); backdrop_width=1660; backdrop_height=960
[ -f "$1" ] || { echo "no wallpaper at $1: not capturing"; exit 1; }
"$OUT/bin/backdrop" "$backdrop_left" "$backdrop_top" "$backdrop_width" "$backdrop_height" "$1" &
backdrop=$!
# The picture always goes away, whatever happens below.
trap 'kill "$backdrop" 2>/dev/null || true' EXIT
sleep 1.2
"$OUT/bin/ui" front "$pid"
# KEEP_POINTER=1 leaves it where it is, for a card that shows only while the
# pointer rests on something (a capture never draws the pointer).
[ -n "${KEEP_POINTER:-}" ] || "$OUT/bin/mouse" "$PARK_X" "$PARK_Y"
sleep 1.2
# The part of the shot on the screen, made into the 1600x900 picture.
screencapture -R "$CX,$CY,$CW,$CH" -x "$OUT/capture.png"
python3 "$here/fit.py" "$OUT/capture.png" $((CX - SX)) $((CY - SY)) "$CW" "$CH" "$1" "$2"
kill "$backdrop" 2>/dev/null || true
wait "$backdrop" 2>/dev/null || true
