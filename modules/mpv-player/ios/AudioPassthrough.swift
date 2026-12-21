import Foundation

/// Which audio mpv leaves undecoded on Apple TV, as its `audio-spdif` list.
///
/// E-AC-3 goes to the system's Dolby decoder as it is (ao_avfoundation's
/// compressed sink, MPVKit patch 0008): that is the only way Dolby Atmos
/// reaches an HDMI receiver, since mpv's own decoder gives the 5.1 bed and
/// drops the objects. Everything else is decoded to PCM for ao_audiounit.
///
/// A bitstream skips mpv's filters and its software volume, so anything that
/// needs them turns passthrough off rather than silently not applying.
/// Kept free of mpv so `scripts/ios/test-audio-passthrough.sh` runs on macOS.
struct AudioPassthrough: Equatable {
    var speed: Double = 1
    var dialogueBoost = false
    var monoDownmix = false
    /// mpv's `volume`, in percent. Above 100 is a gain only the decoded path has.
    var volumePercent = 100
    /// False on an MPVKit older than patch 0008: it has no compressed sink and
    /// no spdif muxer, and its passthrough decoder stalls playback at the start.
    var compressedSinkAvailable = true

    var spdifCodecs: String {
        let needsDecodedAudio = !compressedSinkAvailable || speed != 1 || dialogueBoost || monoDownmix || volumePercent > 100
        return needsDecodedAudio ? "" : "eac3"
    }
}
