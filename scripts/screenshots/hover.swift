import CoreGraphics
import Foundation

// Glides the pointer to x,y with real mouse-moved events, so the page sees a
// hover (the `mouse` helper only warps it, which the page never hears about).
// It starts where the pointer is. usage: hover x y [milliseconds]
let a = CommandLine.arguments
let x2 = Double(a[1])!, y2 = Double(a[2])!
let ms = a.count > 3 ? Int(a[3])! : 300
let steps = max(3, ms / 12)
let start = CGEvent(source: nil)?.location ?? CGPoint(x: x2, y: y2)

for i in 1...steps {
  let t = Double(i) / Double(steps)
  let eased = t * t * (3 - 2 * t)
  let p = CGPoint(x: start.x + (x2 - start.x) * eased, y: start.y + (y2 - start.y) * eased)
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p,
          mouseButton: .left)!.post(tap: .cghidEventTap)
  usleep(UInt32(ms * 1000 / steps))
}
