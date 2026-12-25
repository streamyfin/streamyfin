# mpv's FILE_LOADED is not the start of playback

**Date**: 2026-12-11
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift`, `modules/mpv-player/ios/MpvPlaybackStart.swift`, `utils/adaptiveAuto.ts`, `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/MPVLayerRenderer.kt`

## Symptom

Resuming a direct-play file from a slow server (TLS errors and `Will reconnect`
lines in the mpv log), the native player's time counted on from the resume
point for 10 to 12 seconds over a black screen, then snapped back when the
picture came. With Auto quality on, the stream was then replaced at the lowest
cap (250 kb/s) a couple of seconds into real playback, which blacked the
picture for another few seconds.

## Detail

mpv opens a file in three steps: START_FILE as it begins, FILE_LOADED once the
demuxer is open (the start seek is issued just after it, with its SEEK event),
and PLAYBACK_RESTART once audio and video are ready and the first frame is
decoded. Only the last is playback: the picture and the clock start there, and
on that server it came 7 to 11 seconds after FILE_LOADED. Before it, `time-pos`
is 0 (mpv shows 0 until the start seek) and then the seek's target, never
where playback is. `paused-for-cache` is never set before the first restart
while `cache-pause-initial` is off (`handle_update_cache` in mpv's
`playloop.c`), so a "no" it reports then says nothing about the open.

The iOS renderer ended its loading at FILE_LOADED, and any `paused-for-cache`
"no" ended it again after the start seek's SEEK had raised it. The native
player's display link then counted from the seeded position, since mpv is
unpaused and nothing was loading; its first-position gate did not hold, as the
duration event already reports the seeded position. Auto quality took the same
moment for the start (`playing && !loading`), so its grace ran out before the
picture came, the first rebuffer after the real start counted as a stall, and
the link was read from the ticks of the open, where neither the position nor
the cache moved: a reading of 0, which steps to the lowest cap.

The iOS renderer now reads as loading from `load()` until that load's first
PLAYBACK_RESTART, ignores `time-pos` and `paused-for-cache` before it, and
reports mpv's position at that restart: the model of AVPlayer, which waits to
play and then plays. `MpvPlaybackStart` holds that rule and the loading flag;
the renderer passes it each event and applies the answer, and
`tests/native/MpvPlaybackStartTests.swift` replays an open through it. It also starts each load
with an empty cache: the replaced file's `demuxer-cache-duration` drew a
buffered stretch on the scrubber over the new stream's open. Nothing in mpv's
restart waits for the player to be unpaused, so a paused load (a SyncPlay late
join) ends its loading there too, as a paused seek does.

The Android renderer waits for that restart too (`MPV_EVENT_PLAYBACK_RESTART` in
its `MPVLayerRenderer.kt`).
