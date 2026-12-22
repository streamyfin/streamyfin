# An animated reaction's `previous` survives its restart

**Date**: 2026-12-16
**Category**: state-and-data
**Key files**: `hooks/useMediaSegments.ts`, `node_modules/react-native-reanimated/src/hook/useAnimatedReactionCommon.ts`, `test-utils/reanimated.ts`

## Mechanism

`useAnimatedReaction` stores the last prepare result in `previous`, a
`useSharedValue` created once per hook instance. The `useEffect` that
registers the mapper re-runs when the reaction's inputs change. On native the
dep list is derived from the worklet closures; the caller's third argument is
ignored and only warns. `previous` is not part of that effect, so it keeps its
old value across the teardown.

## Failure

After a restart, the first `react(input, previous)` call compares the new
input against the stale sample. If they differ only by identity of other
inputs, a reaction that reports only changes emits nothing. `previous` then
holds a fresh sample, so nothing is emitted ever again. The consumer's JS
state is stuck at whatever it last received.

Real case: `useSegments` resolves after playback starts, so `segmentLists` in
`useMediaSegments` changed mid-playback and restarted the reaction.
`currentTimeSeconds` stayed at its first sample. A playhead at 120 s
evaluated against time 0, so an already-passed intro showed a skip button and
`skipSegment` would have sought backwards.

## Fix

Resync the JS-side state in a `useEffect` on the inputs the reaction closes
over. `useMediaSegments` resets `currentTimeSeconds` from
`progress.get() / 1000` whenever `segmentLists` changes. Alternative: put the
input identity in the prepare output and compare it inside `react`.

## Testing

`test-utils/reanimated.ts` reproduces this behavior: its `prevRef` persists
across dep-driven effect restarts. `hooks/useMediaSegments.test.ts` pins the
mid-playback arrival case.
