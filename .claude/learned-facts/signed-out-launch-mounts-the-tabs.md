# A Signed Out Launch Mounts The Tabs Before The Redirect

**Date**: 2026-12-27
**Category**: navigation
**Key files**: `components/TabsIndexGate.tsx`, `providers/JellyfinProvider.tsx`

## Detail

`(auth)/(tabs)` is the root stack's anchor, so a launch opens on it whether or not a
user is signed in. `useProtectedRoute` replaces it with `/login` from an effect.

Native tabs that mount in between queue a `PRELOAD` for each tab not yet rendered. The
redirect removes their navigator before the queue is drained, and development shows one
"The action 'PRELOAD' ... was not handled by any navigator" red box per tab: four on
Apple TV, three on a phone. Android TV draws its own tab bar and shows none.

`TabsIndexGate` renders nothing without a user. Anything else that mounts a navigator
under the tabs layout has to stay behind it.
