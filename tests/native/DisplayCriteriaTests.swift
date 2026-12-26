import CoreMedia
import Foundation

@main
enum DisplayCriteriaTests {
    static func main() {
        testHDRClassification()
        testDetectorLifecycle()
        testFrameRates()
        testFormatDescriptions()
        print("DisplayCriteria tests passed")
    }

    private static func testHDRClassification() {
        let cases: [(primaries: String?, gamma: String?, mode: HDRMode)] = [
            (nil, nil, .sdr),
            ("bt.709", "bt.1886", .sdr),
            ("bt.2020", "pq", .hdr10),
            ("bt.2020-ncl", "hlg", .hlg),
            ("bt.2020", "bt.1886", .sdr),
            ("bt.2020", nil, .sdr),
        ]
        for (primaries, gamma, mode) in cases {
            precondition(
                DisplayCriteriaDetector.classifyHDRMode(primaries: primaries, gamma: gamma) == mode,
                "Unexpected classification for \(primaries ?? "nil") / \(gamma ?? "nil")"
            )
        }
    }

    private static func testDetectorLifecycle() {
        var detector = DisplayCriteriaDetector()
        let loaded = detector.update(primaries: nil, gamma: nil, fps: 23.976)
        precondition(loaded?.mode == .sdr && loaded?.fps == 23.976, "FILE_LOADED emits SDR at the container frame rate")

        // tvOS can first expose HDR metadata at VIDEO_RECONFIG. See https://github.com/streamyfin/streamyfin/issues/1902
        let reconfigured = detector.update(primaries: "bt.2020", gamma: "pq", fps: 23.976)
        precondition(reconfigured?.mode == .hdr10 && reconfigured?.fps == 23.976, "VIDEO_RECONFIG emits the resolved HDR mode")
        precondition(
            detector.update(primaries: "bt.2020", gamma: "pq", fps: 23.976) == nil,
            "Duplicate VIDEO_RECONFIG does not emit"
        )

        detector.reset()
        let nextFile = detector.update(primaries: nil, gamma: nil, fps: 23.976)
        precondition(nextFile?.mode == .sdr && nextFile?.fps == 23.976, "The next file emits SDR")

        detector.reset()
        let sameCriteria = detector.update(primaries: nil, gamma: nil, fps: 23.976)
        precondition(sameCriteria?.mode == .sdr && sameCriteria?.fps == 23.976, "A new file emits even when its criteria match")
    }

    private static func testFrameRates() {
        var detector = DisplayCriteriaDetector()
        let fallback = detector.update(primaries: nil, gamma: nil, fps: 0)
        precondition(fallback?.fps == 24.0, "An unavailable frame rate falls back to 24 Hz")
        precondition(detector.update(primaries: nil, gamma: nil, fps: -1) == nil, "Deduplication uses the normalized frame rate")
        let resolved = detector.update(primaries: nil, gamma: nil, fps: 23.976)
        precondition(resolved?.mode == .sdr && resolved?.fps == 23.976, "A frame rate change emits even when the HDR mode matches")
    }

    private static func testFormatDescriptions() {
        let cases: [(HDRMode, CFString, CFString, CFString)] = [
            (.sdr, kCMFormatDescriptionColorPrimaries_ITU_R_709_2, kCMFormatDescriptionTransferFunction_ITU_R_709_2, kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2),
            (.hdr10, kCMFormatDescriptionColorPrimaries_ITU_R_2020, kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ, kCMFormatDescriptionYCbCrMatrix_ITU_R_2020),
            (.dolbyVision, kCMFormatDescriptionColorPrimaries_ITU_R_2020, kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ, kCMFormatDescriptionYCbCrMatrix_ITU_R_2020),
            (.hlg, kCMFormatDescriptionColorPrimaries_ITU_R_2020, kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG, kCMFormatDescriptionYCbCrMatrix_ITU_R_2020),
        ]
        for (mode, primaries, transfer, matrix) in cases {
            guard let description = DisplayFormatDescriptionFactory.createFormatDescription(for: mode) else {
                preconditionFailure("Missing format description for \(mode)")
            }
            precondition(
                CMFormatDescriptionGetExtension(description, extensionKey: kCMFormatDescriptionExtension_ColorPrimaries) as? String == primaries as String,
                "Unexpected color primaries for \(mode)"
            )
            precondition(
                CMFormatDescriptionGetExtension(description, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String == transfer as String,
                "Unexpected transfer function for \(mode)"
            )
            precondition(
                CMFormatDescriptionGetExtension(description, extensionKey: kCMFormatDescriptionExtension_YCbCrMatrix) as? String == matrix as String,
                "Unexpected YCbCr matrix for \(mode)"
            )
            let dimensions = CMVideoFormatDescriptionGetDimensions(description)
            let codec = CMFormatDescriptionGetMediaSubType(description)
            if mode == .sdr {
                precondition(dimensions.width == 1920 && dimensions.height == 1080, "SDR has 1080p dimensions")
                precondition(codec == kCMVideoCodecType_HEVC || codec == kCMVideoCodecType_H264, "SDR uses HEVC or H.264")
            } else {
                precondition(dimensions.width == 3840 && dimensions.height == 2160, "HDR has 4K dimensions")
                precondition(codec == kCMVideoCodecType_HEVC, "HDR uses HEVC")
                precondition(
                    CMFormatDescriptionGetExtension(description, extensionKey: kCMFormatDescriptionExtension_FullRangeVideo) as? Bool == true,
                    "HDR uses full video range"
                )
            }
        }
    }
}
