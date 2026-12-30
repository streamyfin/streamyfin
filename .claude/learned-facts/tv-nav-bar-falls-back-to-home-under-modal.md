# The TV Tab Bar Falls Back To Home While A Modal Route Is On Top

**Date**: 2026-12-18
**Category**: tv
**Key files**: `app/(auth)/(tabs)/_layout.tsx`, `components/tv/TVNavBar.tsx`

## Detail

While a modal route is on top, `useSegments()` names no tab group. The tabs
layout used `activeTabKey = currentTab ?? "(home)"`, so the bar marked Home
active. `TVNavBar` gives the active tab `hasTVPreferredFocus`, so the
preferred focus moved to Home when the modal opened and back to the real tab
when it closed, taking the focus off the control that opened the modal.

The layout now keeps the last tab in a ref and uses it while no tab segment
is present. Any new fallback in that computation must not name a fixed tab.

## Symptom pattern

On Android TV, after a modal closes, the focus ring is on a tab instead of the
control that opened it. In the background, the tab bar highlights Home while
the modal is open.
