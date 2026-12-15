"""Finds Settings → AI's rows for each account by their color dots.

usage: python3 find_dots.py window.png
The picture is the window's own region (1424x820 at 1x). Prints a line
"blue orange" for each pair in view, top to bottom: the y of the first
account's dot (the demo's blue) and of the second's (its orange) below it,
in window points. The writing-style boxes are a tall pair (the second dot
about 130 points below the first); the AI apps rows a short one (about 50).
The page's height changes as its rows load, so a scroll can't be trusted to
land in one place; the dots can.
"""
import sys
from PIL import Image

im = Image.open(sys.argv[1]).convert("RGB")
px = im.load()
X = 541  # the dots' column, beside each account's name


def near(p, c, tol=45):
    return sum(abs(a - b) for a, b in zip(p, c)) < tol


BLUE, ORANGE = (96, 128, 230), (204, 116, 85)


def dots(color):
    found, y = [], 40
    while y < im.size[1]:
        if near(px[X, y], color):
            run = y
            while run < im.size[1] and near(px[X, run], color):
                run += 1
            found.append((y + run) // 2)
            y = run
        y += 1
    return found


blues, oranges = dots(BLUE), dots(ORANGE)
for i, b in enumerate(blues):
    limit = blues[i + 1] if i + 1 < len(blues) else im.size[1]
    below = [o for o in oranges if b < o < limit]
    if below:
        print(b, below[0])
