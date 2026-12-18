# A Closed TV Modal Route Leaves Android TV With Nothing Focused

**Date**: 2026-10-09
**Category**: tv
**Key files**: `hooks/useTVModalFocusRestore.ts`, `hooks/useTVModalOpener.ts`, `utils/tvModalOpener.ts`, `components/library/TVLibraryToolbar.tsx`

## Detail

When a navigation based TV modal (`transparentModal` route) is dismissed on
Android TV, the focus does not go back to the button that opened it: nothing
is focused. Select does nothing, and the next Back acts on the page below, so
it leaves the screen. Seen with a real D-pad (`adb shell input keyevent`) on
the library sheets; tvOS was only driven without a remote and is unverified.

Android refuses `requestTVFocus()` on the opener after a route pop, and
`hasTVPreferredFocus` is honored only at mount, where it pulls the focus
natively. So the opener remounts (a `key` bump) once its screen has the focus
back. A control that opens a modal route gets this through
`hooks/useTVModalOpener.ts` (props for a `Pressable`) or
`hooks/useTVModalFocusRestore.ts` (an opener that pushes the route itself).
The rules are in `docs/conventions/tv.md`.

Two call sites keep their own variant: the library toolbar asks with
`requestTVFocus()` after 300 ms, and the Seerr page watches the modal's atom
for the open to closed transition and bumps a `key` on its action row. Do not
copy either. On the Seerr page, 30 `requestTVFocus()` calls spread over
~500 ms after the modal unmounted were all refused, verified with a real
D-pad on a Shield.

Two timing traps explain the hook: a refocus flag set when the modal is
*pushed* is consumed while the page is still focused, before the modal even
mounts; and a modal's `close()` nulls its atom before `router.back()`, while
its focus trap is still mounted. The screen-focus gate keeps the remount from
racing it.

Two more Android TV traps from the same work:

- `expo-blur`'s `BlurView` does not blur there, it only tints. A panel over
  posters needs a backing colour of its own or the posters show through.
- A screen that returns a loader in place of its whole tree while a list
  reloads remounts its header, and `hasTVPreferredFocus` then pulls the focus
  to the header's first button. Keep the header mounted on TV.

## Symptom pattern

After closing a sheet, no element has the focus ring, and pressing Back once
navigates away from the page.
