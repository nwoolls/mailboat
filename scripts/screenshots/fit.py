"""Makes a 1600x900 shot from the part of it that was on the screen.

usage: python3 fit.py capture.png dx dy w h wallpaper.png out.png
The capture is the on-screen part of the shot: w x h points (its pixels may
be twice that on a Retina display), dx,dy points from the shot's top-left.
It is scaled to points and put on the wallpaper as backdrop.swift paints it
(aspect fill over 1660x960, 30 points around the shot), so margins that
were off the screen show the same picture. A full 1600x900 capture at 1x
comes out unchanged. With "-" for the capture, it writes the margins alone
(the wallpaper as the shot would show it), for a loop to play over.
"""
import io
import sys
from PIL import Image, ImageCms

cap_path, out = sys.argv[1], sys.argv[7]
dx, dy, w, h = (int(v) for v in sys.argv[2:6])
cap, icc = None, None
if cap_path != "-":
    raw = Image.open(cap_path)
    icc = raw.info.get("icc_profile")
    cap = raw.convert("RGB")
if cap and cap.size != (w, h):
    cap = cap.resize((w, h), Image.LANCZOS)
if cap and (dx, dy, w, h) == (0, 0, 1600, 900):
    shot = cap
else:
    wall = Image.open(sys.argv[6]).convert("RGB")
    k = max(1660 / wall.width, 960 / wall.height)
    wall = wall.resize((round(wall.width * k), round(wall.height * k)), Image.LANCZOS)
    left = (wall.width - 1660) // 2 + 30
    top = (wall.height - 960) // 2 + 30
    shot = wall.crop((left, top, left + 1600, top + 900))
    if icc:
        # The capture is in the display's colors; put the wallpaper (sRGB) in
        # the same ones, so the margins match what was on the screen.
        shot = ImageCms.profileToProfile(
            shot, ImageCms.createProfile("sRGB"), ImageCms.ImageCmsProfile(io.BytesIO(icc))
        )
    if cap:
        shot.paste(cap, (dx, dy))
shot.save(out, icc_profile=icc)
