# Gate worklet updates by what each consumer needs

**Date**: 2026-12-16
**Category**: state-and-data
**Key files**: `components/video-player/controls/hooks/useVideoTime.ts`, `hooks/useMediaSegments.ts`

## Rule

While controls are hidden, send boundary consumers only the transitions
they need. Send continuous ticks only inside windows that need live time.

- After its first sample, `useMediaSegments` signals membership changes.
- Outside seeks, a disabled `useVideoTime` signals crossings between zero
  and positive progress, every tick inside `liveNearEndMs` for the next
  episode countdown, and the first tick after leaving that window.
  A runtime of `max === 0` never opens the window.

## Companion pitfall

When the inputs change, the reaction restarts with its old `previous`, and a
transition-only gate emits nothing at the restart. Resync the JS state on
those inputs separately. See `animated-reaction-previous-survives-restart`.
