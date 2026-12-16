import Foundation

/// iOS fails the player's AVSampleBufferDisplayLayer when it takes the app's
/// video resources away (background, picture in picture included): status
/// failed, AVErrorOperationInterrupted, requiresFlushToResumeDecoding. Until
/// the layer is flushed it shows none of the frames mpv keeps sending, so the
/// picture froze while the sound and the clock went on, and only a seek (mpv's
/// VO flushes on seek) brought it back. The renderer used to reset mpv's
/// decoder instead, which cleared the layer only when the switch changed the
/// frame format. These cases pin which failures are flushed and when.
@main
enum DisplayLayerRecoveryTests {
    static func expect(_ actual: DisplayLayerRecovery, _ expected: DisplayLayerRecovery, _ label: String) {
        precondition(actual == expected, "\(label): got \(actual), expected \(expected)")
    }

    static func main() {
        expect(DisplayLayerRecovery.action(failed: false, requiresFlush: false, visible: true),
               .none, "a rendering layer")

        // The reported freeze: interrupted in the background, then on screen
        // again (the layer's scene active, or the picture in picture window,
        // where the layer failed too on a device).
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: true),
               .flush, "an interrupted layer on screen is flushed, not handed to a decoder reset")
        // Nothing shows the video: the next frame would fail the layer again.
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: true, visible: false),
               .flushWhenVisible, "an interrupted layer in the background waits for the screen")
        expect(DisplayLayerRecovery.action(failed: false, requiresFlush: true, visible: true),
               .flush, "a layer asking for a flush gets one, whatever its status says")

        // A failure no flush clears: the layer refuses the frames themselves
        // (a format it cannot show), so the decoder is reset, and the last reset
        // of a run tries a software decoder's frames.
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: false, visible: true),
               .resetDecoder, "a failure without a flush request")
        expect(DisplayLayerRecovery.action(failed: true, requiresFlush: false, visible: false),
               .resetDecoder, "a failure without a flush request, off screen")

        // After a wake, mpv may already have moved the decoder to software. The
        // wake retry waits while the layer is failed: a flushed or healthy layer
        // lets it go ahead, a layer still waiting for the screen does not, and a
        // decoder reset is the retry itself.
        precondition(DisplayLayerRecovery.flush.leavesLayerClear, "a flushed layer lets a waiting wake retry go ahead")
        precondition(DisplayLayerRecovery.none.leavesLayerClear, "a healthy layer lets a waiting wake retry go ahead")
        precondition(!DisplayLayerRecovery.flushWhenVisible.leavesLayerClear, "a layer still off screen holds the wake retry")
        precondition(!DisplayLayerRecovery.resetDecoder.leavesLayerClear, "a decoder reset is the wake's attempt")

        print("DisplayLayerRecoveryTests passed")
    }
}
