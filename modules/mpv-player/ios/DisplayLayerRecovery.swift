import Foundation

/// What the renderer does when the display layer reports a failure.
///
/// iOS fails the layer when it takes the app's video resources away: the app
/// leaves the screen, and on a device picture in picture too. The layer then
/// reports AVErrorOperationInterrupted with requiresFlushToResumeDecoding, and
/// shows none of the frames mpv keeps sending until it is flushed (Apple's
/// documented recovery; VLC and WebKit flush there). mpv's frames are already
/// decoded, so the next one shows right after the flush.
enum DisplayLayerRecovery: Equatable {
    case none
    case flush
    /// Interrupted while nothing shows the video: the next frame would fail the
    /// layer again. Flushed once the layer can be seen: an activation, picture in
    /// picture starting, or the player view joining a window.
    case flushWhenVisible
    /// A failure no flush clears keeps the earlier recovery: a decoder reset,
    /// within `DecoderResetBudget`, whose last reset of a run stays on software
    /// decoding (written for AV1 on an Apple TV, which has no hardware decoder
    /// for it).
    case resetDecoder

    /// The layer shows frames again after this action, so a VideoToolbox wake
    /// retry that waited on the failed layer may go ahead. A decoder reset is
    /// a recovery of the decoder too, and counts as the wake's attempt
    /// (`VideoToolboxRecovery.displayResetStarted`).
    var leavesLayerClear: Bool {
        self == .none || self == .flush
    }

    /// `visible`: the window scene holding the layer is in the foreground and
    /// active, or picture in picture shows the video.
    static func action(failed: Bool, requiresFlush: Bool, visible: Bool) -> DisplayLayerRecovery {
        if requiresFlush { return visible ? .flush : .flushWhenVisible }
        return failed ? .resetDecoder : .none
    }
}
