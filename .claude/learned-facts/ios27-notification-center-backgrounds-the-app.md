# A Notification Center Pull Backgrounds the App on iOS 27

**Date**: 2026-12-17
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift`, `modules/mpv-player/ios/DisplayLayerRecovery.swift`, `tests/native/DisplayLayerRecoveryTests.swift`

## Detail

On iOS 27 a full Notification Center pull sends the app's scene through `willDeactivate`, `didEnterBackground` (about 0.8 s later), `willEnterForeground` and `didActivate` (Apple Developer Forums thread 845964 reports the same). On an iPhone 16 Pro Max, Control Center did it too. So the player sees an ordinary backgrounding: `layerMayBeHidden` turns mpv's video track off, the display layer empties, and its black `backgroundColor` shows through the overlay. On the way back the track is selected again and the decoder is rebuilt, so the picture returns after a short black gap (the Apple TV app flashes black the same way).

Decoding on does not keep the picture: iOS invalidates the VideoToolbox session within about a second of the background, so leaving the track on only made mpv fall back to software decoding. Instead `LastFrameCover` keeps the frame `displayedPixelBuffer()` returns when the scene is about to deactivate (iOS 17.4 and later), and a dedicated sublayer of the display layer shows it from `didEnterBackground` until the layer shows a new frame, or 3 seconds after the layer can be seen again. The container's contents and the display layer's opacity and background belong to the picture in picture hand-off, so the cover uses neither.
