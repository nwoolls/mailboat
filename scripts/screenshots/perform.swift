import AVFoundation
import AppKit
import ScreenCaptureKit

// Uses the app the way a person does, in one go, and records it: the pointer
// travels to each spot along a slight curve, faster in the middle, and rests
// a moment before it clicks; text is typed a key at a time at an uneven pace.
// All the steps run in this one process, so no time is lost between them.
//
// usage: perform [--record out.mov x y w h] [--no-pointer] [--track out.json]
//                [--origin x y] [--seed n] < steps
//   --record      records that part of the screen (points) while the steps run
//   --no-pointer  leaves the pointer out of the recording: a trailer draws its
//                 own, from the track
//   --track       writes where the pointer was, and its clicks and keys, in
//                 seconds from the recording's first frame
//   --origin      what the steps' positions count from (the window's corner)
//   --seed        another performance of the same steps (the same seed always
//                 gives the same one)
// The steps, one a line (# starts a comment):
//   move x y [size]    go there; size is the target's width (40 when not given)
//   click x y [size]   go there and click
//   press              click where the pointer is
//   drag x y [seconds] hold the button from here to there
//   type text          type the rest of the line
//   key name [mods]    one key, as in ui.swift: k command, 53, 36
//   wait seconds       stay still: for the app to answer, or to read

struct Failure: Error { let message: String }

/// The same numbers for the same seed, so a take can be made again.
struct Dice {
  var state: UInt64
  mutating func next() -> Double {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return Double((z ^ (z >> 31)) >> 11) / Double(1 << 53)
  }
  mutating func between(_ a: Double, _ b: Double) -> Double { a + (b - a) * next() }
  /// Around 1, more often a little under than far over, as reaction times are.
  mutating func pace(_ spread: Double) -> Double {
    exp((-2 * log(max(next(), 1e-9))).squareRoot() * cos(2 * .pi * next()) * spread)
  }
}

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

let clock = ContinuousClock()
var start = clock.now
func now() -> Double { let d = start.duration(to: clock.now).components; return Double(d.seconds) + Double(d.attoseconds) / 1e18 }
func sleep(until t: Double) { let left = t - now(); if left > 0 { usleep(UInt32(left * 1_000_000)) } }
func rest(_ seconds: Double) { sleep(until: now() + seconds) }

final class Performer {
  var dice: Dice
  let origin: CGPoint
  var at: CGPoint
  var track: [[Double]] = []
  var presses: [Double] = []
  var keys: [Double] = []

  init(seed: UInt64, origin: CGPoint) {
    dice = Dice(state: seed)
    self.origin = origin
    at = CGEvent(source: nil)!.location
  }

  func note() { track.append([now(), at.x - origin.x, at.y - origin.y].map { ($0 * 1000).rounded() / 1000 }) }

  func post(_ type: CGEventType) {
    let e = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: .left)!
    if type != .mouseMoved { e.setIntegerValueField(.mouseEventClickState, value: 1) }
    e.post(tap: .cghidEventTap)
    note()
  }

  /// One stroke: slow, fast, slow, and a little to one side of straight.
  func stroke(to end: CGPoint, seconds: Double, bow: Double, dragging: Bool = false) {
    let from = at, began = now()
    let dx = end.x - from.x, dy = end.y - from.y
    var t = 0.0
    while t < 1 {
      sleep(until: now() + 1.0 / 120)
      t = min(1, (now() - began) / seconds)
      let u = pow(t, 0.88)   // the fastest part comes a little before the middle
      let p = u * u * u * (10 - 15 * u + 6 * u * u)
      let side = sin(p * .pi) * bow
      at = CGPoint(x: from.x + dx * p - dy * side, y: from.y + dy * p + dx * side)
      post(dragging ? .leftMouseDragged : .mouseMoved)
    }
  }

  func move(to target: CGPoint, size: Double) {
    // Anywhere near the middle of the target will do, as for a person.
    let aim = CGPoint(x: target.x + dice.between(-0.12, 0.12) * size, y: target.y + dice.between(-2, 2))
    let far = hypot(aim.x - at.x, aim.y - at.y)
    guard far > 1 else { return }
    note()
    // Farther and smaller takes longer (Fitts's law).
    let seconds = (0.2 + 0.13 * log2(far / size + 1)) * dice.pace(0.08)
    let bow = dice.between(0.02, 0.06) * (dice.next() < 0.5 ? -1 : 1)
    if far > 420 && dice.next() < 0.6 {
      // A long throw lands a little off and is corrected.
      let off = dice.between(0.012, 0.025) * (dice.next() < 0.7 ? -1 : 1)
      let near = CGPoint(x: aim.x + (aim.x - at.x) * off, y: aim.y + (aim.y - at.y) * off + dice.between(-3, 3))
      stroke(to: near, seconds: seconds, bow: bow)
      rest(dice.between(0.02, 0.05))
      stroke(to: aim, seconds: dice.between(0.14, 0.2), bow: 0)
    } else {
      stroke(to: aim, seconds: seconds, bow: bow)
    }
  }

  func press() {
    rest(dice.between(0.12, 0.22))
    presses.append(now())
    post(.leftMouseDown)
    rest(dice.between(0.07, 0.1))
    post(.leftMouseUp)
  }

  func drag(to target: CGPoint, seconds: Double) {
    rest(dice.between(0.12, 0.22))
    presses.append(now())
    post(.leftMouseDown)
    rest(dice.between(0.05, 0.08))
    stroke(to: target, seconds: seconds, bow: dice.between(-0.01, 0.01), dragging: true)
    rest(dice.between(0.05, 0.1))
    post(.leftMouseUp)
  }

  func key(_ code: CGKeyCode, _ flags: CGEventFlags, held: Double) {
    keys.append(now())
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
      e.flags = flags
      e.post(tap: .cghidEventTap)
      if down { rest(held) }
    }
  }

  func type(_ text: String) throws {
    var last: Character = " "
    for (i, ch) in text.enumerated() {
      guard let (code, shift) = codes[ch] else { throw Failure(message: "no key for \(ch)") }
      var gap = 0.105 * dice.pace(0.3)
      if ch == last { gap *= 0.8 }                       // the same key again is quick
      if last == " " { gap += dice.between(0.02, 0.09) }  // the next word
      if ",.;:!?".contains(last) { gap += dice.between(0.1, 0.25) }
      if shift { gap += dice.between(0.03, 0.07) }
      if i > 0 { rest(gap) }
      key(code, shift ? .maskShift : [], held: dice.between(0.03, 0.05))
      last = ch
    }
  }

  func run(_ line: String) throws {
    let words = line.split(separator: " ").map(String.init)
    func number(_ i: Int) throws -> Double {
      guard words.count > i, let n = Double(words[i]) else { throw Failure(message: "a number is missing: \(line)") }
      return n
    }
    func spot() throws -> CGPoint { CGPoint(x: origin.x + (try number(1)), y: origin.y + (try number(2))) }
    switch words[0] {
    case "move": move(to: try spot(), size: words.count > 3 ? try number(3) : 40)
    case "click": move(to: try spot(), size: words.count > 3 ? try number(3) : 40); press()
    case "press": press()
    case "drag": drag(to: try spot(), seconds: words.count > 3 ? try number(3) : 1)
    case "type": try type(String(line.dropFirst(5)))
    case "wait": rest(try number(1))
    case "key":
      guard words.count > 1 else { throw Failure(message: "no key named: \(line)") }
      var flags: CGEventFlags = []
      for m in words.dropFirst(2) {
        switch m {
        case "command": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option": flags.insert(.maskAlternate)
        case "control": flags.insert(.maskControl)
        default: throw Failure(message: "not a modifier: \(m)")
        }
      }
      if words[1].count > 1, let code = CGKeyCode(words[1]) {
        key(code, flags, held: 0.05)
      } else if words[1].count == 1, let (code, shift) = codes[Character(words[1])] {
        key(code, shift ? flags.union(.maskShift) : flags, held: 0.05)
      } else { throw Failure(message: "no key for \(words[1])") }
    default: throw Failure(message: "not a step: \(line)")
    }
  }
}

/// Writes the screen's frames with their own times. The first one is time 0.
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let writer: AVAssetWriter
  let input: AVAssetWriterInput
  let queue = DispatchQueue(label: "frames")
  var stream: SCStream!
  var first: CMTime?
  var latest: CMSampleBuffer?
  let began = DispatchSemaphore(value: 0)

  init(path: String, region: CGRect, pointer: Bool) async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first(where: { $0.frame.contains(region) }) else {
      throw Failure(message: "the region is not on one display")
    }
    let filter = SCContentFilter(display: display, excludingWindows: [])
    let config = SCStreamConfiguration()
    let scale = Double(filter.pointPixelScale)
    config.sourceRect = region.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
    config.width = Int(region.width * scale)
    config.height = Int(region.height * scale)
    config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    config.showsCursor = pointer
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.colorSpaceName = CGColorSpace.sRGB
    let url = URL(fileURLWithPath: path)
    try? FileManager.default.removeItem(at: url)
    writer = try AVAssetWriter(url: url, fileType: .mov)
    // ProRes: nothing is lost before the last encode.
    input = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.proRes422, AVVideoWidthKey: config.width, AVVideoHeightKey: config.height,
    ])
    input.expectsMediaDataInRealTime = true
    writer.add(input)
    super.init()
    stream = SCStream(filter: filter, configuration: config, delegate: self)
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    guard writer.startWriting() else { throw writer.error ?? Failure(message: "can't write \(path)") }
    try await stream.startCapture()
  }

  func stream(_ s: SCStream, didOutputSampleBuffer b: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, b.imageBuffer != nil,
      let info = CMSampleBufferGetSampleAttachmentsArray(b, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
      let status = info.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue
    else { return }
    if first == nil {
      first = b.presentationTimeStamp
      writer.startSession(atSourceTime: b.presentationTimeStamp)
      // The track counts from this frame's own time, not from when it got here.
      let late = CMTimeSubtract(CMClockGetTime(CMClockGetHostTimeClock()), b.presentationTimeStamp).seconds
      start = clock.now - .seconds(late)
      began.signal()
    }
    if input.isReadyForMoreMediaData { input.append(b) }
    latest = b
  }

  func finish() async throws {
    try await stream.stopCapture()
    queue.sync {}
    // The last picture stays up until the end, however long ago it came.
    writer.endSession(atSourceTime: CMTimeAdd(first!, CMTime(seconds: now(), preferredTimescale: 600)))
    input.markAsFinished()
    await writer.finishWriting()
    if writer.status != .completed { throw writer.error ?? Failure(message: "the recording failed") }
  }
}

var args = Array(CommandLine.arguments.dropFirst())
var record: (String, CGRect)?
var trackPath: String?
var origin = CGPoint.zero
var pointer = true
var seed: UInt64 = 1
do {
  func take() throws -> String {
    guard !args.isEmpty else { throw Failure(message: "an argument is missing") }
    return args.removeFirst()
  }
  func value() throws -> Double {
    guard let n = Double(try take()) else { throw Failure(message: "not a number") }
    return n
  }
  while !args.isEmpty {
    switch try take() {
    case "--record":
      record = (try take(), CGRect(x: try value(), y: try value(), width: try value(), height: try value()))
    case "--track": trackPath = try take()
    case "--origin": origin = CGPoint(x: try value(), y: try value())
    case "--no-pointer": pointer = false
    case "--seed": seed = UInt64(try value())
    default: throw Failure(message: "not an option (see the top of perform.swift)")
    }
  }
  var steps: [String] = []
  while let line = readLine() {
    let step = line.trimmingCharacters(in: .whitespaces)
    if !step.isEmpty && !step.hasPrefix("#") { steps.append(step) }
  }
  var recorder: Recorder?
  if let (path, region) = record {
    let r = try await Recorder(path: path, region: region, pointer: pointer)
    let got = await Task.detached { r.began.wait(timeout: .now() + 5) == .success }.value
    guard got else { throw Failure(message: "no picture came (screen recording allowed?)") }
    recorder = r
  }
  let performer = Performer(seed: seed, origin: origin)
  performer.note()
  for step in steps { try performer.run(step) }
  try await recorder?.finish()
  if let trackPath {
    let out: [String: Any] = ["path": performer.track, "presses": performer.presses, "keys": performer.keys]
    try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]).write(to: URL(fileURLWithPath: trackPath))
  }
} catch {
  FileHandle.standardError.write(Data("perform: \((error as? Failure)?.message ?? "\(error)")\n".utf8))
  exit(1)
}
