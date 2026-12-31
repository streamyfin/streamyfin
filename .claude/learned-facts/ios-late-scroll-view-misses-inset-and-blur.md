# A Scroll View That Mounts Late Misses the Header's Inset and Blur

**Date**: 2026-12-29
**Category**: ui
**Key files**: `components/ParallaxPage.tsx`, `components/stacks/NestedTabPageStack.tsx`

## Detail

When a screen opens, react-native-screens looks for its scroll view: the first
child, all the way down (`RNSScrollViewFinder`). It changes that scroll view's
`contentInsetAdjustmentBehavior` from `never` to `automatic`, and gives it the
`scrollEdgeEffects` of the screen. It does this once (`RNSScreen.mm`,
`willMoveToParentViewController`). A page that shows nothing until its data is
there has no scroll view at that time.

Thus, the same page opened about 116 points lower when its data was in the
cache, and had a shorter blur under the header when it was not.

- You MUST set `contentInsetAdjustmentBehavior` yourself on a page's scroll view.
- The effects are applied again when a value of `scrollEdgeEffects` changes. The
  same value again does nothing. In the frame that mounts the scroll view it is
  too early.

`ParallaxScrollView` does both.

## Symptom pattern

A page opens at one height the first time and at another the next time.
