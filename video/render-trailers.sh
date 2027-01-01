#!/bin/bash
# Renders the trailers (TRAILERS.md) and puts their copies where they're used:
#   video/out/<name>.mp4             the masters (4K, 60 fps; ignored by git)
#   website/video/<name>.mp4         1440p, with sound, quick to start
#   website/images/trailer.webp      the main trailer's still: its end card,
#                                    the poster before it plays and the picture
#                                    a shared link shows
# Needs the music and the takes (TRAILERS.md), ffmpeg, cwebp, and what
# backdrops.sh needs (it makes the Sonoma backdrop). About 15 minutes per long
# trailer. Watch each one before committing it.
# usage: video/render-trailers.sh [Trailer TrailerToybox TrailerGmail TrailerFast TrailerRelease]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
cd "$here"

name_of() {
  case "$1" in
    Trailer) echo trailer ;;
    TrailerToybox) echo trailer-toybox ;;
    TrailerGmail) echo trailer-gmail ;;
    TrailerFast) echo trailer-fast ;;
    TrailerRelease) echo trailer-release ;;
    *) echo "unknown trailer: $1" >&2; exit 1 ;;
  esac
}

# One trailer, 4K. The browser's graphics process holds on to every frame it
# drew (26 GB after 780 frames, and slower with each), so the picture is
# rendered in parts of 150 frames, each in a browser of its own, then joined
# without compressing it again. The music is rendered once, whole.
render() {
  local id="$1" out="$2" frames from to list parts
  parts="out/parts-$id"; rm -rf "$parts"; mkdir -p "$parts"
  bunx remotionb bundle src/index.ts --out-dir="$parts/bundle" >/dev/null
  frames="$(bunx remotionb compositions "$parts/bundle" | awk -v id="$id" '$1==id {print $4}')"
  [ -n "$frames" ] || { echo "no length for $id" >&2; exit 1; }
  list="$parts/list.txt"; : >"$list"
  for ((from = 0; from < frames; from += 150)); do
    to=$((from + 149)); [ "$to" -lt "$frames" ] || to=$((frames - 1))
    bunx remotionb render "$parts/bundle" "$id" "$parts/$from.mp4" --muted --scale=2 --concurrency=5 --frames="$from-$to" --log=error
    echo "file '$from.mp4'" >>"$list"
    echo "$id: $((to + 1)) of $frames frames"
  done
  bunx remotionb render "$parts/bundle" "$id" "$parts/music.wav" --codec=wav --log=error
  ffmpeg -y -loglevel error -f concat -safe 0 -i "$list" -i "$parts/music.wav" -map 0:v -map 1:a \
    -c:v copy -c:a aac -b:a 320k -movflags +faststart "$out"
  local got; got="$(ffprobe -v error -select_streams v -count_packets -show_entries stream=nb_read_packets -of csv=p=0 "$out")"
  [ "$got" = "$frames" ] || { echo "$out has $got frames, not $frames" >&2; exit 1; }
  rm -rf "$parts"
}

ids=("$@")
[ ${#ids[@]} -gt 0 ] || ids=(Trailer TrailerToybox TrailerGmail TrailerFast TrailerRelease)
# What a render needs that git doesn't have: stop now, not after a long render.
[ -f "public/music/80s Chillwave Dreamy Outrun.mp3" ] || { echo "the music is missing (TRAILERS.md, The music)"; exit 1; }
takes=(inbox-dark.png)
for id in "${ids[@]}"; do
  case "$id" in
    Trailer) takes+=(suspicious-light.png reply.mp4 task.mp4 keys.mp4 unsubscribe.mp4 search-light.mp4 sky.mp4) ;;
    TrailerRelease) takes+=(inbox-plain-dark.png suspicious-light.png conversation-light.png unsubscribe.mp4
      to-reply.mp4 reactions.mp4 task.mp4 event.mp4 keys.mp4 find.mp4 import.mp4) ;;
    TrailerFast) takes+=(palette-light.mp4) ;;
  esac
done
for take in "${takes[@]}"; do
  [ -f "public/rec/$take" ] || { echo "the take $take is missing (TRAILERS.md, Where the pictures and loops come from)"; exit 1; }
done
"$here/backdrops.sh"
mkdir -p out "$repo/website/video" "$repo/website/images"
for id in "${ids[@]}"; do
  name="$(name_of "$id")"
  render "$id" "out/$name.mp4"
  # The host refuses a file over 25 MiB.
  ffmpeg -y -loglevel error -i "out/$name.mp4" -vf "scale=2560:-2:flags=lanczos" \
    -c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart \
    "$repo/website/video/$name.mp4"
  if [ "$name" = trailer ]; then
    # The end card, fully drawn, before the fade.
    ffmpeg -y -loglevel error -ss 76 -i "out/$name.mp4" -frames:v 1 -vf "scale=1280:-2:flags=lanczos" out/trailer-still.png
    cwebp -quiet -q 82 out/trailer-still.png -o "$repo/website/images/trailer.webp"
  fi
done
ls -la "$repo/website/video"/trailer*.mp4 "$repo/website/images/trailer.webp"
