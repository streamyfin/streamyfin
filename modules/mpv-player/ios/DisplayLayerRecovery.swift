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
    /// Paused: mpv sends no frame until playback goes on, so the flushed layer
    /// stays black until play. Flushed, and the next time the layer can be seen
    /// mpv draws the paused frame again where it can (UnseenVideo).
    case flushAndRedraw
    /// Interrupted while nothing shows the video: the next frame would fail the
    /// layer again. Flushed once the layer can be seen: an activation, picture in
    /// picture starting, or the player view joining a window.
    case flushWhenVisible
    /// A failure no flush clears keeps the earlier recovery: a decoder reset,
    /// within `DecoderResetBudget`, whose last reset of a run stays on software
    /// decoding (written for AV1 on an Apple TV, which has no hardware decoder
    /// for it).
    case resetDecoder

    /// `visible`: see `LayerVisibility`. `paused`: playback is paused.
    static func action(failed: Bool, requiresFlush: Bool, visible: Bool, paused: Bool) -> DisplayLayerRecovery {
        if requiresFlush {
            guard visible else { return .flushWhenVisible }
            return paused ? .flushAndRedraw : .flush
        }
        return failed ? .resetDecoder : .none
    }
}

/// Whether anything can show the display layer: the scene that displays it is
/// in the foreground. While picture in picture is up that is the picture in
/// picture window's own scene, which goes to the background when the phone
/// locks (the window is hidden then). Otherwise it is the window scene holding
/// the layer, asked rather than the app: a scene on an external display stays
/// active while the phone is locked.
enum LayerVisibility {
    enum SceneState {
        case foregroundActive
        case foregroundInactive
        case background
    }

    enum PictureInPicture {
        case off
        /// From AVKit's will start until it has started or failed to.
        case starting
        case active
    }

    /// `pictureInPictureScene`: nil until one of that scene's notifications
    /// named it. `layerScene`: nil while the layer is in no window.
    static func isVisible(
        pictureInPicture: PictureInPicture,
        pictureInPictureScene: SceneState?,
        layerScene: SceneState?
    ) -> Bool {
        switch pictureInPicture {
        case .starting:
            // An automatic start begins before the app's scene reaches the
            // background, and the window needs the video.
            return true
        case .active:
            // The window shows the video while its scene is inactive too, as
            // it may stay after a lock. Its scene unknown, it is taken as shown.
            guard let pictureInPictureScene else { return true }
            return pictureInPictureScene != .background
        case .off:
            return layerScene == .foregroundActive
        }
    }
}
