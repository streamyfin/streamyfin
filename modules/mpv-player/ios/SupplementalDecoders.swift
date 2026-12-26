import CoreMedia
import VideoToolbox

/// Decoders the system has but only hands to an app that asks. VP9 is one, from iOS and tvOS 26.2.
/// FFmpeg asks on macOS only, so without this mpv decodes VP9 in software on a chip that could.
enum SupplementalDecoders {
  /// Asks once per process. False where the system cannot be asked.
  static let registered: Bool = {
    guard #available(iOS 26.2, tvOS 26.2, macOS 11.0, *) else { return false }
    VTRegisterSupplementalVideoDecoderIfAvailable(kCMVideoCodecType_VP9)
    return true
  }()
}
