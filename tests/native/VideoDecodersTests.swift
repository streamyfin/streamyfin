import CoreMedia

/// The device profile follows what is found here, so a wrong answer either
/// converts files the device plays or hands it files it cannot.
@main
enum VideoDecodersTests {
  static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
    precondition(condition, message())
  }

  /// A device that says yes to these levels, given as the end of a codec string.
  static func rates(_ levels: [String], opens8k: @escaping (CMVideoCodecType) -> Bool?) -> [String: Int]? {
    let support = VideoDecoders.support(
      isPlayable: { type in levels.contains { type.contains($0) } }, opens8k: opens8k)
    return support?["max8kFrameRate"] as? [String: Int]
  }

  static func main() {
    for (hevc, av1, rate) in [("L180", ".16M", 30), ("L183", ".17M", 60), ("L186", ".18M", 120)] {
      let takes = rates([hevc, av1]) { _ in true }
      expect(takes == ["hevc": rate, "av1": rate, "vp9": 30], "8K at \(hevc): \(String(describing: takes))")
      let stops = rates([hevc, av1]) { _ in false }
      expect(stops == ["hevc": 0, "av1": 0, "vp9": 0], "4K at \(hevc): \(String(describing: stops))")
      let onlyHevc = rates([hevc, av1]) { $0 == kCMVideoCodecType_HEVC }
      expect(onlyHevc == ["hevc": rate, "av1": 0, "vp9": 0], "HEVC alone: \(String(describing: onlyHevc))")
    }

    let onlyVp9 = rates([]) { $0 == kCMVideoCodecType_VP9 }
    expect(onlyVp9 == ["hevc": 0, "av1": 0, "vp9": 30], "VP9 alone: \(String(describing: onlyVp9))")

    // No level under 6 holds an 8K picture, so no decoder is opened to ask. VP9 has no level to read.
    var opened: [CMVideoCodecType] = []
    let low = rates(["L156", "L153", ".13M"]) { opened.append($0); return false }
    expect(low == ["hevc": 0, "av1": 0, "vp9": 0], "level 5: \(String(describing: low))")
    expect(opened == [kCMVideoCodecType_VP9], "level 5 opened \(opened)")

    let level = VideoDecoders.support(isPlayable: { $0.contains("L183") }, opens8k: { _ in false })?["hevcLevel"]
    expect(level as? Int == 183, "level \(String(describing: level))")
    let none = VideoDecoders.support(isPlayable: { _ in false }, opens8k: { _ in true })
    expect(none != nil && none?["hevcLevel"] == nil, "a device that says no to every level has none")
    // A decoder that cannot be opened for now is no refusal: the app asks again later.
    let busy = VideoDecoders.support(isPlayable: { $0.contains("L183") }, opens8k: { _ in nil })
    expect(busy == nil, "a busy decoder answered \(String(describing: busy))")
    let busyVp9 = VideoDecoders.support(
      isPlayable: { _ in false }, opens8k: { $0 == kCMVideoCodecType_VP9 ? nil : true })
    expect(busyVp9 == nil, "a busy VP9 decoder answered \(String(describing: busyVp9))")

    // The question is only as good as the format it is asked about.
    for codec in [kCMVideoCodecType_HEVC, kCMVideoCodecType_AV1, kCMVideoCodecType_VP9] {
      let format = VideoDecoders.format8k(codec)
      let size = format.map(CMVideoFormatDescriptionGetDimensions)
      expect(size?.width == 7680 && size?.height == 4320, "asked about \(String(describing: size))")
      expect(format.map(CMFormatDescriptionGetMediaSubType) == codec, "asked about another codec")
    }
    let mac = [kCMVideoCodecType_HEVC, kCMVideoCodecType_AV1, kCMVideoCodecType_VP9].map(VideoDecoders.opens8k)
    print(
      "VideoDecoders tests passed. This Mac opens 8K: HEVC \(mac[0] ?? false), AV1 \(mac[1] ?? false), VP9 \(mac[2] ?? false)"
    )
  }
}
