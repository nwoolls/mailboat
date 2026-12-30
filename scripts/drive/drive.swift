// Drives an app on this Mac (or a VM's window) with the mouse and keyboard,
// for trying a release by hand: docs/DEVELOPMENT.md → Trying a release.
//
//   scripts/drive/drive.sh <pid> <command>...
//
//   click:x,y  rclick:x,y  hover:x,y   in screen points
//   scroll:x,y,lines                   down is negative
//   type:text                          key by key, US layout, so a VM gets it
//   key:enter  key:cmd+k               cmd is the Windows key in a VM
//   wait:ms
//   shot:file.png[,x,y,w,h]            the whole screen, or a part of it
//   change:x,y,w,h,seconds             waits until that part looks different
//
// Before a click or a key it brings the app to the front. It stops if it
// can't or, for a click, if another window is under the pointer: the person
// may be using the computer. Pictures are taken whatever is in front.
import AppKit

func fail(_ why: String) -> Never { FileHandle.standardError.write(Data("drive: \(why)\n".utf8)); exit(3) }
let args = CommandLine.arguments
guard args.count > 2, let pid = pid_t(args[1]) else { fail("usage: drive <pid> <command>...") }

let keyRows: [(String, [Int])] = [
  ("abcdefghijklmnopqrstuvwxyz", [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6]),
  ("1234567890", [18, 19, 20, 21, 23, 22, 26, 28, 25, 29]),
  ("-=[]\\;',./` ", [27, 24, 33, 30, 42, 41, 39, 43, 47, 44, 50, 49]),
]
var keys: [Character: (code: Int, shift: Bool)] = [:]
for (letters, codes) in keyRows {
  for (c, code) in zip(letters, codes) {
    keys[c] = (code, false)
    if let upper = c.uppercased().first, upper != c { keys[upper] = (code, true) }
  }
}
for (shifted, plain) in zip("!@#$%^&*()_+{}|:\"<>?~", "1234567890-=[]\\;',./`") { keys[shifted] = (keys[plain]!.code, true) }
let named = ["enter": 36, "tab": 48, "esc": 53, "delete": 51, "left": 123, "right": 124, "down": 125, "up": 126]
let modifiers: [String: (code: Int, flag: CGEventFlags)] = [
  "cmd": (55, .maskCommand), "ctrl": (59, .maskControl), "shift": (56, .maskShift), "alt": (58, .maskAlternate),
]

func windows() -> [[String: Any]] {
  CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
}
func owner(_ w: [String: Any]) -> pid_t? { w[kCGWindowOwnerPID as String] as? pid_t }
func layer(_ w: [String: Any]) -> Int { w[kCGWindowLayer as String] as? Int ?? 99 }
func inFront() -> Bool {
  NSRunningApplication(processIdentifier: pid)?.isActive == true && windows().first { layer($0) == 0 }.flatMap(owner) == pid
}
func isUnder(_ p: CGPoint) -> Bool {
  let top = windows().first {
    layer($0) < 20 && CGRect(dictionaryRepresentation: $0[kCGWindowBounds as String] as! CFDictionary)!.contains(p)
  }
  return top.flatMap(owner) == pid
}
func post(_ e: CGEvent?, _ flags: CGEventFlags = [], ms: UInt32) {
  // Always set: a modifier left from the last key would make this a ⌘-click.
  e?.flags = flags
  e?.post(tap: .cghidEventTap)
  usleep(ms * 1000)
}
func press(_ code: Int, _ mods: [String]) {
  guard inFront() else { fail("the app is no longer in front") }
  var flags: CGEventFlags = []
  func key(_ c: Int, _ down: Bool) { post(CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(c), keyDown: down), flags, ms: 12) }
  for m in mods { flags.insert(modifiers[m]!.flag); key(modifiers[m]!.code, true) }
  key(code, true)
  key(code, false)
  for m in mods.reversed() { flags.remove(modifiers[m]!.flag); key(modifiers[m]!.code, false) }
}
func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left) {
  post(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: button), ms: 90)
}
func capture(_ file: String, _ area: [Double]?) {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  let part = area.map { ["-R" + $0.map { String(Int($0)) }.joined(separator: ",")] } ?? []
  p.arguments = ["-x"] + part + [file]
  do { try p.run() } catch { fail("can't take a picture: \(error)") }
  p.waitUntilExit()
}
/// Pixels, coarse enough that a blinking caret isn't a change.
func look(_ area: [Double]) -> [UInt8] {
  let file = NSTemporaryDirectory() + "drive-\(getpid()).png"
  capture(file, area)
  defer { try? FileManager.default.removeItem(atPath: file) }
  guard let image = NSImage(contentsOfFile: file)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { fail("no picture") }
  var pixels = [UInt8](repeating: 0, count: 32 * 32)
  let context = CGContext(data: &pixels, width: 32, height: 32, bitsPerComponent: 8, bytesPerRow: 32, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  context.draw(image, in: CGRect(x: 0, y: 0, width: 32, height: 32))
  return pixels
}

for command in args.dropFirst(2) {
  let parts = command.split(separator: ":", maxSplits: 1).map(String.init)
  guard parts.count == 2 else { fail("not a command: \(command)") }
  let (name, value) = (parts[0], parts[1])
  let numbers = value.split(separator: ",").compactMap { Double($0) }
  if name == "wait" { usleep(UInt32(value)! * 1000); continue }
  if name == "shot" {
    let bits = value.split(separator: ",").map(String.init)
    capture(bits[0], bits.count == 5 ? bits.dropFirst().compactMap { Double($0) } : nil)
    continue
  }
  if name == "change" {
    guard numbers.count == 5 else { fail("change:x,y,w,h,seconds") }
    let area = Array(numbers.prefix(4)), before = look(area), end = Date().addingTimeInterval(numbers[4])
    while true {
      let different = zip(before, look(area)).filter { abs(Int($0) - Int($1)) > 12 }.count
      if different > 40 { break }
      if Date() > end { fail("nothing changed in \(Int(numbers[4])) seconds") }
      usleep(300_000)
    }
    continue
  }
  if !inFront() {
    NSRunningApplication(processIdentifier: pid)?.activate()
    usleep(600_000)
    guard inFront() else { fail("the app isn't in front: \(command)") }
  }
  switch name {
  case "click", "rclick", "hover", "scroll":
    guard numbers.count >= 2 else { fail("no place given: \(command)") }
    let p = CGPoint(x: numbers[0], y: numbers[1])
    guard isUnder(p) else { fail("another window is there: \(command)") }
    mouse(.mouseMoved, p)
    if name == "click" { mouse(.leftMouseDown, p); mouse(.leftMouseUp, p) }
    if name == "rclick" { mouse(.rightMouseDown, p, .right); mouse(.rightMouseUp, p, .right) }
    if name == "scroll" {
      post(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(numbers[2]), wheel2: 0, wheel3: 0), ms: 90)
    }
  case "type":
    for c in value { guard let k = keys[c] else { fail("no key for \(c)") }; press(k.code, k.shift ? ["shift"] : []) }
  case "key":
    let combo = value.split(separator: "+").map(String.init)
    guard let last = combo.last, let code = named[last] ?? keys[Character(last)]?.code,
      combo.dropLast().allSatisfy({ modifiers[$0] != nil })
    else { fail("no such key: \(value)") }
    press(code, Array(combo.dropLast()))
  default: fail("not a command: \(command)")
  }
  usleep(200_000)
}
