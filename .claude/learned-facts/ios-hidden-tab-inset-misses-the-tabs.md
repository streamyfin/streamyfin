# iOS Counts the Tab Bar in a Tab's Bottom Inset Only Once That Tab Is on Screen

**Date**: 2026-12-22
**Category**: navigation
**Key files**: `components/music/MiniPlayerTabContent.tsx`, `utils/atoms/miniPlayer.ts`, `modules/system-volume/ios/TabBottomInsetView.swift`

## Detail

The native tabs float over a tab's content on iOS, and the tab's bottom safe area tells how much they cover. A tab that has not been on screen yet does not have that inset: on its first opening the mini player was drawn 49 points too low for about 165 ms, then jumped up. A rotation has the same trap: the hidden tabs get the new window size with the inset of the old one.

So the inset a hidden tab reads is not a measure. `useTabBottomInset` lets the tab on screen alone speak, and the others take its value from `miniPlayerBottomInsetsAtom`, kept by window size so that a rotation does not leave the upright inset behind.

iOS also takes the tabs that are not on screen out of the window. A native view that undoes its work when its window goes away would make the pages jump on return: `TabBottomInsetView` releases the inset it added when it leaves its superview, not its window.

On a bench, read the inset, or the frame of anything placed with it, only in the tab on screen.
