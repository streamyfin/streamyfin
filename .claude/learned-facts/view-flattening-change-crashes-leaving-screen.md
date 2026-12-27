# A view that stops being flattened while its screen leaves crashes Android

**Date**: 2026-12-23
**Category**: ui
**Key files**: `components/video-player/controls/HeaderControls.tsx`, `components/video-player/controls/BottomControls.tsx`

## Detail

Fabric flattens a plain `View` away on Android, and `pointerEvents` set to `none` or
`box-only` brings it back as a native view (`ViewShadowNode.cpp`). If that happens while
react-native-screens removes the screen, the children still have their old parent and the
app falls with `addViewAt: failed to insert view … already has a parent`
(software-mansion/react-native-screens#5202, no fix planned in v4).

The Classic player met it on every link opened over a playing film: the link pauses the
activity, `PiPController.onActivityPaused` reports picture in picture before knowing
whether it starts, the page hides its controls, and three views turn to `none`.

Give `collapsable={false}` to a view whose `pointerEvents` can turn to `none` while its
screen is leaving. The error names only the first view at fault: fix it, replay, and read
the next one. An `Animated.View` of Reanimated already has it.
