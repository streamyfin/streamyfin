# AVKit Asks For The Player's Screen On Every Picture In Picture Stop But The Close Button's

**Date**: 2026-12-15
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/NativePlayer/PictureInPictureScreen.swift`, `modules/mpv-player/ios/NativePlayer/NativePlayerSession.swift`, `modules/mpv-player/ios/PlayerEngine.swift`, `modules/mpv-player/ios/PiPController.swift`

## Detail

The player's picture in picture button closes the player's screen and keeps its session, as Apple's player does; the screen comes back with the video. What that relies on, measured with a sample buffer layer on an iPad simulator, iOS 27.3 (iPhone simulators have no picture in picture):

- The window's return button calls `restoreUserInterfaceForPictureInPictureStop`, and so does every `stopPictureInPicture()` of ours. The close button never does: it pauses, then stops, about 0.8 s later. A stop with no restore before it is the only sign that the viewer closed the window.
- AVKit waits one second for the restore's completion handler. Past it, or on `false`, it pauses the video and closes the window. That is why the Swift session shows the screen itself: JS can be late or suspended.
- The window does not need the screen its layer was in: dismissing the view controller at `didStart` leaves it playing.
- At `didStart` the app is `.active` after the button, `.inactive` when the window opened by going home. The screen closes in the first case only: in the second nobody sees it, and it is there for the return.
- Locking the device keeps the window. Unlocking posts `willEnterForeground` then `didBecomeActive`, as a return from the home screen does, so it brings the player back too.
- A start that fails reaches the host as a stop does (`didChangePictureInPicture` false). With no window open before, it must close nothing.
- `stopPictureInPicture()` does nothing while the app is in the background, and says nothing: AVKit only stops a window it can animate. An accepted stop calls `willStop` before it returns, so no `willStop` by then means it was dropped. `contentSource = nil` closes the window there, with `willStop` and `didStop`.
- Freeing AVKit's controller closes its window too, but setting our reference to nil does not free it: it keeps its content source, whose playback delegate is our `PiPController`, which keeps it. Only `contentSource = nil` breaks that cycle, on AVKit's controller and on the reference `PiPController` keeps to attach it again after an external display. `PiPController.close()` does it all.
- A layer keeps an unretained pointer into the last controller made for it. A second controller made for that layer while the first still closes its window opens nothing once the first is freed: AVKit crashes in `startPictureInPicture` (`avkit_sampleBufferDisplayLayerPlayerController`, `EXC_BAD_ACCESS`). So an engine loaded again after `destroy()` makes its next controller only once the first is freed (`PiPController.onFreed`), just after its `didStop`. The JS player does not do that today: it mounts a new view, with its own engine and layer, for each video.
