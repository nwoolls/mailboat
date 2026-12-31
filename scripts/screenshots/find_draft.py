#!/usr/bin/env python3
"""Exits 0 when a new message is still on the window's bottom right: open or
minimized, its top edge is a line in its account's color. Given a capture of
the window in points (1424x820), over the Inbox."""

import colorsys
import sys

from PIL import Image

image = Image.open(sys.argv[1]).convert("RGB")
for y in [*range(235, 270), *range(765, 800)]:
    colored = 0
    for x in range(1240, 1400):
        _, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in image.getpixel((x, y))))
        colored += s > 0.35 and v > 0.5
    if colored > 140:
        sys.exit(0)
sys.exit(1)
