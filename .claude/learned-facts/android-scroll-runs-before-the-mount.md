# Android Runs a Scroll Before It Mounts What Came With It

**Date**: 2026-12-28
**Category**: ui
**Key files**: `components/cards/usePlacedCards.tsx`, `hooks/useKeptPlace.ts`, `components/library/TVLibraryContent.tsx`

## Detail

`scrollTo`, `scrollToOffset` and `scrollToIndex` are view commands. On Android,
Fabric puts them in a queue of their own and runs that queue first
(`MountItemDispatcher.dispatchMountItems`), then it mounts the views. A scroll
from a layout effect therefore finds the content of the commit before.

Android's scroll view stops at the end of the content it has at that moment, and
React Native keeps the target for later only while there is no content at all
(`ReactScrollView.setPendingContentOffsets`). So a list that grows and is
scrolled in one commit ends up at the end of what it had. No error, no warning,
and the offset FlashList works with in JS is the right one.

iOS is not affected: it mounts and scrolls in the order they were asked for.

## What to do

- Give the list its full height in the commit before: `usePlacedCards` leaves
  the room for the rows to come below the ones it has.
- Where the height is not known before, wait for `onContentSizeChange` and one
  `requestAnimationFrame`. The event alone can come before the mount; a frame
  asked for in its handler cannot, as each frame mounts before it calls JS.

React Native has a flag that keeps the order, `disableEarlyViewCommandExecution`,
off by default in 0.88.

## Symptom pattern

The list goes to the same wrong row whatever the target is: the last screen of
the rows it had before. Targets within those rows are reached.
