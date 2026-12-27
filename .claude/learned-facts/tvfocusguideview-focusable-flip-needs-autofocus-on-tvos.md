# Toggling `focusable` on a `TVFocusGuideView` Needs `autoFocus` on tvOS

**Date**: 2026-12-21
**Category**: tv
**Key files**: `components/tv/settings/TVAccountPage.tsx`,
`components/tv/settings/TVAccountPage.test.tsx`,
`node_modules/react-native/Libraries/Components/TV/TVFocusGuideView.js`,
`node_modules/react-native/React/Fabric/Mounting/ComponentViews/View/RCTViewComponentView.mm`

## Rule

Keep `autoFocus={Platform.OS === "ios"}` on the guide of the account page.

That guide uses `focusable={!switchOpen}`. This blocks the background
while the Switch user sheet is open. It is the only `TVFocusGuideView` in `app/`
or `components/` that changes `focusable` at runtime.

The rule does not apply to `Pressable` views. It also does not apply to the
buttons that use `focusable={showControls}` in `Controls.tv.tsx`.

## Cause

On tvOS, `focusable={false}` has these effects:

- It turns native `autoFocus` on.
- It sends `setDestinations([])`.
- It installs a `UIFocusGuide`.

When `focusable` becomes true again, the guide is not removed. A guide without
`autoFocus` or `destinations` keeps `isTVSelectable` false. If the layout does
not change, the `UIFocusGuide` can stay. Then `isUserInteractionEnabled` returns
false for the whole subtree.

With `autoFocus` on, `isTVSelectable` follows `focusable`.

## What is verified

Release builds on the tvOS 27.2 simulator, with `autoFocus` on, when the guide was
still around the single settings screen:

- The Switch user sheet opened three times in a row.
- A real account switch worked.
- The Inactivity timeout picker opened again after it closed.

Android TV does not have this failure. It uses `tvFocusable`.

## Symptom

Close the Switch user sheet one time with Menu. The row looks focused. Select
does nothing. Down cannot leave the row.

If you see this, check the guide around the page first. The row can be enabled
and the guide can still block it.
