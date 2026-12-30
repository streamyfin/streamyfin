import CoreMedia
import VideoToolbox

/// What the device decodes in hardware, for the device profile. The system has no picture
/// size to read: it says yes or no to one level at a time, which names a rate at 8K, and
/// opening a decoder on an 8K format says whether the chip goes that far.
/// Kept free of AVFoundation so `scripts/ios/test-video-decoders.sh` can answer for it.
enum VideoDecoders {
  /// The rate each level allows at 8K. Lower levels do not hold an 8K picture.
  private static let hevcRates = [186: 120, 183: 60, 180: 30]
  /// AV1 numbers its levels from 0: 16 is 6.0.
  private static let av1Rates = [(level: 18, rate: 120), (level: 17, rate: 60), (level: 16, rate: 30)]
  /// The system names no level for VP9: this is the first rate of 8K, and the one it is trusted for.
  private static let vp9Rate8k = 30

  /// `VideoDecoders` in utils/profiles/codecSupport.ts, or nil when a decoder cannot be asked for now.
  static func support(
    isPlayable: (String) -> Bool, opens8k: (CMVideoCodecType) -> Bool?
  ) -> [String: Any]? {
    let hevcLevel = HevcLevel.highest(isPlayable: isPlayable)
    let hevcRate = hevcLevel.flatMap { hevcRates[$0] }
    let av1Rate = av1Rates.first { isPlayable("video/mp4; codecs=\"av01.0.\($0.level)M.10\"") }?.rate
    // No level holds 8K: no decoder is opened to ask.
    guard let hevcOpens = hevcRate == nil ? false : opens8k(kCMVideoCodecType_HEVC),
      let av1Opens = av1Rate == nil ? false : opens8k(kCMVideoCodecType_AV1),
      let vp9Opens = opens8k(kCMVideoCodecType_VP9)
    else { return nil }
    var support: [String: Any] = [
      "max8kFrameRate": [
        "hevc": hevcOpens ? hevcRate ?? 0 : 0,
        "av1": av1Opens ? av1Rate ?? 0 : 0,
        "vp9": vp9Opens ? vp9Rate8k : 0,
      ]
    ]
    support["hevcLevel"] = hevcLevel
    return support
  }

  /// Whether the chip takes 8K, asked as the player does: by opening a decoder. Nil when the
  /// system has none to give for now, which says nothing of the chip.
  static func opens8k(_ codec: CMVideoCodecType) -> Bool? {
    // No level stands guard for VP9: a device without the decoder opens nothing.
    if codec == kCMVideoCodecType_VP9 {
      guard SupplementalDecoders.registered, VTIsHardwareDecodeSupported(codec) else { return false }
    }
    // A software decoder opens at any size, and older systems cannot be told to refuse it.
    guard #available(iOS 17.0, tvOS 17.0, *), let format = format8k(codec) else { return false }
    var session: VTDecompressionSession?
    let status = VTDecompressionSessionCreate(
      allocator: nil, formatDescription: format,
      decoderSpecification: [
        kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder: true
      ] as CFDictionary,
      imageBufferAttributes: nil, outputCallback: nil, decompressionSessionOut: &session)
    if status == kVTVideoDecoderNotAvailableNowErr { return nil }
    guard status == noErr, let session else { return false }
    VTDecompressionSessionInvalidate(session)
    return true
  }

  /// The description of a 7680x4320, 10-bit, level 6 file.
  static func format8k(_ codec: CMVideoCodecType) -> CMFormatDescription? {
    var format: CMFormatDescription?
    switch codec {
    case kCMVideoCodecType_HEVC:
      let sizes = hevcParameterSets.map(\.count)
      let bytes = hevcParameterSets.flatMap { $0 }
      bytes.withUnsafeBufferPointer { buffer in
        guard let start = buffer.baseAddress else { return }
        var offset = 0
        let pointers = sizes.map { size in
          defer { offset += size }
          return start + offset
        }
        CMVideoFormatDescriptionCreateFromHEVCParameterSets(
          allocator: nil, parameterSetCount: sizes.count, parameterSetPointers: pointers,
          parameterSetSizes: sizes, nalUnitHeaderLength: 4, extensions: nil,
          formatDescriptionOut: &format)
      }
    case kCMVideoCodecType_AV1:
      format = format8k(codec, atom: "av1C", av1Configuration)
    case kCMVideoCodecType_VP9:
      format = format8k(codec, atom: "vpcC", vp9Configuration)
    default:
      break
    }
    return format
  }

  private static func format8k(
    _ codec: CMVideoCodecType, atom: String, _ configuration: [UInt8]
  ) -> CMFormatDescription? {
    let atoms = [kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms: [atom: Data(configuration)]]
    var format: CMFormatDescription?
    CMVideoFormatDescriptionCreate(
      allocator: nil, codecType: codec, width: 7680, height: 4320,
      extensions: atoms as CFDictionary, formatDescriptionOut: &format)
    return format
  }

  /// VPS, SPS and PPS, as x265 writes them.
  private static let hevcParameterSets: [[UInt8]] = [
    [
      0x40, 0x01, 0x0c, 0x01, 0xff, 0xff, 0x02, 0x20, 0x00, 0x00, 0x03, 0x00, 0x90, 0x00, 0x00, 0x03,
      0x00, 0x00, 0x03, 0x00, 0xb4, 0x95, 0x94, 0x09,
    ],
    [
      0x42, 0x01, 0x01, 0x02, 0x20, 0x00, 0x00, 0x03, 0x00, 0x90, 0x00, 0x00, 0x03, 0x00, 0x00, 0x03,
      0x00, 0xb4, 0xa0, 0x00, 0xf0, 0x08, 0x00, 0x43, 0x84, 0xd9, 0x65, 0x65, 0x4a, 0x4c, 0x2f, 0x01,
      0x68, 0x08, 0x00, 0x00, 0x03, 0x00, 0x08, 0x00, 0x00, 0x03, 0x00, 0xc0, 0x40,
    ],
    [
      0x44, 0x01, 0xc0, 0x73, 0xc1, 0x89,
    ],
  ]

  /// The `av1C` box, as SVT-AV1 writes it.
  private static let av1Configuration: [UInt8] = [
    0x81, 0x10, 0x4c, 0x00, 0x0a, 0x0d, 0x02, 0x00, 0x00, 0x82, 0x99, 0x9d, 0xff, 0x86, 0xf8, 0x05,
    0xf0, 0x80, 0x80,
  ]

  /// The `vpcC` box: profile 2, level 6.0, 10-bit 4:2:0, BT.2020 PQ.
  private static let vp9Configuration: [UInt8] = [
    0x01, 0x00, 0x00, 0x00, 0x02, 0x3c, 0xa2, 0x09, 0x10, 0x09, 0x00, 0x00,
  ]
}
