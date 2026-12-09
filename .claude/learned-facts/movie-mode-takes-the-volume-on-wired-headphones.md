# The Movie Mode Takes the Volume Away on Wired Headphones

**Date**: 2026-12-08
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/PlayerAudioSession.swift`, `modules/mpv-player/ios/MPVLayerRenderer.swift`

## Detail

On an iPhone 13 mini (iOS 27.2.1) with wired EarPods, `AVAudioSession.Mode.moviePlayback` left the sound about as loud from 5 to 100 % of the system volume. Only 0 was silent. `outputVolume` and the in-player slider moved as they should, and the built-in speaker was fine. The output made no difference: mpv's `audiounit` and its `avfoundation` both did it. All of this was judged by ear, on one device. In a blind comparison in the app, the two runs in `.default` had a working volume and the two in `.moviePlayback` did not. So iOS plays in `.default`; tvOS was not tested and keeps the movie mode.

mpv's `audiounit` output sets `.moviePlayback` and `.mixWithOthers` itself each time it opens, so the session has to be applied again after every `MPV_EVENT_AUDIO_RECONFIG`. Observing `current-ao` is not enough: after a `loadfile` at another sample rate on the same handle the property did not change, and mpv's mode stayed. Only a player with `backgroundPlayback` on takes the session, so only it applies it again; a reconfig for a closed output has no `current-ao` and is skipped.
