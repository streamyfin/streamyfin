# tvOS Sends the Focus to the Tab Bar When a Page Loses Its Focused Button Under a Closing Sheet

**Date**: 2026-12-23, measured again 2026-12-25
**Category**: tv
**Key files**: `hooks/useTVHeldUnderSheet.ts`,
`components/seerr/tv/TVSeerrPage.tsx`,
`components/seerr/tv/TVSeerrPage.routes.test.tsx`

## Detail

On tvOS, a modal route is gone from the navigation state as soon as JavaScript
pops it, but UIKit goes on closing it for about 0.7 s. If the button the sheet
was opened from is removed from the page during that time, the focus does not come
back to the page: it goes to the tab bar.

Read on a simulated Apple TV 4K (tvOS 27.3), on the Seerr title page, which
reloads when a request is accepted:

- before #2810, the page was popped as well, by a native `onDismissed` about 2 s
  later: 2 of 2;
- since #2810 (`disablePopToTop` on the TV tabs), the page stays, but the focus
  is on the tab bar: 8 of 8. Select pressed while the page was still loading left
  the page, 2 of 2;
- page kept during the reload, but its Request button gone with a fast answer:
  focus on the tab bar, 6 of 6;
- page swapped for a spinner during a slow reload: focus on the tab bar, 1 of 1;
- page kept, and held as it was until it has the focus back: the focus comes back
  to the page, 8 of 8.

See `tvos-tab-reselect-pops-the-page` for what #2810 changed.

## How to apply

- Closing a sheet and changing the page under it in one go: pass what the page
  shows through `useTVHeldUnderSheet`, and its `onFocus` and
  `onBlur` to the outermost view.
- `useIsFocused` and the modal's atom both change at the start of the closing.
  The native focus event is the only sign of its end that reaches JavaScript.
- A bench that fakes the server's answer has to change the data as well: with
  the same details sent back, half a fix looked complete.
