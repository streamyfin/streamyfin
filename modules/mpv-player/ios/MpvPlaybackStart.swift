import Foundation

/// Whether the file of the current load has started playing.
///
/// mpv opens a file in steps: START_FILE as it begins, FILE_LOADED once the
/// demuxer is open, and PLAYBACK_RESTART once the start seek has landed and the
/// first frame is decoded, which is where the picture shows and the clock
/// starts. On a slow server the restart comes many seconds after FILE_LOADED.
/// Until then the load is still opening, as AVPlayer is while it waits to play:
/// it reads as loading, `time-pos` is not a position (0 before the start seek,
/// then the seek's target) and `paused-for-cache` says nothing, as mpv does not
/// pause for its cache before that restart. Read and written on the renderer's
/// mpv queue.
struct MpvPlaybackStart {
    /// The current load's file has played since it started.
    private(set) var hasStarted = false

    /// A load was asked for: its file opens from the beginning.
    mutating func loadRequested() {
        hasStarted = false
    }

    /// An MPV_EVENT_PLAYBACK_RESTART, `loadPending` while mpv has not started
    /// the latest load's file: it then ends a seek in the file being replaced.
    /// True for the restart that starts the current load's playback; false for
    /// one that ends a later seek.
    mutating func playbackRestarted(loadPending: Bool) -> Bool {
        guard !loadPending, !hasStarted else { return false }
        hasStarted = true
        return true
    }
}
