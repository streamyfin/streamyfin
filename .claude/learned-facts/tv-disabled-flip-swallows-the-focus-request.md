# A disabled Flip in the Same Commit Swallows the TV Focus Request

**Date**: 2026-12-15
**Category**: tv
**Key files**: `components/login/TVSaveAccountModal.tsx`,
`components/syncplay/TVSyncPlaySheet.tsx`

## Detail

A TV focus request for a view that leaves `disabled` in the same commit never
lands, on either platform. Verified on the PIN save sheet with real remotes on
an Apple TV HD and an onn Android TV box: Save flipped `hasTVPreferredFocus`
to true in the commit that re-enabled it, and focus stayed on the pad. A
deferred `requestTVFocus` in the style of the repo's other usages failed the
same way. The PIN was complete the whole time, since navigating to Save by
hand and pressing it finished the flow.

The exact point where the request dies is unread. What is verified is the
shape of the failure: the request fires while the target is still unfocusable,
and nothing retries it once the target becomes focusable. Making Save
focusable at every PIN length, dimmed with a press guard instead of
`disabled`, fixed it on both platforms. `TVSyncPlaySheet` already used that
pattern for unavailable actions before this was understood.

Android offers a second way into the same failure even when the real prop is
never passed: `accessibilityState.disabled` turning true calls
`View.setEnabled(false)` there, so the target is unfocusable in the same
commit all over again. That mechanism has its own fact,
`accessibility-state-disabled-disables-the-view-on-android`. tvOS is safe from
it, since the state is annotation only there.

One testing note: a sheet mounted at app start, in the same frame as the
screen behind it, loses the initial focus race on Android TV. Focus stays on
the screen behind and keypresses operate it, even though the sheet draws on
top. Mounting the sheet a few seconds after start, the way a user opened one
arrives, puts the focus inside it.

## Symptom pattern

A state driven `hasTVPreferredFocus` or `requestTVFocus` never lands when the
same state change also re-enables its target, while manual navigation proves
the target is reachable and working. Check whether anything in the commit,
`disabled` prop or `accessibilityState.disabled` alike, flips the target's
native enabled state.
