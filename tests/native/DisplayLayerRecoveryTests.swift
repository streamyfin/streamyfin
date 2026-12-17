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
    /// the layer shows a new one.
    static func lastFrameCoverCases() {
        // Stand-ins for the layer's pixel buffers: only their identity matters.
        final class Frame {}
        let a = Frame(), b = Frame(), c = Frame()
        func id(_ f: Frame) -> ObjectIdentifier { ObjectIdentifier(f) }
        // Captured while the picture is on screen, never while picture in
        // picture has the layer or is about to.
        var cover = LastFrameCover()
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

        // Kept while the same frame shows; removed by a new one.
        expect(cover.visibleAgain(now: 10), false, "a shown cover is not dropped on the return")
        expect(cover.tick(frame: nil, now: 10.5) == nil, true, "kept while the same frame shows")
        expect(cover.isShown, true, "cover still up")
        expect(cover.tick(frame: id(a), now: 11) == nil, true, "one new frame is not frames flowing")
        expect(cover.isShown, true, "cover still up after one new frame")
        expect(cover.tick(frame: id(b), now: 11.03) == .newFrame, true, "removed at the second distinct new frame")
        expect(cover.newFrameCount == 2, true, "two new frames seen")
        expect(cover.firstNewFrameAt == 11, true, "time of the first new frame")
        expect(cover.isShown, false, "cover gone")
        expect(cover.tick(frame: id(c), now: 12) == nil, true, "nothing to remove twice")

        // One new frame that then stays (a paused redraw, a stale artifact): the cover stays until the backstop.
        cover = LastFrameCover()
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        _ = cover.visibleAgain(now: 20)
        expect(cover.tick(frame: id(a), now: 20.1) == nil, true, "one new frame")
        for step in 2...20 { expect(cover.tick(frame: id(a), now: 20 + Double(step) * 0.1) == nil, true, "the same frame again keeps the cover") }
        expect(cover.tick(frame: id(a), now: 20 + LastFrameCover.backstop) == .backstop, true, "a frame that stays is removed by the backstop")

        // nil between two frames is no change and no reset: the second distinct frame still counts.
        cover = LastFrameCover()
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        _ = cover.visibleAgain(now: 30)
        expect(cover.tick(frame: nil, now: 30.01) == nil, true, "nil is not a frame")
        expect(cover.tick(frame: id(a), now: 30.02) == nil, true, "first new frame")
        expect(cover.tick(frame: nil, now: 30.03) == nil, true, "nil between frames is not a change")
        expect(cover.tick(frame: nil, now: 30.04) == nil, true, "nil twice is not a change")
        expect(cover.tick(frame: id(b), now: 30.05) == .newFrame, true, "the frame after a nil counts as the second")
        // nil alone never removes.
        cover = LastFrameCover()
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        _ = cover.visibleAgain(now: 40)
        for step in 1...10 { expect(cover.tick(frame: nil, now: 40 + Double(step) * 0.1) == nil, true, "nil never removes") }
        // The renderer passes nil for the kept frame and the baseline, so one reappearing counts for nothing.
        expect(cover.tick(frame: id(a), now: 41.1) == nil, true, "a lone new frame after nils")
        expect(cover.tick(frame: nil, now: 41.2) == nil, true, "the kept or baseline frame reappearing is nil")
        expect(cover.isShown, true, "cover still up")

        // Backstop: a layer that never shows a new frame must not keep the old one forever.
        cover = LastFrameCover()
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        _ = cover.visibleAgain(now: 100)
        _ = cover.visibleAgain(now: 101)  // a second activation does not restart the wait
        expect(cover.tick(frame: nil, now: 100 + LastFrameCover.backstop - 0.1) == nil, true, "kept just before the backstop")
        expect(cover.tick(frame: nil, now: 100 + LastFrameCover.backstop) == .backstop, true, "removed at the backstop")

        // Still away: the wait has not begun, a tick removes nothing.
        cover = LastFrameCover()
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        expect(cover.tick(frame: id(a), now: 50) == nil, true, "a frame shown while hidden does not remove the cover")
        _ = cover.visibleAgain(now: 60)
        expect(cover.show(pictureInPicture: .off, visible: false, hasFrame: true), false, "hidden again while waiting keeps the same cover")
        expect(cover.tick(frame: id(b), now: 61) == nil, true, "hidden again: the wait restarts")

        // A deactivation that ended with no backgrounding: the kept frame goes.
        cover = LastFrameCover()
        expect(cover.visibleAgain(now: 1), true, "back with no cover shown: drop the kept frame")

        // Picture in picture owns the layer: no cover then.
        expect(cover.show(pictureInPicture: .starting, visible: false, hasFrame: true), false, "no cover while picture in picture starts")
        expect(cover.show(pictureInPicture: .active, visible: false, hasFrame: true), false, "no cover while picture in picture is up")

        // A load or a stop removes it.
        _ = cover.show(pictureInPicture: .off, visible: false, hasFrame: true)
        cover.clear()
        expect(cover.isShown, false, "a load or stop removes the cover")
        expect(cover.tick(frame: id(a), now: 5) == nil, true, "nothing left to remove")
    }
}
