# AVKit Asks For The Player's Screen On Every Picture In Picture Stop But The Close Button's

**Date**: 2026-12-15
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/NativePlayer/PictureInPictureScreen.swift`, `modules/mpv-player/ios/NativePlayer/NativePlayerSession.swift`, `modules/mpv-player/ios/PlayerEngine.swift`, `modules/mpv-player/ios/PiPController.swift`

## Detail

The player's picture in picture button closes the player's screen and keeps its session, as Apple's player does; the screen comes back with the video. What that relies on, measured with a sample buffer layer on an iPad simulator, iOS 27.3 (iPhone simulators have no picture in picture):

- The window's return button calls `restoreUserInterfaceForPictureInPictureStop`, and so does every `stopPictureInPicture()` of ours. The close button never does: it pauses, then stops, about 0.8 s later. A stop with no restore before it is the only sign that the viewer closed the window.
- AVKit waits one second for the restore's completion handler. Past it, or on `false`, it pauses the video and closes the window. That is why the Swift session shows the screen itself: JS can be late or suspended.
- The window does not need the screen its layer was in: dismissing the view controller at `didStart` leaves it playing. Releasing the engine takes it away at once.
- At `didStart` the app is `.active` after the button, `.inactive` when the window opened by going home. The screen closes in the first case only: in the second nobody sees it, and it is there for the return.
- Locking the device keeps the window. Unlocking posts `willEnterForeground` then `didBecomeActive`, as a return from the home screen does, so it brings the player back too.
- A start that fails reaches the host as a stop does (`didChangePictureInPicture` false). With no window open before, it must close nothing.
