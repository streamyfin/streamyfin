# `focusable={false}` on a TVFocusGuideView Sticks on tvOS

**Date**: 2026-12-22
**Category**: tv
**Key files**: `node_modules/react-native/Libraries/Components/TV/TVFocusGuideView.js`,
`node_modules/react-native/React/Fabric/Mounting/ComponentViews/View/RCTViewComponentView.mm`,
`app/(auth)/(tabs)/(more)/settings.tv.tsx`

## Detail

Read in react-native-tvos 0.88.1-0. `focusable={false}` renders the view with
`autoFocus` true and `isTVSelectable` false, and sends `setDestinations([])`. The
native view then creates a `UIFocusGuide`, and while it holds one,
`isUserInteractionEnabled` answers with `isTVSelectable`: the whole subtree is dead,
which is the point.

Going back to `focusable={true}` clears the native `_autoFocus` flag, but nothing
calls `handleFocusGuide` again: the JS effect only sends `setDestinations` when there
are destinations, and the layout did not change. The guide stays and so does the dead
subtree. A guide that also has `autoFocus` or `destinations` escapes this, because its
`isTVSelectable` follows `focusable`.

The same getter ignores `pointerEvents`, so that prop never blocks focus on tvOS.

A page under a `transparentModal` route does not need any of this. UIKit keeps the
focus in the presented controller, and react-native-screens blocks the focus of the
screens under a translucent one on Android (`updateA11yForVisibleScreens`).

## Symptom pattern

After a modal closes, a row looks focused but select does nothing, down does nothing,
and up leaves for the tab bar with no way back in. Only a relaunch recovers.
