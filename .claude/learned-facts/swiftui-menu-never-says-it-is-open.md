# A SwiftUI Menu never says that it is open

**Date**: 2026-12-30
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/NativePlayer/OpenOverlay.swift`, `modules/mpv-player/ios/NativePlayer/PlayerViewModel.swift`, `components/video-player/controls/hooks/useOpenMenuHold.ts`, `tests/native/PlayerAutoHideTests.swift`

## Detail

A `Menu` lives in the view that shows it: remove that view and the open menu goes with it. The native player removes its bar when its controls hide, so an open menu left after 4 seconds (#2982). SwiftUI gives nothing to hold them by. Measured in a small app on an iPhone SE simulator, iOS 27.3:

- a `TapGesture` put on the `Menu`, `simultaneousGesture` included, never fires;
- `onAppear` on the menu's content runs once and never again, `onDisappear` never;
- `UIContextMenuInteraction.menuAppearance` reads `compact` with the menu closed too.

What does say it, read from UIKit at the moment it is needed:

- iOS: the `Menu` is a `UIButton`, and `isHeld` is true from the opening to the closing: a tap outside, a row, the same row again, a submenu, 20 seconds untouched;
- tvOS 27.3: the `Menu` is another `UIControl`, with no `isHeld`. The open menu is a presented view controller, so `presentedViewController` says it. True on iOS as well, and for sheets and alerts. Measured with the menu opened and closed by code, not with the remote.

Neither has an event for the closing, so `UIViewController.hasOpenOverlay` is asked every quarter of a second while the delay runs. The Classic player's menus are the same ones, drawn by
`@expo/ui`: its JS asks `hasOpenMenu`, which reads the held button alone, since a presented screen around that player
would always say yes. Do not redraw the view that holds the `Menu` while it is open: its rows stop answering.
