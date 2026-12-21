# The tvOS Menu Button Never Reaches JavaScript in Modal Routes

**Date**: 2026-12-15
**Category**: tv
**Key files**: `app/(auth)/tv-user-switch-modal.tsx`,
`hooks/useTVBackPress.ts`,
`node_modules/react-native/React/Base/RCTTVRemoteHandler.m`

## Detail

On tvOS, a Menu press inside a presented modal route is consumed by native
navigation before the React Native layer sees it. No `BackHandler`
subscription fires, no matter when it registered or what it returns. Verified
on a physical Apple TV HD with the user-switch modal: the PIN step's back
handler was reduced to a no-op that only returned true, and one Menu press
still popped the whole route. A consume-only handler that never fires cannot
change anything, so the press never entered the JS chain at all.

The probable mechanism, unread beyond the shape of it: menu key interception
(`TVEventControl.enableTVMenuKey()`) attaches a `UITapGestureRecognizer` to
the root React surface, but a pushed or presented route is a separate view
controller hierarchy that the root view's recognizer does not cover. Inside
the tab content the same press falls to UIKit, whose documented behavior is
to move focus to the tab bar.

This means `useTVBackPress` in a tvOS modal route is inert, and always has
been. Every existing route modal only appeared to work because the native
pop and the JS close produce the same outcome. The flaw stayed invisible
until a modal needed custom back behavior - stepping out of PIN entry to
account selection before closing. That stepping cannot work on tvOS.

Design consequences, both verified on device:

- Menu inside a modal route exits the whole route in one press. That is the
  platform behavior and the right expectation to design for on tvOS: no
  multi-level modal navigation relying on back stepping.
- Focus restoration after the native pop still works, because it is driven
  by mount-time preferred focus and `requestTVFocus`, not by the back event.

Android TV is unaffected: hardware back reaches `BackHandler` there, so the
stepping logic does run, and the platforms legitimately differ.
