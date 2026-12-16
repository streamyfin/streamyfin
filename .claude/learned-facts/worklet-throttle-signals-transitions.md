# A throttling worklet reaction gates on transitions, not levels

**Date**: 2026-12-16
**Category**: state-and-data
**Key files**: `components/video-player/controls/hooks/useVideoTime.ts`, `hooks/useMediaSegments.ts`

## Rule

A `useAnimatedReaction` that exists to keep UI-thread ticks off the JS thread
must gate on transitions: entering or leaving a window, crossing a boundary,
a value leaving or returning to zero. Not on levels such as the position or a
rounded second. Levels change on every tick, so gating on them sends just as
much to JS. Transitions send once per real event.

## Requirement

Enumerate the transition set from every consumer that still runs while the
gate is closed. Do not derive it from what is cheap to compute. A missed
transition fails silently: no error, and the hidden logic never runs.

On this branch:

- `useVideoTime` emits every tick while `enabled`. While disabled it emits
  only on the 0-to-nonzero flip and on entering or leaving the
  `liveNearEndMs` tail window, because the next-episode countdown and the
  still-watching prompt are the only hidden consumers of time.
- `useMediaSegments` emits only when segment membership changes.
- `max === 0` (live streams, missing runtime) must never count as inside the
  tail window, or the gate never closes.

## Companion pitfall

When the inputs change, the reaction restarts with its old `previous`, and a
transition-only gate emits nothing at the restart. Resync the JS state on
those inputs separately. See `animated-reaction-previous-survives-restart`.
