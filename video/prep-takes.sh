#!/bin/bash
# Turns the takes of scripts/screenshots/gallery.sh (`takes`, `takes_light`)
# into the trailers' sources: public/rec/ (3200x1800, 60 fps, not in git), and
# their tracks into src/takes/ (in git). The gallery records what is on the
# screen, which leaves out the shot's left margin: it is added back here, so a
# take lines up with the gallery's pictures at twice their size.
# usage: OUT=/tmp/shots video/prep-takes.sh [name …]   (every take when none is given)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "${OUT:?set OUT to the folder of scripts/screenshots/build.sh}/takes"
REC="$here/public/rec"; mkdir -p "$REC" "$here/src/takes"
export REC
one() {
  case "$1" in
    *.png) ffmpeg -y -v error -i "$1" -vf "pad=3200:1800:88:0" "$REC/$1" ;;
    *.mov) ffmpeg -y -v error -i "$1" -vf "fps=60,pad=3200:1800:88:0" -an -c:v libx264 -preset veryfast \
      -crf 12 -g 30 -pix_fmt yuv420p "$REC/${1%.mov}.mp4" ;;
  esac
}
export -f one
shopt -s nullglob
files=()
if [ $# -gt 0 ]; then
  for name in "$@"; do files+=("$name".mov "$name".png "$name".json); done
else
  files=(*.mov *.png *.json)
fi
for f in "${files[@]}"; do
  case "$f" in
    *.json) [ ! -f "$f" ] || cp "$f" "$here/src/takes/$f" ;;
    *) [ ! -f "$f" ] || printf '%s\0' "$f" ;;
  esac
done | xargs -0 -P 3 -I{} bash -c 'one "$1"' _ {}
echo "takes ready in $REC"
