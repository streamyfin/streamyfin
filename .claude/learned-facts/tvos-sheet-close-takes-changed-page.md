# tvOS Closes the Page Under a Sheet When Its Focused Button Leaves Meanwhile

**Date**: 2026-12-23
**Category**: tv
**Key files**: `hooks/useTVHeldUnderSheet.ts`,
`components/seerr/tv/TVSeerrPage.tsx`,
`components/seerr/tv/TVSeerrPage.routes.test.tsx`

## Detail

On tvOS, a modal route is gone from the navigation state as soon as JavaScript
pops it, but UIKit goes on closing it for about 0.7 s. If the button the sheet
was opened from is removed from the page during that time, the page below gets a
native `onDismissed` about 2 s later and is popped as well, with nothing
focused.

Read on a simulated Apple TV 4K (tvOS 27.3), on the Seerr title page, which
reloads when a request is accepted:

- page swapped for a spinner during the reload: popped, 6 of 6;
- same, with a focusable view in the spinner: popped, 1 of 1;
- page kept, but its Request button gone with the new details: popped, 4 of 4;
- page kept but invisible during the reload, nothing removed: stays, 2 of 2;
- page held as it was until it has the focus back: stays, 8 of 8.

So it is the removal, not the missing focus. Why UIKit does it was not found.

## How to apply

- Closing a sheet and changing the page under it in one go: pass what the page
  shows through `useTVHeldUnderSheet`, and its `onFocus` and
  `onBlur` to the outermost view.
- `useIsFocused` and the modal's atom both change at the start of the closing.
  The native focus event is the only sign of its end that reaches JavaScript.
- A bench that fakes the server's answer has to change the data as well: with
  the same details sent back, half a fix looked complete.
