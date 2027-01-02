// Drives an app on this Mac (or a VM's window) with the mouse and keyboard,
// for trying a release by hand: docs/DEVELOPMENT.md → Trying a release.
//
//   scripts/drive/drive.sh <pid> <command>...
//
//   click:x,y  dblclick:x,y  rclick:x,y  hover:x,y   in screen points
//   scroll:x,y,lines                   down is negative
//   type:text                          key by key, US layout, so a VM gets it
//   key:enter  key:cmd+k               cmd is the Windows key in a VM
//   wait:ms
//   shot:file.png[,x,y,w,h]            the whole screen, or a part of it
//   change:x,y,w,h,seconds             waits until that part looks different
//
// Before a click or a key it brings the app to the front. It stops if it
// can't or, for a click, if another window is under the pointer: the person
// may be using the computer. Pictures are taken whatever is in front. Every
// command is checked before the first one runs.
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
  // Again, since pressing the modifiers takes a moment. They're let go either way.
  let still = inFront()
  if still { key(code, true); key(code, false) }
  for m in mods.reversed() { flags.remove(modifiers[m]!.flag); key(modifiers[m]!.code, false) }
  if !still { fail("the app is no longer in front") }
}
func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left, clicks: Int = 1) {
  let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: button)
  event?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
  post(event, ms: 90)
}
func capture(_ file: String, _ area: [Double]?) {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  let part = area.map { ["-R" + $0.map { String(Int($0)) }.joined(separator: ",")] } ?? []
  p.arguments = ["-x"] + part + [file]
  let start = Date()
  do { try p.run() } catch { fail("can't take a picture: \(error)") }
  p.waitUntilExit()
  // It says it worked even when it couldn't write the file, so look for a new one.
  let written = (try? FileManager.default.attributesOfItem(atPath: file))?[.modificationDate] as? Date
  guard p.terminationStatus == 0, let written, written >= start.addingTimeInterval(-1) else { fail("no picture was taken: \(file)") }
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

/// Exactly `count` numbers, or it stops: a dropped one would move a click, or
/// turn a picture of one part into the whole screen.
func numbers(_ parts: [String], _ count: Int, _ command: String) -> [Double] {
  let all = parts.compactMap { Double($0) }.filter { abs($0) <= 100_000 }
  guard parts.count == count, all.count == count else { fail("wrong numbers: \(command)") }
  return all
}
func area(_ parts: [String], _ command: String) -> [Double] {
  let all = numbers(parts, 4, command)
  guard all[2] >= 1, all[3] >= 1 else { fail("an empty area: \(command)") }
  return all
}
func toFront(_ command: String) {
  if inFront() { return }
  NSRunningApplication(processIdentifier: pid)?.activate()
  usleep(600_000)
  guard inFront() else { fail("the app isn't in front: \(command)") }
}
func point(_ name: String, _ at: [Double], _ command: String) {
  let p = CGPoint(x: at[0], y: at[1])
  func check() { guard inFront(), isUnder(p) else { fail("another window is there: \(command)") } }
  check()
  mouse(.mouseMoved, p)
  if name == "hover" { return }
  // Again, since moving the pointer takes a moment.
  check()
  if name == "click" { mouse(.leftMouseDown, p); mouse(.leftMouseUp, p) }
  if name == "dblclick" {
    for clicks in 1...2 { mouse(.leftMouseDown, p, clicks: clicks); mouse(.leftMouseUp, p, clicks: clicks) }
  }
  if name == "rclick" { mouse(.rightMouseDown, p, .right); mouse(.rightMouseUp, p, .right) }
  if name == "scroll" {
    post(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(at[2]), wheel2: 0, wheel3: 0), ms: 90)
  }
}
func waitForChange(_ area: [Double], _ seconds: Double) {
  let before = look(area), end = Date().addingTimeInterval(seconds)
  while zip(before, look(area)).filter({ abs(Int($0) - Int($1)) > 12 }).count <= 40 {
    if Date() > end { fail("nothing changed in \(Int(seconds)) seconds") }
    usleep(300_000)
  }
}

/// Checks a command and returns what does it.
func parse(_ command: String) -> () -> Void {
  let split = command.split(separator: ":", maxSplits: 1).map(String.init)
  guard split.count == 2 else { fail("not a command: \(command)") }
  let (name, value) = (split[0], split[1])
  let parts = value.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
  switch name {
  case "wait":
    let ms = numbers(parts, 1, command)[0]
    guard ms >= 0 else { fail("wrong numbers: \(command)") }
    return { usleep(UInt32(ms) * 1000) }
  case "shot":
    let part = parts.count == 1 ? nil : area(Array(parts.dropFirst()), command)
    return { capture(parts[0], part) }
  case "change":
    let part = area(Array(parts.prefix(4)), command), seconds = numbers(Array(parts.dropFirst(4)), 1, command)[0]
    return { waitForChange(part, seconds) }
  case "click", "dblclick", "rclick", "hover", "scroll":
    let at = numbers(parts, name == "scroll" ? 3 : 2, command)
    return { toFront(command); point(name, at, command); usleep(200_000) }
  case "type":
    let typed = value.map { c in keys[c] ?? { fail("no key for \(c)") }() }
    return { toFront(command); for k in typed { press(k.code, k.shift ? ["shift"] : []) }; usleep(200_000) }
  case "key":
    let combo = value.split(separator: "+").map(String.init), mods = Array(combo.dropLast())
    guard let last = combo.last, let code = named[last] ?? (last.count == 1 ? keys[Character(last)]?.code : nil),
      mods.allSatisfy({ modifiers[$0] != nil })
    else { fail("no such key: \(value)") }
    return { toFront(command); press(code, mods); usleep(200_000) }
  default: fail("not a command: \(command)")
  }
}
for run in args.dropFirst(2).map(parse) { run() }
