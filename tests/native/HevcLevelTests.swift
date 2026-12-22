/// The device profile claims the level found here, so a wrong search either
/// transcodes files the device plays or hands it files it cannot.
@main
enum HevcLevelTests {
  static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
    precondition(condition, message())
  }

  static func mimeType(_ level: Int) -> String {
    "video/mp4; codecs=\"hvc1.2.4.L\(level).B0\""
  }

  static func main() {
    var asked: [String] = []
    let none = HevcLevel.highest { asked.append($0); return false }
    expect(none == nil, "a device that says no to every level has none")
    expect(asked == [186, 183, 180, 156, 153].map(mimeType), "asked \(asked)")

    for level in [186, 183, 180, 156, 153] {
      let playable = Set([186, 183, 180, 156, 153].filter { $0 <= level }.map(mimeType))
      let found = HevcLevel.highest { playable.contains($0) }
      expect(found == level, "a device up to \(level) answered \(String(describing: found))")
    }
    print("HevcLevel tests passed")
  }
}
