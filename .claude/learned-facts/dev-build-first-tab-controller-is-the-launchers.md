# In a Development Build the First UITabBarController Found Is the Launcher's

**Date**: 2026-12-23
**Category**: native-modules
**Key files**: `modules/system-volume/ios/TabBarPlacementView.swift`, `modules/system-volume/ios/TabBarPlacement.swift`

## Detail

The Expo development launcher has tabs of its own, and they are still in the app, hidden, once a bundle is loaded. Native code that looks for the first `UITabBarController` from the top finds that one, and what it sets there shows nowhere. A release build has no launcher, so the fault is only seen in development.

Start from a view inside the app's tabs instead. `TabBarPlacementView` is mounted in each tab and goes up its responder chain to the controller it is under, which cannot be the launcher's. It also finds the new controller by itself when the tabs mount again.

Once there, reach the pages through `children`. `viewControllers` is empty when the tabs were set as `UITab`s, which is what React Native Screens does: a loop over it runs zero times and says nothing.
