import AppKit

// The main display, for geometry.sh: its width and height in points, the
// top and bottom of the room windows can use (below the menu bar, above a
// Dock that doesn't hide), and its scale (2 on a Retina display).
// usage: screen   prints "width height top bottom scale"
let s = NSScreen.screens[0]
let f = s.frame, v = s.visibleFrame
let top = f.maxY - v.maxY
let bottom = f.height - (v.minY - f.minY)
print(Int(f.width), Int(f.height), Int(top), Int(bottom), Int(s.backingScaleFactor))
