import Foundation

/// Whether the current load has started playing, and whether the player reads
/// as loading.
///
/// mpv opens a file in steps: START_FILE as it begins, FILE_LOADED once the
/// demuxer is open, and PLAYBACK_RESTART once the start seek has landed and the
/// first frame is decoded, which is where the picture shows and the clock
/// starts. On a slow server the restart comes many seconds after FILE_LOADED.
/// Until then the load is still opening, as AVPlayer is while it waits to play:
/// it reads as loading, `time-pos` is not a position (0 before the start seek,
/// then the seek's target) and `paused-for-cache` says nothing, as mpv does not
/// pause for its cache before that restart.
///
/// The renderer passes each of those events here and applies the answer: the
/// loading to report, nil when it does not change, or the position to follow.
/// Read and written on the renderer's mpv queue.
struct MpvPlaybackStart {
    /// The current load's file has played since it started.
    private(set) var hasStarted = false
    /// From load() until the load's first playback restart, then during a
    /// seek and while mpv waits for its cache.
    private(set) var isLoading = false

    /// A load was asked for: its file opens from the beginning.
    mutating func loadRequested() {
        hasStarted = false
        isLoading = true
    }

    /// The load failed: nothing will play.
    mutating func loadFailed() {
        isLoading = false
    }

    /// MPV_EVENT_FILE_LOADED: the demuxer is open, but the first frame can wait
    /// seconds more for the server. Ended here, the loading ran the clock over
    /// an empty screen and Auto quality took the rest of the open for a stall.
    func fileLoaded() -> Bool? {
        nil
    }

    /// MPV_EVENT_SEEK: loading until the seek's playback restart.
    mutating func seekStarted() -> Bool? {
        setLoading(true)
    }

    /// MPV_EVENT_PLAYBACK_RESTART, `loadPending` while mpv has not started the
    /// latest load's file: the restart then ends a seek in the file being
    /// replaced, and the new load goes on opening. `startsPlayback` is true for
    /// the restart that starts the current load's playback, where the renderer
    /// reports mpv's position; false for one that ends a later seek.
    mutating func playbackRestarted(loadPending: Bool) -> (startsPlayback: Bool, loading: Bool?) {
        let startsPlayback = !loadPending && !hasStarted
        if startsPlayback {
            hasStarted = true
        }
        return (startsPlayback, hasStarted ? setLoading(false) : nil)
    }

    /// `paused-for-cache`: a stall of a load that plays. Before that, a "no",
    /// or one from the file being replaced, would end the opening's loading.
    mutating func pausedForCacheChanged(_ paused: Bool) -> Bool? {
        guard hasStarted else { return nil }
        return setLoading(paused)
    }

    /// `time-pos`: the position to follow, nil until the load plays. The
    /// renderer keeps the start load() seeded, or a seek asked for meanwhile.
    func timePosChanged(_ value: Double) -> Double? {
        hasStarted ? value : nil
    }

    private mutating func setLoading(_ loading: Bool) -> Bool? {
        guard loading != isLoading else { return nil }
        isLoading = loading
        return loading
    }
}
