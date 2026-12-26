import Foundation
import CoreMedia

struct DisplayCriteriaDetector {
    private var lastCriteria: (mode: HDRMode, fps: Double)?

    static func classifyHDRMode(primaries: String?, gamma: String?) -> HDRMode {
        guard primaries == "bt.2020" || primaries == "bt.2020-ncl" else { return .sdr }
        switch gamma {
        case "pq": return .hdr10
        case "hlg": return .hlg
        default: return .sdr
        }
    }

    mutating func reset() {
        lastCriteria = nil
    }

    mutating func update(primaries: String?, gamma: String?, fps: Double) -> (mode: HDRMode, fps: Double)? {
        let mode = Self.classifyHDRMode(primaries: primaries, gamma: gamma)
        let frameRate = fps <= 0 ? 24.0 : fps
        if let lastCriteria, lastCriteria.mode == mode && lastCriteria.fps == frameRate {
            return nil
        }
        lastCriteria = (mode, frameRate)
        return lastCriteria
    }
}

enum DisplayFormatDescriptionFactory {
    static func createFormatDescription(for hdrMode: HDRMode) -> CMFormatDescription? {
        let isSDR = hdrMode == .sdr
        let transferFunction: CFString
        switch hdrMode {
        case .sdr:
            transferFunction = kCMFormatDescriptionTransferFunction_ITU_R_709_2
        case .hdr10, .dolbyVision:
            transferFunction = kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ
        case .hlg:
            transferFunction = kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG
        }

        // tvOS needs a format description to match the refresh rate for SDR.
        var extensions: [String: Any] = [
            kCMFormatDescriptionExtension_ColorPrimaries as String: isSDR
                ? kCMFormatDescriptionColorPrimaries_ITU_R_709_2 : kCMFormatDescriptionColorPrimaries_ITU_R_2020,
            kCMFormatDescriptionExtension_TransferFunction as String: transferFunction,
            kCMFormatDescriptionExtension_YCbCrMatrix as String: isSDR
                ? kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2 : kCMFormatDescriptionYCbCrMatrix_ITU_R_2020,
        ]
        if !isSDR {
            extensions[kCMFormatDescriptionExtension_FullRangeVideo as String] = true
        }

        var formatDescription: CMFormatDescription?
        let status = CMVideoFormatDescriptionCreate(
            allocator: kCFAllocatorDefault,
            codecType: kCMVideoCodecType_HEVC,
            width: isSDR ? 1920 : 3840,
            height: isSDR ? 1080 : 2160,
            extensions: extensions as CFDictionary,
            formatDescriptionOut: &formatDescription
        )
        return status == noErr ? formatDescription : nil
    }
}
