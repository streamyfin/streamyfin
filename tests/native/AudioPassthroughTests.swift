import Foundation

/// What mpv hands the system's Dolby decoder undecoded on Apple TV. Only
/// E-AC-3, and only while nothing needs mpv's own audio processing: a
/// bitstream would play at 1x, unboosted, unmuted and in surround whatever was set.
@main
enum AudioPassthroughTests {
    static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
        precondition(condition, message())
    }

    static func main() {
        expect(AudioPassthrough().spdifCodecs == "eac3", "E-AC-3 passes through by default")
        expect(AudioPassthrough(speed: 1.5).spdifCodecs == "", "a speed change needs decoded audio")
        expect(AudioPassthrough(speed: 0.75).spdifCodecs == "", "so does slower playback")
        expect(AudioPassthrough(dialogueBoost: true).spdifCodecs == "", "dialogue boost is an mpv filter")
        expect(AudioPassthrough(monoDownmix: true).spdifCodecs == "", "mono downmix is mpv's mix")
        expect(AudioPassthrough(volumePercent: 150).spdifCodecs == "", "a volume boost is mpv's gain")
        expect(AudioPassthrough(volumePercent: 100).spdifCodecs == "eac3", "neutral volume keeps passthrough")
        expect(AudioPassthrough(compressedSinkAvailable: false).spdifCodecs == "", "an MPVKit without the sink decodes")
        expect(AudioPassthrough(volumePercent: 60).spdifCodecs == "", "so is a volume cut")
        expect(AudioPassthrough(muted: true).spdifCodecs == "", "a muted bitstream would still be heard")

        var state = AudioPassthrough(speed: 2)
        state.speed = 1
        expect(state.spdifCodecs == "eac3", "back at 1x passthrough returns")
        state.muted = true
        state.muted = false
        expect(state.spdifCodecs == "eac3", "unmuted passthrough returns")

        // The refresh seek on leaving passthrough is for the compressed sink only.
        expect(AudioPassthrough.isBitstream(outputFormat: "spdif-eac3"), "the sink holds audio it has not played")
        expect(!AudioPassthrough.isBitstream(outputFormat: "floatp"), "PCM on avfoundation, after audiounit failed, has none")
        expect(!AudioPassthrough.isBitstream(outputFormat: "s16"), "nor has any other sample format")
        expect(!AudioPassthrough.isBitstream(outputFormat: nil), "nor a player with no output open")
        print("AudioPassthrough tests passed")
    }
}
