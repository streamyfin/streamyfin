# Changing `autoFocus` on a Mounted `TVFocusGuideView` Does Nothing on tvOS

**Date**: 2026-12-26
**Category**: tv
**Key files**: `components/tv/TVGridRow.tsx`,
`components/tv/TVGridRow.test.tsx`,
`node_modules/react-native/React/Fabric/Mounting/ComponentViews/View/RCTViewComponentView.mm`

## Rule

When `autoFocus` can change while the guide is mounted, use `TVGridRow`, or call
`setDestinations([])` on the guide after the change. A guide whose `autoFocus`
never changes does not need it.

Do not change the `key` to force it: that mounts the row again, and a poster that
has the focus loses it.

## Cause

`updateProps` only stores the new `autoFocus`. The `UIFocusGuide` is added or
removed in `handleFocusGuide`, which runs when the layout of the view changes, not
when its props do. A row that keeps its size keeps the guide it had.
`setDestinations([])` also runs `handleFocusGuide`, so it applies the new value.

Read in react-native-tvos 0.88.1-0, and still the same on its main branch on
2026-12-26.

## Symptom

- `autoFocus` turned on: the row takes the focus itself. No poster is highlighted
  and the remote seems stuck.
- `autoFocus` turned off: the old guide stays and blocks the posters. Down skips
  the row.

It showed on the last row of a library of 37 to 41 titles, 7 per row and 36 per
page: the second page fills the row without changing its size.

## What is verified

tvOS 27.3 simulator, before and after `TVGridRow`, with lists of 5, 37, 41, 42 and
43 titles. Android TV was not run: `autoFocus` is always off there in these grids.
