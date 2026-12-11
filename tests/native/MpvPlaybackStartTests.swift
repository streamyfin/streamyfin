import Foundation

/// When the renderer may follow mpv's clock. Resuming at 18:16, the time under
/// the controls counted 18:16, 18:17, ... for 10 to 12 seconds with nothing on
/// screen, then snapped back when the picture came: mpv had opened the file
/// (FILE_LOADED) and the renderer ended the loading there, but the start seek
/// and the first frame were still waiting for the server. The same early end
/// let Auto quality count the rest of the open as a stall and step the stream
/// down to the lowest cap before it had played. These cases pin the start the
/// renderer waits for: the load's first playback restart.
@main
enum MpvPlaybackStartTests {
    static func expect(_ actual: Bool, _ expected: Bool, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        var start = MpvPlaybackStart()
        start.loadRequested()
        expect(start.hasStarted, false, "a load whose file is open but has not played is still opening")

        expect(start.playbackRestarted(loadPending: false), true, "the load's first restart starts its playback")
        expect(start.hasStarted, true, "the load plays from its first restart")

        expect(start.playbackRestarted(loadPending: false), false, "a later restart ends a seek, it starts nothing")
        expect(start.hasStarted, true, "a seek does not reopen the load")

        // An in-place swap (Auto quality, a track or subtitle change): the new
        // stream opens from the beginning, and until mpv starts its file the
        // events still come from the file it replaces.
        start.loadRequested()
        expect(start.hasStarted, false, "a stream swapped in is opening again")
        expect(start.playbackRestarted(loadPending: true), false, "a seek ending in the replaced file does not start the new one")
        expect(start.hasStarted, false, "the new stream waits for a restart of its own")
        expect(start.playbackRestarted(loadPending: false), true, "the new stream starts at its own first restart")

        print("MpvPlaybackStartTests passed")
    }
}
