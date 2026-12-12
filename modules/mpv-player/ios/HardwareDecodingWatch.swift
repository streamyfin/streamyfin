import Foundation

/// When to ask mpv for hardware decoding again. Main thread.
///
/// iOS invalidates the VideoToolbox session of an app it takes off the screen
/// (`invalid session, -12903`): a fact about the app's visibility, which mpv
/// records as a fact about the stream, moving the file to software decoding for
/// good. It happens in the background, and also just after the return: FFmpeg
/// restarts the session in the middle of a group of pictures, and the frames
/// that miss their references (-17694) until the next key frame reach mpv's
/// fallback threshold on their own. So a loss counts as the screen's doing when
/// nothing showed the layer at that moment, or the layer has been away since
/// hardware decoding last started. A loss on screen with no trip away is the
/// stream's, and a file that never decoded in hardware (AV1) has nothing to
/// restore, so neither re-seeks on every return to the app.
struct HardwareDecodingWatch {
    private var hardware = false
    private var hiddenWhileHardware = false
    private var lostOffScreen = false

    mutating func fileStarted() {
        self = HardwareDecodingWatch()
    }

    /// The layer may have left the screen (the app or a scene resigns active).
    /// Counted even while picture in picture shows the layer: a lock during
    /// picture in picture also invalidates the VideoToolbox session, the app,
    /// already in the background, hears nothing of it, and the fallback can come
    /// while picture in picture is still on screen. A stream failure taken for
    /// one of these costs a single restore, since the restore spends the trip.
    mutating func layerHidden() {
        if hardware { hiddenWhileHardware = true }
    }

    /// The renderer switches decoders itself (the restore, a layer failure's
    /// decoder reset): the "no" that follows is not a loss. A switch that ends
    /// on software (the last decoder reset) leaves nothing to restore.
    mutating func decoderSwitchedOnPurpose(toHardware: Bool) {
        if !toHardware { hardware = false }
        hiddenWhileHardware = false
        lostOffScreen = false
    }

    /// mpv's `hwdec-current` changed. True: ask for hardware decoding now.
    mutating func decoderChanged(hardware nowHardware: Bool, visible: Bool) -> Bool {
        let wasHardware = hardware
        hardware = nowHardware
        if nowHardware {
            hiddenWhileHardware = !visible
            lostOffScreen = false
            return false
        }
        guard wasHardware, hiddenWhileHardware || !visible else { return false }
        hiddenWhileHardware = false
        lostOffScreen = true
        return visible ? restore() : false
    }

    /// The layer can be seen again. True: ask for hardware decoding now.
    mutating func layerVisible() -> Bool {
        lostOffScreen ? restore() : false
    }

    private mutating func restore() -> Bool {
        lostOffScreen = false
        return true
    }
}
