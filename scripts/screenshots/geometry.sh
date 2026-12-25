# Where the demo window and the shot go on the main display, for place.sh,
# shoot.sh and gallery.sh (sourced; needs $OUT/bin/screen from build.sh).
#
# The window is always 1424x820 and the shot 1600x900 around it (88 points
# of margin at the sides, 40 above and below). On a big display (such as
# 2560x1440) the window sits at 640,300 as it always has. On a smaller one
# it is centered in the room below the menu bar, and the part of the shot
# that falls off the screen is filled from the wallpaper afterwards
# (fit.py), so the picture is the same size either way. A Retina display
# captures at twice the size; fit.py and the loops scale it back.
# SHOT_DISPLAY=1 (or 2, ...) uses another display than the main one, such as
# a laptop's Retina screen beside a 1x monitor, for crops that must be sharp.
read -r SCREEN_W SCREEN_H ROOM_TOP ROOM_BOTTOM SCALE SCREEN_X SCREEN_Y < <("$OUT/bin/screen")
WIN_W=1424; WIN_H=820; SHOT_W=1600; SHOT_H=900
if [ $((640 + WIN_W + 88)) -le "$SCREEN_W" ] && [ $((300 + WIN_H + 40)) -le "$ROOM_BOTTOM" ]; then
  WX=640; WY=300
else
  WX=$(((SCREEN_W - WIN_W) / 2))
  WY=$((ROOM_TOP + (ROOM_BOTTOM - ROOM_TOP - WIN_H) / 2))
fi
[ "$WX" -ge 0 ] && [ "$WY" -ge "$ROOM_TOP" ] && [ $((WY + WIN_H)) -le "$ROOM_BOTTOM" ] \
  || { echo "the display (${SCREEN_W}x${SCREEN_H}) has no room for a ${WIN_W}x${WIN_H} window"; exit 1; }
SX=$((WX - 88)); SY=$((WY - 40))   # the shot's top-left, which may be off the screen
# The part of the shot that is on the screen (and not under the menu bar).
CX=$((SX < 0 ? 0 : SX)); CY=$((SY < ROOM_TOP ? ROOM_TOP : SY))
CR=$((SX + SHOT_W > SCREEN_W ? SCREEN_W : SX + SHOT_W))
CB=$((SY + SHOT_H > ROOM_BOTTOM ? ROOM_BOTTOM : SY + SHOT_H))
CW=$((CR - CX)); CH=$((CB - CY))
PARK_X=$((SCREEN_W - 1)); PARK_Y=$((ROOM_TOP + 2))   # the pointer, out of the way
# From here on, positions are on the whole desktop, not on the display.
WX=$((WX + SCREEN_X)); SX=$((SX + SCREEN_X)); CX=$((CX + SCREEN_X)); CR=$((CR + SCREEN_X)); PARK_X=$((PARK_X + SCREEN_X))
WY=$((WY + SCREEN_Y)); SY=$((SY + SCREEN_Y)); CY=$((CY + SCREEN_Y)); CB=$((CB + SCREEN_Y)); PARK_Y=$((PARK_Y + SCREEN_Y))
WIN_AT="${WIN_W}x${WIN_H}@${WX},${WY}"   # as the windows helper prints it
