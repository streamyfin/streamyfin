import Foundation

/// Tells the end of a file mpv gave up on from the ends that are not failures.
///
/// mpv ends a file it could not open (401, 404, server gone) with an error, and
/// the renderer only listened for the end of file: the player kept its spinner
/// with no error. Mirror of `MpvLoadGenerations.onIdle` on Android, where
/// libmpv 1.0 passes no END_FILE reason.
enum MpvLoadFailure {
    /// Shown under the player's own "Playback error" title, as on Android.
    static let message = "mpv could not load the media"

    /// Whether an end of file, `endedWithError` when mpv gave MPV_END_FILE_REASON_ERROR,
    /// gave up on the file the latest load asked for: that load's file started
    /// (`activeGeneration` caught up with `latestGeneration`) and no newer load was
    /// asked since. Generation 0 is no load, as before the first one and after a teardown.
    static func isFailure(endedWithError: Bool, activeGeneration: UInt, latestGeneration: UInt) -> Bool {
        endedWithError && latestGeneration != 0 && activeGeneration == latestGeneration
    }
}
