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
/// in the foreground, active or inactive. An inactive scene is still on screen
/// (Notification Center or Control Center sliding over it, the app switcher),
/// and iOS allows hardware decoding and the display layer there; waiting for
/// the activation, which comes about 0.4 s after the slide ends, only delayed
/// the picture. Only the background takes the layer away. While picture in picture is up that is the picture in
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
            // Inactive counts: see above. The video track still goes off only
            // from the background notifications (layerMayBeHidden).
            return layerScene == .foregroundActive || layerScene == .foregroundInactive
        }
    }
}

/// The last frame the display layer showed, kept on screen while the layer
/// shows nothing: from the app's scene going away until the layer shows a live
/// frame again. A full Notification Center pull on iOS 27 sends the scene to the
/// background, the renderer turns the video track off, and the emptied layer
/// shows its black backdrop; on the way back the decoder is rebuilt, so the
/// picture returns after a gap. Decoding on does not help: iOS invalidates the
/// VideoToolbox session within about a second of the background.
///
/// The cover goes when the layer is ready for display (AVSampleBufferDisplayLayer
/// isReadyForDisplay): it turns false as the track goes off and true with the
/// first frame the layer has ready, as WebKit takes it. Frame identity cannot
/// tell a new frame: displayedPixelBuffer() returns a new object on every call
/// and cycles through a small pool of surfaces.
///
/// Decisions only; the renderer owns the frame, the layer, the notification and
/// the backstop timer. Main thread.
struct LastFrameCover: Equatable {
    /// How long the cover may stay after the layer can be seen again: 10 s. Only
    /// a guard against the ready signal never coming: a layer iOS keeps
    /// interrupted never becomes ready, and the old frame must not stay on top
    /// of a picture that moves. The first frame of a 4K 60 fps stream took over
    /// 3 s, and lifting the cover earlier showed black.
    static let backstop: TimeInterval = 10

    enum Removal: Equatable {
        case readyForDisplay
        /// The layer was ready when it could be seen again: the track had stayed
        /// on and nothing failed, so it still shows a valid frame.
        case layerStillShows
        case backstop
    }

    enum VisibleAgain: Equatable {
        /// No cover is up: drop the kept frame.
        case noCover
        /// The cover is up and the layer is not ready: wait for the notification,
        /// with a backstop for this numbered wait.
        case wait(Int)
        /// A wait is already running: it and its backstop go on.
        case keepWaiting
        case lift(Removal)
    }

    /// mpv took demuxer-keep-unselected-video (UnseenVideo). Without it the
    /// track never goes off, and nothing covers the layer.
    let keepsDeselectedVideo: Bool
    private(set) var isShown = false
    /// The number of the wait running since the layer could be seen again with
    /// the cover up; ready notifications and that wait's backstop count.
    private var currentWait: Int?
    private var waitCount = 0

    init(keepsDeselectedVideo: Bool) {
        self.keepsDeselectedVideo = keepsDeselectedVideo
    }

    /// The scene is about to deactivate: keep what the layer shows? Not while
    /// picture in picture has the layer or is about to, and not over a cover
    /// that is up (the layer shows no real frame then).
    func shouldCapture(pictureInPicture: LayerVisibility.PictureInPicture, visible: Bool) -> Bool {
        keepsDeselectedVideo && pictureInPicture == .off && visible && !isShown
    }

    /// Nothing can show the picture: put the cover up. `hasFrame`: a frame was kept.
    mutating func show(pictureInPicture: LayerVisibility.PictureInPicture, visible: Bool, hasFrame: Bool) -> Bool {
        guard keepsDeselectedVideo, pictureInPicture == .off, !visible else { return false }
        if isShown {
            // Hidden again before the layer was ready: wait from the next return.
            currentWait = nil
            return false
        }
        guard hasFrame else { return false }
        isShown = true
        return true
    }

    /// The layer can be seen. `readyForDisplay`: the layer's own flag now.
    mutating func visibleAgain(readyForDisplay: Bool) -> VisibleAgain {
        guard isShown else { return .noCover }
        if readyForDisplay {
            clear()
            return .lift(.layerStillShows)
        }
        if currentWait != nil { return .keepWaiting }
        waitCount += 1
        currentWait = waitCount
        return .wait(waitCount)
    }

    /// The layer's isReadyForDisplay changed. Only a true value after the layer
    /// could be seen again lifts the cover.
    mutating func readyForDisplayChanged(_ ready: Bool) -> Removal? {
        guard isShown, currentWait != nil, ready else { return nil }
        clear()
        return .readyForDisplay
    }

    /// `backstop` seconds passed since `visibleAgain` answered `.wait(wait)`;
    /// the backstop of an earlier wait does nothing.
    mutating func backstopElapsed(wait: Int) -> Removal? {
        guard isShown, currentWait == wait else { return nil }
        clear()
        return .backstop
    }

    /// A load, a stop or picture in picture starting.
    mutating func clear() {
        isShown = false
        currentWait = nil
    }
}
