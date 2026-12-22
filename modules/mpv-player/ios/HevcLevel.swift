/// Finds the highest HEVC level a device plays. The system only answers yes or
/// no for one level at a time, so ask from the highest down.
/// Kept free of AVFoundation so `scripts/ios/test-hevc-level.sh` can answer for it.
enum HevcLevel {
  /// level_idc of 6.2, 6.1, 6, 5.2 and 5.1.
  private static let levels = [186, 183, 180, 156, 153]

  static func highest(isPlayable: (String) -> Bool) -> Int? {
    levels.first { isPlayable("video/mp4; codecs=\"hvc1.2.4.L\($0).B0\"") }
  }
}
