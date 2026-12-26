# A Notification Center Pull Backgrounds the App on iOS 27

**Date**: 2026-12-17
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift`, `modules/mpv-player/ios/DisplayLayerRecovery.swift`, `tests/native/DisplayLayerRecoveryTests.swift`

## Detail

On iOS 27 a full Notification Center pull sends the app's scene through `willDeactivate`, `didEnterBackground` (about 0.8 s later), `willEnterForeground` and `didActivate` (Apple Developer Forums thread 845964 reports the same). On an iPhone 16 Pro Max, Control Center did it too. So the player sees an ordinary backgrounding: `layerMayBeHidden` turns mpv's video track off, the display layer empties, and its black `backgroundColor` shows through the overlay. On the way back the track is selected again and the decoder is rebuilt, so the picture returns after a short black gap (the Apple TV app flashes black the same way).

Decoding on does not keep the picture: iOS invalidates the VideoToolbox session within about a second of the background, so leaving the track on only made mpv fall back to software decoding. The apps that show no gap (WebKit, AVPlayer) pause in the background; this app keeps background audio, so it cannot. Instead `LastFrameCover` keeps the frame `displayedPixelBuffer()` returns when the scene is about to deactivate (iOS 17.4 and later, refreshed at hide), and a dedicated sublayer of the display layer shows it from the hide. The container's contents and the display layer's opacity and background belong to the picture in picture hand-off, so the cover uses neither.

The track comes back at the layer scene's `willEnterForeground`, about 0.8 s before the activation (the scene still reads background there, so it counts as foreground inactive); iOS draws its own snapshot during the dismiss animation. The cover goes when `AVSampleBufferDisplayLayer.isReadyForDisplay` is true: it turns false as the track goes off and true 360 to 463 ms after `willEnterForeground`, within 25 ms of mpv's first frame after the restart (also after iOS failed the layer with -11847 and it was flushed); if it is already true when the picture can be seen again, the cover goes at once. Frame identity is useless for this: `displayedPixelBuffer()` returns a new object on every call, cycling a pool of about four IOSurfaces, so comparing buffers lifted the cover 17 ms after the track came on and black showed. A backstop of 10 s, armed anew for each wait (the first frame of 4K 60 fps took over 3 s), ends the cover on a layer that never becomes ready.
