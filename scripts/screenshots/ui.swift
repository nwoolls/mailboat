import AppKit
import ApplicationServices

// Keys and windows without System Events: macOS 27 doesn't let osascript use
// the Accessibility permission of the app that runs the scripts, while a
// helper like this one has it. Keys are posted as a keyboard makes them, on
// a US layout. usage:
//   ui front <pid>                  bring the app forward
//   ui place <pid> <x> <y> <w> <h>  move and size its front window (points)
//   ui type <text>                  type the text
//   ui key <name or code> [command] [shift] [option] [control]
//                                   one key: a character ("k", ",", "?") or a
//                                   key code (53 Esc, 36 Return, 48 Tab, ...)
let a = Array(CommandLine.arguments.dropFirst())
guard let cmd = a.first else { exit(2) }

let codes: [Character: (CGKeyCode, Bool)] = {
  var m: [Character: (CGKeyCode, Bool)] = [:]
  let plain: [(String, CGKeyCode)] = [
    ("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9),
    ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("1", 18), ("2", 19),
    ("3", 20), ("4", 21), ("6", 22), ("5", 23), ("=", 24), ("9", 25), ("7", 26), ("-", 27), ("8", 28),
    ("0", 29), ("]", 30), ("o", 31), ("u", 32), ("[", 33), ("i", 34), ("p", 35), ("l", 37), ("j", 38),
    ("'", 39), ("k", 40), (";", 41), ("\\", 42), (",", 43), ("/", 44), ("n", 45), ("m", 46), (".", 47),
    (" ", 49), ("`", 50),
  ]
  for (s, c) in plain { m[Character(s)] = (c, false) }
  let shifted: [(String, String)] = [
    ("!", "1"), ("@", "2"), ("#", "3"), ("$", "4"), ("%", "5"), ("^", "6"), ("&", "7"), ("*", "8"),
    ("(", "9"), (")", "0"), ("_", "-"), ("+", "="), ("{", "["), ("}", "]"), ("|", "\\"), (":", ";"),
    ("\"", "'"), ("<", ","), (">", "."), ("?", "/"), ("~", "`"),
  ]
  for (s, b) in shifted { m[Character(s)] = (m[Character(b)]!.0, true) }
  for ch in "abcdefghijklmnopqrstuvwxyz" { m[Character(ch.uppercased())] = (m[ch]!.0, true) }
  return m
}()

func press(_ code: CGKeyCode, _ flags: CGEventFlags) {
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
    e.flags = flags
    e.post(tap: .cghidEventTap)
    usleep(12_000)
  }
  usleep(25_000)
}

switch cmd {
case "front":
  // activate() alone is ignored when a background tool asks, so also set the
  // app frontmost and raise its window through Accessibility.
  let pid = pid_t(a[1])!
  NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  var value: CFTypeRef?
  if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
     let win = (value as? [AXUIElement])?.first {
    AXUIElementPerformAction(win, kAXRaiseAction as CFString)
  }
  usleep(200_000)
case "place":
  let app = AXUIElementCreateApplication(pid_t(a[1])!)
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
        let windows = value as? [AXUIElement], let win = windows.first
  else { print("no window to place"); exit(1) }
  var point = CGPoint(x: Double(a[2])!, y: Double(a[3])!)
  var size = CGSize(width: Double(a[4])!, height: Double(a[5])!)
  AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &point)!)
  AXUIElementSetAttributeValue(win, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
case "type":
  for ch in a.dropFirst().joined(separator: " ") {
    guard let (code, shift) = codes[ch] else { print("no key for \(ch)"); exit(1) }
    press(code, shift ? .maskShift : [])
  }
case "key":
  var flags: CGEventFlags = []
  for m in a.dropFirst(2) {
    switch m {
    case "command": flags.insert(.maskCommand)
    case "shift": flags.insert(.maskShift)
    case "option": flags.insert(.maskAlternate)
    case "control": flags.insert(.maskControl)
    default: break
    }
  }
  if a[1].count > 1, let code = CGKeyCode(a[1]) {
    press(code, flags)
  } else if let (code, shift) = codes[Character(a[1])] {
    press(code, shift ? flags.union(.maskShift) : flags)
  } else { print("no key for \(a[1])"); exit(1) }
default:
  exit(2)
}
