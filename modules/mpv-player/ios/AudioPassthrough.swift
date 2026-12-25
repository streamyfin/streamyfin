import Foundation

/// Which audio mpv leaves undecoded on Apple TV, as its `audio-spdif` list.
///
/// E-AC-3 goes to the system's Dolby decoder as it is (ao_avfoundation's
/// compressed sink, streamyfin/MPVKit#13): that is the only way Dolby Atmos
/// reaches an HDMI receiver, since mpv's own decoder gives the 5.1 bed and
/// drops the objects. Everything else is decoded to PCM for ao_audiounit.
///
/// A bitstream skips mpv's filters, its software volume and its mute, so anything that
/// needs them turns passthrough off rather than silently not applying.
/// Kept free of mpv so `scripts/ios/test-audio-passthrough.sh` runs on macOS.
struct AudioPassthrough: Equatable {
    var speed: Double = 1
    var dialogueBoost = false
    var monoDownmix = false
    var muted = false
    /// mpv's `volume`, in percent. On tvOS the sink plays at full level whatever it says.
    var volumePercent = 100
    /// False on an MPVKit without streamyfin/MPVKit#13: it has no compressed sink and
    /// no spdif muxer, and its passthrough decoder stalls playback at the start.
    var compressedSinkAvailable = true

    var spdifCodecs: String {
        let needsDecodedAudio = !compressedSinkAvailable || speed != 1 || dialogueBoost || monoDownmix || muted
            || volumePercent != 100
        return needsDecodedAudio ? "" : "eac3"
    }

    /// Whether mpv's `audio-out-params/format` names a bitstream ("spdif-eac3")
    /// and not samples ("floatp"). Only the compressed sink holds audio it has
    /// taken and not played yet, which the decoder that follows must redo.
    static func isBitstream(outputFormat: String?) -> Bool {
        outputFormat?.hasPrefix("spdif-") == true
    }
}
