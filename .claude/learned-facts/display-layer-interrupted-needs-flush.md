# Leaving the Screen Breaks the Display Layer

**Date**: 2026-12-12
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift`, `modules/mpv-player/ios/DisplayLayerRecovery.swift`, `tests/native/DisplayLayerRecoveryTests.swift`

## Detail

When iOS takes the app's video resources away, it fails the player's `AVSampleBufferDisplayLayer`: status failed, error `AVFoundationErrorDomain` -11847 ("Operation Interrupted"), `requiresFlushToResumeDecoding` true. An iPhone 16 Pro Max on iOS 27 did it seconds after the app went to the background, and also during picture in picture. From then on the layer shows none of the frames mpv keeps enqueueing, even though the frames are already decoded. The sound and the clock go on, so the user sees the picture frozen on one frame. Apple's header gives one way back, `flush`, and VLC (`VLCSampleBufferDisplay.m`) and WebKit flush there.

The renderer used to answer a failed layer by switching mpv's `hwdec` off and on, up to three times per file. That cleared the layer only when the switch changed the frame format, because mpv's VO then reconfigures and `flushAndRemoveImage`s the layer. A switch that leaves the format alone clears nothing: in the background VideoToolbox has often just failed (`invalid session, -12903`), so mpv can stay on software decoding through the switch. On the device the fourth failure of a file got no reset at all, and the layer was still failed when the app came back. A failed layer stays failed until the next seek, whose `VOCTRL_RESET` flushes it. That is why "a seek brings the picture back". `recoverDisplayLayer` now flushes a layer that asks for it while the window scene holding the layer is foreground-active or picture in picture shows it, and otherwise waits until it can be seen again: an activation, picture in picture starting, or the player view joining a window. It asks the layer's own scene, not the app: a scene on an external display stays active while the phone is locked. Only a failure without `requiresFlushToResumeDecoding` still goes to the decoder reset.

The decoder side of the same event (VideoToolbox's `invalid session`, then mpv's fallback to software) belongs to `VideoToolboxRecovery`, which asks for the decoder again after a wake. It waited while the layer was failed, because every failure used to go to a decoder reset, which restores the decoder too. It now waits only for a failure that goes to the reset. A layer that only asks for a flush leaves the decoder to the retry, whose reinitializing seek (`UPDATE_HWDEC` in mpv's `player/command.c`) flushes the layer as well. Waiting on such a layer, a wake the engine queued before the renderer's flush expired with the file on software decoding.

The status KVO on the deprecated `layer.status` still fires on iOS 27. The renderer arms it in `start()`, not `init`: `stop()` removes it, and `engine.destroy()` restarts the same renderer.

`AVVideoPerformanceMetrics` cannot tell a frozen picture: on the simulator a layer whose frames were all stamped with one time (a stopped control timebase) showed one frame for seconds while `totalNumberOfFrames` rose with every enqueue and nothing counted as dropped.
