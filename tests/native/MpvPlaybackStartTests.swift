import Foundation

/// When the renderer may follow mpv's clock and end its loading. Resuming at
/// 18:16, the time under the controls counted 18:16, 18:17, ... for 10 to 12
/// seconds with nothing on screen, then snapped back when the picture came: mpv
/// had opened the file (FILE_LOADED) and the renderer ended the loading there,
/// but the start seek and the first frame were still waiting for the server.
/// The same early end let Auto quality count the rest of the open as a stall
/// and step the stream down to the lowest cap before it had played. These cases
/// replay mpv's events through the answers the renderer applies.
@main
enum MpvPlaybackStartTests {
    static func expect<T: Equatable>(_ actual: T, _ expected: T, _ label: String) {
        precondition(
            actual == expected,
            "\(label): got \(String(describing: actual)), expected \(String(describing: expected))"
        )
    }

    static func main() {
        resumeHoldsUntilTheFirstFrame()
        seeksAndStallsAfterTheStart()
        seekDuringAStallWaitsForItsPicture()
        swappedStreamWaitsForItsOwnStart()
        failedLoadEndsTheLoading()
        print("MpvPlaybackStartTests passed")
    }

    /// The reported open: load() seeds the renderer's position with the resume
    /// point, and only the restart at the first frame moves it or ends the loading.
    static func resumeHoldsUntilTheFirstFrame() {
        var start = MpvPlaybackStart()
        var position = 1096.0
        start.loadRequested()
        expect(start.isLoading, true, "a load reads as loading from load()")

        expect(start.seekStarted(), nil, "the start seek keeps the loading")
        for timePos in [0.0, 1096.0] {
            let followed = start.timePosChanged(timePos)
            expect(followed, nil, "time-pos \(timePos) before the first frame is not a position")
            position = followed ?? position
        }
        expect(start.pausedForCacheChanged(false), nil, "a cache \"no\" before the first frame leaves the loading")
        expect(start.pausedForCacheChanged(true), nil, "a cache \"yes\" before the first frame starts no stall")
        expect(start.isLoading, true, "the open reads as loading up to its first frame")
        expect(position, 1096.0, "the open keeps the seeded position")

        let restart = start.playbackRestarted(loadPending: false)
        expect(restart.startsPlayback, true, "the first restart starts playback: the renderer reports mpv's position there")
        expect(restart.loading, false, "the first restart ends the loading")
        expect(start.timePosChanged(1097.0), 1097.0, "from then on the position follows mpv")
    }

    static func seeksAndStallsAfterTheStart() {
        var start = MpvPlaybackStart()
        start.loadRequested()
        _ = start.playbackRestarted(loadPending: false)

        expect(start.seekStarted(), true, "a seek during playback reads as loading")
        let seekEnd = start.playbackRestarted(loadPending: false)
        expect(seekEnd.startsPlayback, false, "a later restart ends a seek, it starts nothing")
        expect(seekEnd.loading, false, "the seek's restart ends its loading")

        expect(start.pausedForCacheChanged(true), true, "a stall of a playing load reads as loading")
        expect(start.pausedForCacheChanged(true), nil, "a repeated stall changes nothing")
        expect(start.pausedForCacheChanged(false), false, "the stall's end ends the loading")
    }

    /// mpv drops its cache pause as a seek begins (reset_playback_state in
    /// player/playloop.c) and says so right after the SEEK event, seconds
    /// before the picture on a slow server.
    static func seekDuringAStallWaitsForItsPicture() {
        var start = MpvPlaybackStart()
        start.loadRequested()
        _ = start.playbackRestarted(loadPending: false)
        _ = start.pausedForCacheChanged(true)

        expect(start.seekStarted(), nil, "a seek during a stall keeps the loading")
        expect(start.pausedForCacheChanged(false), nil, "the stall the seek ended leaves the seek's loading")
        expect(start.playbackRestarted(loadPending: false).loading, false, "the seek's restart ends the loading")
        expect(start.pausedForCacheChanged(true), true, "a stall after it reads as loading")
        expect(start.pausedForCacheChanged(false), false, "and its end ends the loading")
    }

    /// An in-place swap (Auto quality, a track or subtitle change): the new
    /// stream opens from the beginning, and until mpv starts its file the
    /// events still come from the file it replaces.
    static func swappedStreamWaitsForItsOwnStart() {
        var start = MpvPlaybackStart()
        start.loadRequested()
        _ = start.playbackRestarted(loadPending: false)

        start.loadRequested()
        expect(start.isLoading, true, "a stream swapped in reads as loading")
        expect(start.pausedForCacheChanged(false), nil, "a cache \"no\" of the replaced file leaves the new load's loading")
        let replaced = start.playbackRestarted(loadPending: true)
        expect(replaced.startsPlayback, false, "a seek ending in the replaced file does not start the new one")
        expect(replaced.loading, nil, "a seek ending in the replaced file leaves the new load's loading")
        expect(start.timePosChanged(0), nil, "time-pos 0 of the new file's open is not a position")

        let own = start.playbackRestarted(loadPending: false)
        expect(own.startsPlayback, true, "the new stream starts at its own first restart")
        expect(own.loading, false, "the new stream's first restart ends its loading")
    }

    static func failedLoadEndsTheLoading() {
        var start = MpvPlaybackStart()
        start.loadRequested()
        start.loadFailed()
        expect(start.isLoading, false, "a failed load no longer reads as loading")
        expect(start.pausedForCacheChanged(false), nil, "nothing of a failed load reports a loading")
    }
}
