# A Robolectric Spec That Reads a Compose Screen Needs a Sandbox of Its Own

**Date**: 2026-12-22
**Category**: build-and-tooling
**Key files**: `modules/mpv-player/android/src/test/java/expo/modules/mpvplayer/nativeplayer/audio/AudioPlayerScreenTest.kt`, `modules/mpv-player/android/src/test/java/expo/modules/mpvplayer/nativeplayer/ui/remote/PlayerListPanelTest.kt`

## Detail

Three things a spec that draws a Compose screen in this module runs into, none of which names its cause:

- **It passes alone and fails in the whole module.** Compose has one dispatcher per Robolectric sandbox, and a test that ends with a frame pending there leaves it stuck: nothing recomposes in the tests after it. `@GraphicsMode(GraphicsMode.Mode.NATIVE)` on the class gives it another sandbox, and real text heights with it. The cause is deduced from the symptom and from this cure, it was not traced step by step.
- **Positions stay the old ones.** Robolectric recomposes but draws no frame, so nothing is placed again. Call `measureAndLayoutForTest()` on the root before reading a position.
- **`ModalBottomSheet` throws `Resources$NotFoundException`.** Material's own strings are not in a library's unit tests. `SheetActivity`, in `PlayerListPanelTest`, answers an empty text for a string it does not have.

With a player that plays, see also `robolectric-idle-hangs-on-a-playing-player`.
