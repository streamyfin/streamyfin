import Foundation

/// iOS invalidates the VideoToolbox session of an app it takes off the screen
/// (`invalid session, -12903`). That says nothing about the stream, but mpv
/// counts it as a decoding failure and moves the file to software decoding for
/// good. On an iPhone it happened in the background, and also after the return:
/// FFmpeg restarts the session in the middle of a group of pictures, the frames
/// that follow miss their references (-17694) until the next key frame, and
/// those failures alone reach mpv's fallback threshold. Composited subtitles
/// then vanished (Core Image cannot read mpv's software frames). These cases pin
/// when hardware decoding is asked for again.
@main
enum HardwareDecodingWatchTests {
    static func expect(_ actual: Bool, _ expected: Bool, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        // Lost in the background: restored once the layer can be seen, once.
        var watch = HardwareDecodingWatch()
        expect(watch.decoderChanged(hardware: true, visible: true), false, "hardware decoding starts")
        watch.layerHidden()
        expect(watch.decoderChanged(hardware: false, visible: false), false, "lost off screen: nothing to do yet")
        expect(watch.layerVisible(), true, "back on screen: restore")
        expect(watch.layerVisible(), false, "a second activation does not restore again")

        // Lost right after the return, on screen: restored at once.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        watch.layerHidden()
        expect(watch.layerVisible(), false, "back on screen with hardware decoding still on")
        expect(watch.decoderChanged(hardware: false, visible: true), true,
               "lost after a trip off screen, on screen now: restore at once")

        // Lost off screen without a notification first (picture in picture
        // closed while the app is away).
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        expect(watch.decoderChanged(hardware: false, visible: false), false, "lost while nothing shows the layer")
        expect(watch.layerVisible(), true, "restored when the layer shows again")

        // Lost on screen with no trip away: a failure of the stream, kept.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        expect(watch.decoderChanged(hardware: false, visible: true), false, "a failure on screen stays on software")
        expect(watch.layerVisible(), false, "and is not retried on the next activation")

        // A stream with no hardware decoder (AV1) never had it to lose: no
        // re-seek on every return to the app.
        watch = HardwareDecodingWatch()
        watch.layerHidden()
        expect(watch.decoderChanged(hardware: false, visible: false), false, "software from the start")
        expect(watch.layerVisible(), false, "nothing to restore for software from the start")

        // Back to hardware: a later failure on screen is the stream's again.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        watch.layerHidden()
        _ = watch.decoderChanged(hardware: false, visible: false)
        expect(watch.layerVisible(), true, "restored")
        _ = watch.decoderChanged(hardware: false, visible: true)
        expect(watch.decoderChanged(hardware: true, visible: true), false, "hardware decoding is back")
        expect(watch.decoderChanged(hardware: false, visible: true), false,
               "a failure on screen after the restore is not retried")

        // The renderer's own decoder switches (the restore itself, the reset
        // for a layer failure) are not losses.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        watch.layerHidden()
        watch.decoderSwitchedOnPurpose(toHardware: true)
        expect(watch.decoderChanged(hardware: false, visible: true), false, "a switch made on purpose")
        expect(watch.layerVisible(), false, "and nothing restored for it")

        // The last decoder reset stays on software on purpose. Made with nothing
        // showing the layer, its "no" is not a loss off screen either.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        watch.decoderSwitchedOnPurpose(toHardware: false)
        expect(watch.decoderChanged(hardware: false, visible: false), false, "the last reset, off screen")
        expect(watch.layerVisible(), false, "the last reset is not undone on the return")

        // A new file starts over.
        watch = HardwareDecodingWatch()
        _ = watch.decoderChanged(hardware: true, visible: true)
        _ = watch.decoderChanged(hardware: false, visible: false)
        watch.fileStarted()
        expect(watch.layerVisible(), false, "a new file restores nothing from the last one")

        print("HardwareDecodingWatchTests passed")
    }
}
