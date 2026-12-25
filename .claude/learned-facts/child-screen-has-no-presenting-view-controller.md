# A Screen Added as a Child Has No presentingViewController

**Date**: 2026-12-23
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/NativePlayer/Remote/PlayerScreenStand.swift`, `modules/mpv-player/ios/NativePlayer/Remote/RemotePlayerSession.swift`, `modules/mpv-player/ios/NativePlayer/Audio/AudioPlayerSession.swift`

## Detail

The player's panel on an iPad is not presented: its view controller is a child of the window's root, so the page beside it keeps answering. `presentingViewController` is nil for it. The usual way out, `presentingViewController?.dismiss(animated:)`, then does nothing, with no error, and the screen stays up while its session believes it closed.

So the audio screen and the Cast remote never present or dismiss themselves. `PlayerScreenStand` puts the screen up, moves it between the panel and full screen without closing it, and takes it away, each in the way its place asks for.

What a presented screen takes down with it has to be closed by hand from the panel: the episode list, the subtitle search and the output sheet are presented over the whole window, and would stay up after the panel left.
