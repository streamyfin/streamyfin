# The tvOS Menu Button Never Reaches JavaScript in Modal Routes

**Date**: 2026-12-15
**Category**: tv
**Key files**: `app/(auth)/tv-library-list-modal.tsx`,
`modules/mpv-player/ios/MenuPressCatcher.swift`,
`app/(auth)/tv-user-switch-modal.tsx`,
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
account selection before closing. That stepping cannot work on tvOS inside
one route.

Design consequences:

- Menu inside a modal route exits the whole route in one press, whatever the
  route draws. Steps kept in the state of one route are lost with it.
- A step back takes a route of its own, pushed over the first: Menu then
  closes the top one alone, and UIKit gives the focus back to the card that
  opened it. The library sheet does this for its lists
  (`tv-library-list-modal`, 2026-12-23), the Seerr request sheet through the
  shared option list (`tv-option-modal`, its `over` field), the user switch
  sheet for its PIN and password (`tv-user-switch-entry-modal`).
- `usePreventRemove` is not a way around it: tried on the same sheet, the
  native side took the sheet off the screen while JavaScript kept the route,
  and the page under it stopped answering.
- Focus restoration after the native pop still works, because it is driven
  by mount-time preferred focus and `requestTVFocus`, not by the back event.

A pushed screen loses the press the same way as soon as there is a page under
it to go back to. Trace of the Classic player (simulated Apple TV, tvOS 27.3,
2026-12-27): a Menu press as a sheet came up took the player out of
`(tabs) + player + sheet` with no JavaScript handler asked, and with the player
alone in the stack every press reached JavaScript. So its "first Menu hides the
controls" never ran. Deduced from that, not read in UIKit: the navigation
controller has a Menu recognizer of its own, closer to the focused button than
React Native's on the root view.

For such a screen the way around is a recognizer closer still, on the view of
the screen itself, which refuses the press (`shouldReceive`) unless JavaScript
has something to do with it: `MenuPressCatcher`, turned on by the video view's
`takesMenuPress`. It takes one press per request, so a stuck JavaScript never
holds the viewer in, and none when no stack around it has a page to go back to,
where React Native hands the press over already. Refuse, do not remove: a
recognizer taken off with the button down leaves the release to UIKit. Written without a device (2026-12-29): correct
this if the bench says otherwise.

Inside a modal route, `requestTVFocus` and `hasTVPreferredFocus` do nothing on
tvOS: both look for the React root view above the card
(`RCTViewComponentView.mm`, `containingRootView`), and UIKit presents the modal
outside it. The focus goes to the first card that can take it, so a list opened
on "Default" instead of the current sort. To choose the card, make it the only
`focusable` one until it has the focus, as `TVLibrarySheet` and `tv-option-modal`
do for a list.

That card must also be inside the window when the list mounts. UIKit does not
scroll to it, and with nothing else focusable the list has no focus and no press
moves it (app language list on "Magyar", simulator, tvOS 27.3, 2026-12-23). Open
the list scrolled on the card: `initialScrollIndex` on a `FlatList`,
`contentOffset` on a `ScrollView`, kept within the ends of the content.

A route over a route needs two more things. Only the lower one draws the dimmed
backdrop, or the page darkens twice. And a redirect (`router.replace`) takes
the top route only, so the upper route pops the lower one when the session
ends (`useTVSheetEndsWithSession`).

A text field in such a route has a Menu press of its own: tvOS closes its full
screen keyboard, then gives the focus back to the field. A field that opens the
keyboard from `onFocus` opens it again there, and Menu never gets past it. Open
it from the first focus only, then on Select (`TVPasswordEntryModal`).

Android TV is unaffected: hardware back reaches `BackHandler` there, so the
stepping logic does run, and the platforms legitimately differ.
