/// iOS fails the player's AVSampleBufferDisplayLayer when it takes the app's
/// video resources away (background, picture in picture included): status
/// failed, AVErrorOperationInterrupted, requiresFlushToResumeDecoding. Until
/// the layer is flushed it shows none of the frames mpv keeps sending, so the
/// picture froze while the sound and the clock went on, and only a seek (mpv's
/// VO flushes on seek) brought it back. The renderer used to reset mpv's
/// decoder instead, which cleared the layer only when the switch changed the
/// frame format. These cases pin which failures are flushed and when, and what
/// counts as the layer being seen.
@main
enum DisplayLayerRecoveryTests {
    static func expect(_ actual: DisplayLayerRecovery, _ expected: DisplayLayerRecovery, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func expect(_ actual: Bool, _ expected: Bool, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        expect(DisplayLayerRecovery.action(failed: false, requiresFlush: false, visible: true, paused: false),
               .none, "a rendering layer")

        // The reported freeze: interrupted in the background, then on screen
        // again (the layer's scene active, or the picture in picture window,
        // where the layer failed too on a device).
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: true, paused: false),
               .flush, "an interrupted layer on screen is flushed, not handed to a decoder reset")
        // Nothing shows the video: the next frame would fail the layer again.
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: false, paused: false),
               .flushWhenVisible, "an interrupted layer in the background waits for the screen")
        expect(DisplayLayerRecovery.action(failed: false, requiresFlush: true, visible: true, paused: false),
               .flush, "a layer asking for a flush gets one, whatever its status says")

        // Paused, mpv sends no frame until play: the flushed layer stayed black
        // until the user pressed play (leaving the player paused and coming back).
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: true, paused: true),
               .flushAndRedraw, "a layer flushed while paused gets the paused frame drawn again")
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: false, paused: true),
               .flushWhenVisible, "paused or not, an interrupted layer nothing shows waits for the screen")

        // A failure no flush clears: the layer refuses the frames themselves
        // (a format it cannot show), so the decoder is reset, and the last reset
        // of a run tries a software decoder's frames.
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: false, visible: true, paused: false),
               .resetDecoder, "a failure without a flush request")
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: false, visible: false, paused: false),
               .resetDecoder, "a failure without a flush request, off screen")
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: false, visible: true, paused: true),
               .resetDecoder, "a failure without a flush request, paused")

        // The layer's own scene decides while picture in picture is off. An
        // inactive scene (Notification Center or Control Center sliding over it,
        // the app switcher) is on screen and counts as visible; only the
        // background does not.
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: .foregroundActive),
               true, "the player on screen")
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: .foregroundInactive),
               true, "the player's scene inactive but on screen")
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: .background),
               false, "the app in the background")
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: nil),
               false, "a player view in no window")

        // An automatic start begins while the app leaves: the window needs the
        // video before the app's scene reads background.
        expect(LayerVisibility.isVisible(pictureInPicture: .starting, pictureInPictureScene: nil, layerScene: .background),
               true, "picture in picture starting")

        // The picture in picture window has its own scene, never listed in
        // connectedScenes but named by its notifications. It goes to the
        // background when the phone locks: nothing shows the video then.
        expect(LayerVisibility.isVisible(pictureInPicture: .active, pictureInPictureScene: .background, layerScene: .background),
               false, "picture in picture with the phone locked")
        expect(LayerVisibility.isVisible(pictureInPicture: .active, pictureInPictureScene: .foregroundInactive, layerScene: .background),
               true, "picture in picture back from a lock, its scene still inactive")
        expect(LayerVisibility.isVisible(pictureInPicture: .active, pictureInPictureScene: .foregroundActive, layerScene: .background),
               true, "picture in picture over the home screen")
        expect(LayerVisibility.isVisible(pictureInPicture: .active, pictureInPictureScene: nil, layerScene: .background),
               true, "picture in picture whose scene no notification has named yet")

        lastFrameCoverCases()
        print("DisplayLayerRecoveryTests passed")
    }

    /// Notification Center on iOS 27 sends the scene to the background, where
    /// the video track goes off and the layer empties onto its black backdrop.
    /// The cover keeps the last frame up from the scene's deactivation until
    /// the layer is ready for display again.
    static func lastFrameCoverCases() {
        func shownCover() -> LastFrameCover {
            var cover = LastFrameCover(keepsDeselectedVideo: true)
            _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
            return cover
        }
        // Captured while the picture is on screen, never while picture in
        // picture has the layer or is about to.
        var cover = LastFrameCover(keepsDeselectedVideo: true)
        expect(cover.shouldCapture(pictureInPicture: .off, visible: true), true, "capture while the picture is on screen")
        expect(cover.shouldCapture(pictureInPicture: .off, visible: false), false, "nothing to capture when the layer shows nothing")
        expect(cover.shouldCapture(pictureInPicture: .starting, visible: true), false, "no capture while picture in picture starts")
        expect(cover.shouldCapture(pictureInPicture: .active, visible: true), false, "no capture while picture in picture is up")

        // No kept frame, no cover.
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: false), false, "no cover without a kept frame")
        expect(cover.isShown, false, "still no cover")
        // Hidden with a frame: shown once, not again for the second notification (app and scene both).
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), true, "cover shown when hidden with a kept frame")
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), false, "a second notification adds nothing")
        expect(cover.shouldCapture(pictureInPicture: .off, visible: true), false, "the kept frame is not replaced while the cover is up")

        // An mpv that refuses demuxer-keep-unselected-video never turns the track
        // off: the layer is left as it was before the cover existed.
        cover = LastFrameCover(keepsDeselectedVideo: false)
        expect(cover.shouldCapture(pictureInPicture: .off, visible: true), false, "no capture when the track always stays on")
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), false, "no cover when the track always stays on")
        expect(cover.isShown, false, "the layer stays uncovered")

        // Not captured or shown while picture in picture starts or is up.
        cover = LastFrameCover(keepsDeselectedVideo: true)
        expect(cover.show(pictureInPicture: .starting, visible: false, hasFrame: true), false, "no cover while picture in picture starts")
        expect(cover.show(pictureInPicture: .active, visible: false, hasFrame: true), false, "no cover while picture in picture is up")
        expect(cover.isShown, false, "picture in picture owns the layer")

        // Visible again with the layer ready: lifted at once.
        cover = shownCover()
        expect(cover.visibleAgain(readyForDisplay: true) == .lift(.layerStillShows), true, "ready at the return lifts at once")
        expect(cover.isShown, false, "cover gone")

        // Visible again, not ready: waits; a false notification does nothing; a true one lifts.
        cover = shownCover()
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(1), true, "not ready at the return waits")
        expect(cover.isShown, true, "cover up while waiting")
        expect(cover.readyForDisplayChanged(false) == nil, true, "a false notification does nothing")
        expect(cover.isShown, true, "cover still up after false")
        expect(cover.readyForDisplayChanged(true) == .readyForDisplay, true, "ready lifts the cover")
        expect(cover.isShown, false, "cover gone after ready")
        expect(cover.readyForDisplayChanged(true) == nil, true, "nothing to lift twice")
        expect(cover.backstopElapsed(wait: 1) == nil, true, "the backstop after the lift does nothing")

        // A notification before the picture can be seen again does nothing.
        cover = shownCover()
        expect(cover.readyForDisplayChanged(true) == nil, true, "ready while still hidden does nothing")
        expect(cover.isShown, true, "cover still up while hidden")
        expect(cover.backstopElapsed(wait: 1) == nil, true, "no backstop while still hidden")
        // Hidden again while waiting: the wait starts over from the next return.
        _ = cover.visibleAgain(readyForDisplay: false)
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), false, "hidden again keeps the same cover")
        expect(cover.readyForDisplayChanged(true) == nil, true, "ready after hiding again does nothing until the next return")
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(2), true, "back again waits for its own wait")
        expect(cover.readyForDisplayChanged(true) == .readyForDisplay, true, "then ready lifts")

        // Backstop: a layer that never becomes ready must not keep the old frame forever.
        expect(LastFrameCover.backstop == 10, true, "the backstop is 10 s")
        cover = shownCover()
        _ = cover.visibleAgain(readyForDisplay: false)
        expect(cover.backstopElapsed(wait: 1) == .backstop, true, "removed at the backstop")
        expect(cover.isShown, false, "cover gone after the backstop")

        // A second visible notification during a wait keeps that wait and its backstop.
        cover = shownCover()
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(1), true, "the first return starts wait 1")
        expect(cover.visibleAgain(readyForDisplay: false) == .keepWaiting, true, "a second return does not restart the wait")
        expect(cover.backstopElapsed(wait: 1) == .backstop, true, "wait 1's backstop still lifts")

        // Hide, return, hide again, return: the backstop of the earlier wait does nothing.
        cover = shownCover()
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(1), true, "return starts wait 1")
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), false, "hidden again keeps the cover")
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(2), true, "return starts wait 2")
        expect(cover.backstopElapsed(wait: 1) == nil, true, "wait 1's backstop does nothing in wait 2")
        expect(cover.isShown, true, "cover still up for wait 2")
        expect(cover.backstopElapsed(wait: 2) == .backstop, true, "wait 2's own backstop lifts")

        // The earlier backstop arriving while hidden does nothing; the next return gets its own.
        cover = shownCover()
        _ = cover.visibleAgain(readyForDisplay: false)
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        expect(cover.backstopElapsed(wait: 1) == nil, true, "wait 1's backstop while hidden does nothing")
        expect(cover.isShown, true, "cover still up while hidden")
        expect(cover.visibleAgain(readyForDisplay: false) == .wait(2), true, "the next return starts its own wait")
        expect(cover.backstopElapsed(wait: 2) == .backstop, true, "and its backstop lifts")

        // No cover: the kept frame goes.
        cover = LastFrameCover(keepsDeselectedVideo: true)
        expect(cover.visibleAgain(readyForDisplay: false) == .noCover, true, "back with no cover shown: drop the kept frame")
        expect(cover.visibleAgain(readyForDisplay: true) == .noCover, true, "ready with no cover shown: drop the kept frame")
        expect(cover.readyForDisplayChanged(true) == nil, true, "no cover, nothing to lift")

        // A load or a stop removes it, and the wait with it.
        cover = shownCover()
        _ = cover.visibleAgain(readyForDisplay: false)
        cover.clear()
        expect(cover.isShown, false, "a load or stop removes the cover")
        expect(cover.readyForDisplayChanged(true) == nil, true, "nothing left to lift")
        expect(cover.backstopElapsed(wait: 1) == nil, true, "no backstop left")
    }
}
