import AppKit

// A display, for geometry.sh (the main one, or the one SHOT_DISPLAY
// numbers, from 0): its width and height in points, the
// top and bottom of the room windows can use (below the menu bar, above a
// Dock that doesn't hide), its scale (2 on a Retina display), and where its
// top-left corner is, from the main display's.
// usage: screen   prints "width height top bottom scale left top"
let n = Int(ProcessInfo.processInfo.environment["SHOT_DISPLAY"] ?? "0") ?? 0
guard NSScreen.screens.indices.contains(n) else {
  FileHandle.standardError.write(Data("no display \(n)\n".utf8))
  exit(1)
}
let s = NSScreen.screens[n]
let f = s.frame, v = s.visibleFrame
let top = f.maxY - v.maxY
let bottom = f.height - (v.minY - f.minY)
print(Int(f.width), Int(f.height), Int(top), Int(bottom), Int(s.backingScaleFactor),
  Int(f.minX), Int(NSScreen.screens[0].frame.maxY - f.maxY))
