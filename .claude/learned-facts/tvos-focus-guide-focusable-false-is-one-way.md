# On tvOS, focusable={false} on a TVFocusGuideView Never Comes Off

**Date**: 2026-12-23
**Category**: tv
**Key files**: `app/(auth)/(tabs)/(more)/settings.tv.tsx`,
`node_modules/react-native/Libraries/Components/TV/TVFocusGuideView.js`,
`node_modules/react-native/React/Fabric/Mounting/ComponentViews/View/RCTViewComponentView.mm`

## Detail

For `focusable={false}`, `TVFocusGuideView` passes `autoFocus` true and
`isTVSelectable` false, then sends empty destinations. That command runs
`handleFocusGuide`, which adds a native `UIFocusGuide`. From then on
`isUserInteractionEnabled` returns `isTVSelectable`, so the view and everything
in it refuse the remote.

Back to `focusable={true}`, on a guide without `destinations` or `autoFocus`:
`autoFocus` turns false, but `updateProps` only stores it. `handleFocusGuide`
runs from a destinations command, a layout change or a focus move inside an
`autoFocus` guide, and none of them happens. The guide stays, `isTVSelectable`
is still false, and the view is dead until it unmounts.

Settings did this while the Switch user sheet was open (read in
react-native-tvos 0.86.0-2, then seen on an Apple TV simulator, tvOS only).
Android TV reads `tvFocusable` instead and recovers. A modal route already keeps
the focus on tvOS, so pass `focusable` on Android TV only.

By the same reading, `autoFocus` turning from true to false on a guide without
`destinations` leaves the guide in place too. That one was not tried.

## Symptom pattern

After a sheet closes, the focus is drawn on the right row, JavaScript receives
the remote events, and neither Down nor Select does anything. Menu reaches the
tab bar and other tabs work, but the page is still dead on return.
