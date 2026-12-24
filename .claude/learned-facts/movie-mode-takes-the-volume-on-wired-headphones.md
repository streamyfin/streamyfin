# The Movie Mode Takes the Volume Away on Wired Headphones

**Date**: 2026-12-08
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/PlayerAudioSession.swift`, `modules/mpv-player/ios/MPVLayerRenderer.swift`, `modules/mpv-player/ios/PlayerEngine.swift`

## Detail

On an iPhone 13 mini (iOS 27.2.1) with wired EarPods, `AVAudioSession.Mode.moviePlayback` left the sound about as loud from 5 to 100 % of the system volume. Only 0 was silent. `outputVolume` and the in-player slider moved as they should, and the built-in speaker was fine. The output made no difference: mpv's `audiounit` and its `avfoundation` both did it. All of this was judged by ear, on one device. In a blind comparison in the app, the two runs in `.default` had a working volume and the two in `.moviePlayback` did not. So a video plays in `.default` on iOS; tvOS was not tested and keeps the movie mode (`PlayerAudioSession.mode(for:)`).

mpv's `audiounit` output sets `.moviePlayback` and `.mixWithOthers` itself each time it opens. On `MPV_EVENT_AUDIO_RECONFIG`, `MPVLayerRenderer.notifyAudioOutputOpened` reads `current-ao` and, if it names an output, hands it on the main thread to its delegate, `PlayerEngine.renderer(_:didSelectAudioOutput:)`. That goes through `activateAudioSession`, which applies `PlayerAudioSession` again unless the engine has shut down or `backgroundPlayback` is off. `current-ao` is read when the event is handled, not when mpv sends it: a reconfig for a closed output is skipped only if no output has opened again by then, and if one has, applying the session for it is what is wanted. Watching `current-ao` instead of the event is not enough: after a `loadfile` at another sample rate on the same handle the property did not change, and mpv's mode stayed. The audio engine (`Audio/AudioEngine.swift`) opens an `audiounit` of its own and answers the same event itself, only while play is asked.
