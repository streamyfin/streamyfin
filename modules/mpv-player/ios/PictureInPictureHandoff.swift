import Foundation

/// When the video is handed back from picture in picture to the app's own layer.
///
/// While PiP is up, AVKit takes the video out of the display layer and puts its
/// placeholder in. On a restore it hands the video back late and fades it in over
/// the layer's black background, so the layer shows the placeholder, then black, then
/// a fade. WebKit covers that by showing a snapshot of the frame in the layer's
/// container and moving the video layer out of the way; the engine does the same, and
/// this type decides when, from the two times AVKit reports.
///
/// The PiP window flies back over the video's place in about 0.27 s and is gone about
/// 0.48 s after will stop (did stop follows at about 0.53 s). The frame takes the place
/// only once the window covers it: earlier, the picture showed twice.
struct PictureInPictureHandoff {
    enum Phase: Equatable {
        /// AVKit's placeholder is still in the layer, and stays.
        case waiting
        /// The display layer is aside and the container shows the frame on display.
        case frameShown
        /// The video is back and AVKit's fade-in is over: the layer shows again, the
        /// frame stays one more moment.
        case layerBack
        /// Back to the layer alone.
        case finished

        /// Whether the display layer stays out of sight in this phase.
        var keepsLayerAside: Bool { self == .frameShown }
    }

    /// After will stop, when the frame takes the place (at did stop if that comes first).
    static let stepAsideDelay: Double = 0.35
    /// After did stop, when the display layer shows again. AVKit's fade-in is over by then.
    static let layerReturnDelay: Double = 0.3
    /// After did stop, when the frame is removed.
    static let frameRemovalDelay: Double = 0.5
    /// After the frame took the place, when it goes even if did stop never came.
    static let backstop: Double = 5

    private let willStopAt: Double
    private var didStopAt: Double?

    init(willStopAt: Double) {
        self.willStopAt = willStopAt
    }

    mutating func didStop(at time: Double) {
        if didStopAt == nil { didStopAt = time }
    }

    func phase(at time: Double) -> Phase {
        let start = frameStart
        if time < start { return .waiting }
        if time >= start + Self.backstop { return .finished }
        guard let didStopAt else { return .frameShown }
        if time >= didStopAt + Self.frameRemovalDelay { return .finished }
        if time >= didStopAt + Self.layerReturnDelay { return .layerBack }
        return .frameShown
    }

    private var frameStart: Double {
        let timed = willStopAt + Self.stepAsideDelay
        guard let didStopAt else { return timed }
        return min(timed, didStopAt)
    }
}
