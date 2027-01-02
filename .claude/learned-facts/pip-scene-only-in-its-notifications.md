# The Picture in Picture Window's Scene Is Only in Its Notifications

**Date**: 2026-12-17
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift` (`notePictureInPictureScene`), `modules/mpv-player/ios/DisplayLayerRecovery.swift` (`LayerVisibility`)

## Detail

AVKit shows the picture in picture window in a scene of its own, session role `PGPictureInPictureSceneSessionRole`. That scene goes to the background when the phone locks, which hides the window, and enters the foreground again on unlock, where it may stay inactive. It is never in `UIApplication.shared.connectedScenes`: a device build that looked for it there never found it, counted the window as shown, and kept decoding video on a locked phone. Its `UIScene` notifications (`willEnterForeground`, `didActivate`, `didEnterBackground`) are posted with the scene as `object` and a correct `activationState`, so the renderer keeps the scene from those, before the same observer asks whether anything can show the layer.

Until one of them has named the scene, an active window is taken as shown. Each start forgets the scene of the window before, which can outlive it in the background. Picture in picture starting counts as shown too: an automatic start begins before the app's scene reaches the background, and the window needs the video. The phone locked meanwhile is therefore asked about again when the start succeeds.
