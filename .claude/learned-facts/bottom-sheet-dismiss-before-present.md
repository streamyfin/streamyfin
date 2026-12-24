# dismiss() on a Sheet That Is Not Up Kills It

**Date**: 2026-10-05
**Category**: ui
**Key files**: `hooks/useSheetOpenState.ts`, `providers/GlobalModalProvider.tsx`, `components/music/TrackOptionsSheet.tsx`, `components/PINEntryModal.tsx`

## Detail

`BottomSheetModal.dismiss()` in `@gorhom/bottom-sheet` 5.2.14 does not check
that the modal is on screen. Called in the initial state, it sets the modal's
status to "dismissing" and asks the sheet to close; there is no sheet, so the
close never finishes and the status never leaves "dismissing". From then on
`present()` mounts the modal but `handlePortalRender` skips rendering it while
it is "dismissing". Nothing shows and nothing is logged.

Two ways to get there with the usual `open` prop effect
(`open ? present() : dismiss()`):

- the sheet mounts closed, so the effect dismisses it before it was ever shown;
- the user swipes the sheet away, the library unmounts it, and the effect
  dismisses it again once `open` follows.

A component that returns `null` until it has an item to show has no ref on
mount, which hides the first case and leaves the second.

Use `useSheetOpenState(ref, open)` and pass what it returns to `onDismiss`. It
only dismisses a sheet it presented and that has not reported a dismissal yet.

## The same loss from a redraw while it closes

`BottomSheetModal` renders through a portal, and every render of it puts the
sheet in that portal again. If one lands after the library has taken the sheet
out, the sheet comes back, closed and with no animation to run. The next
`present()` finds it already mounted and shows nothing. It takes a render that
outlasts the closing animation, so slow phones hit it first.

`GlobalModalProvider` guards against both: it follows the sheet through
`onAnimate`, `onChange` and `onDismiss`, dismisses only what is mounted, keeps
the content until `onDismiss`, holds what is asked for in between, and gives
each opening its own `key`. Go through `showModal` and `hideModal`; calling
`modalRef.current.dismiss()` directly skips all of it.

`onAnimate` alone is not enough to know that a sheet is up. The library
compares the target with the current index when the call reaches JS, not when
the animation starts, so with JS busy for the whole opening, or with animations
turned off on the phone, it drops the call. `onChange` still comes. A sheet can
also report after `onDismiss`: each report carries the `key` of its sheet, and
those of an old one are ignored.

## Symptom pattern

A button that should open a sheet does nothing, either from the start or after
the sheet was swiped down once. No error, no warning. A second `dismiss()`
resets the modal, so the sheet can appear to work on every other attempt.
