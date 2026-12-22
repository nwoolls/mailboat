#!/bin/bash
# Puts the running demo window where shoot.sh looks: 1424x820 at the place
# geometry.sh works out for the main display (640,300 on a big one).
# usage: place.sh   (the demo is already running)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
OUT="${OUT:-/tmp/shots}"
name="$(cd "$repo" && bun -p "require('./brand.json').name")"
source "$here/geometry.sh"
# Only the demo, started with --demo: an installed copy of the app may be
# running too, and its window shows real mail.
pid=""
for candidate in $(ps -axo pid,args | grep -F -- "--demo" | grep -v grep | awk '{print $1}'); do
  if "$OUT/bin/windows" "$name" | awk -v p="$candidate" '$1==p && ($5=="true" || $5=="1"){found=1} END{exit !found}'; then
    pid="$candidate"; break
  fi
done
[ -n "$pid" ] || { echo "no on-screen window of the demo: start it first (bun run demo)"; exit 1; }
echo "$pid" > "$OUT/demo-pid"
# A window wider than the room right of x=640 keeps part of its old width on
# the first try, so try until it is where it should be.
for try in 1 2 3; do
  "$OUT/bin/ui" front "$pid"
  "$OUT/bin/ui" place "$pid" "$WX" "$WY" "$WIN_W" "$WIN_H"
  sleep 0.5
  "$OUT/bin/windows" "$name" | awk -v p="$pid" -v at="$WIN_AT" '$1==p && ($5=="1"||$5=="true") && $6==at{ok=1} END{exit !ok}' && exit 0
done
echo "the demo window would not go to $WIN_AT"; exit 1
