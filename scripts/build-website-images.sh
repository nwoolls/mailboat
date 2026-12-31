#!/usr/bin/env bash
# Makes the website's screenshots: WebP copies of the Demo-mode images in
# docs/images, a fraction of the PNGs' size. Run it after re-capturing
# those screenshots, and commit what it writes to website/images/.
# Needs cwebp (brew install webp).
set -euo pipefail
cd "$(dirname "$0")/.."

out=website/images
# Only what this script makes is cleared: the cards and their full-size
# copies, both folders its own (so a card taken off the list goes). Its
# pictures at the top of $out (the hero, the spotlights) are written over,
# not cleared first: the others there come from the video scripts
# (video/render.sh's swipe stills, video/render-trailers.sh's poster),
# and clearing every *.webp deleted them.
rm -rf "$out/cards" "$out/full"
mkdir -p "$out/cards" "$out/full"

webp() { # <source png> <destination webp> [extra cwebp arguments]
  local src=$1 dst=$2
  shift 2
  cwebp -quiet -q 82 "$@" "$src" -o "$dst"
}

# Full size (the hero and the two spotlight sections):
# name in docs/images (without -dark/-light.png) -> name on the site
for pair in "hero:hero" "features/write-with-ai:write-with-ai" "features/screensaver-ascii:inbox-zero"; do
  for theme in dark light; do
    webp "docs/images/${pair%%:*}-$theme.png" "$out/${pair##*:}-$theme.webp"
  done
done

# Feature cards, one per section of docs/FEATURES.md (write-with-ai and
# screensaver-ascii have the full-size spotlight sections above instead, and Swipes
# shows a clip, website/video/, made by video/render.sh): half size for the card,
# and full size (cards/ -> full/) for the zoomed view a click opens.
for name in rules vacation signatures labels invitation conversation ai-apps ai \
  toybox screensaver-settings templates mail-server send-again outside privacy notifications \
  to-reply subscriptions task reactions suspicious import inbox categories codes shipment search saved-searches palette shortcuts keyboard appearance; do
  for theme in dark light; do
    webp "docs/images/features/$name-$theme.png" "$out/cards/$name-$theme.webp" -resize 800 0
    webp "docs/images/features/$name-$theme.png" "$out/full/$name-$theme.webp"
  done
done

du -sh "$out"
