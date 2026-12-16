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
        // inactive scene (a transition, Control Center) keeps waiting for the
        // activation.
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: .foregroundActive),
               true, "the player on screen")
        expect(LayerVisibility.isVisible(pictureInPicture: .off, pictureInPictureScene: nil, layerScene: .foregroundInactive),
               false, "the player's scene not active yet")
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

        print("DisplayLayerRecoveryTests passed")
    }
}
