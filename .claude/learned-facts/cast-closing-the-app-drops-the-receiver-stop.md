# Closing the Receiver App Drops the Stop It Would Report, on the Google TV Streamer

**Date**: 2026-12-15
**Category**: native-modules
**Key files**: `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/cast/target/GoogleCastTargetPort.kt`, `modules/mpv-player/ios/Cast/GoogleCastTargetPort.swift`, `components/JellyfinCastStopReporter.tsx`, `utils/cast/reportOrphanedReceiverStop.ts`

## Detail

Since its update of 2026-12-02 (mediashell 3.74, Chrome 140, "Cast Core"), the Google TV Streamer
deletes the receiver's page as soon as a sender closes the receiver app ("Immediately deleting
CastWebView" in its log), and kills its renderer 110 ms later. A page that plays gets no pagehide, no
unload and no SHUTDOWN; a `fetch` with `keepalive` passes its CORS preflight, then its POST never
leaves. No receiver code can report its stop at that close: on the bench, Streamyfin's receiver
reported none of 20 stops the phone made by closing the app. The 3rd gen Chromecast (Chrome 90)
still fires beforeunload, pagehide, SHUTDOWN and unload, and keeps the page 2 s: there the receiver
reported 20 out of 20.

What works on both TVs, with the receiver served today: stop the media first
(`remoteMediaClient.stop()`, the session kept), wait for the server to have the receiver's stop,
then close the app (`endCurrentSession(true)`, `endSessionAndStopCasting(true)`). The receiver
reports that stop from MEDIA_FINISHED (`endedReason` STOPPED), and has nothing left to report at
the close.

What to wait for is the server, not the receiver:

- the IDLE status reaches the sender 60 to 90 ms after the stop, and the receiver's request leaves
  20 to 200 ms after IDLE: closing at IDLE let 1 stop out of 5 through on the Streamer, the request
  cancelled on its way;
- the receiver's own `playbackstop` message on its channel goes out before that request, so it has
  the same flaw;
- the server lists the receiver's session without its item once it took the stop: 2.2 to 3.4 s after
  the media stop on both TVs, most of it the server ending the transcode before it answers.

## Where the app does it

The output sheet's Stop (and Continue here, which stops the receiver first) goes through
`GoogleCastTargetPort.disconnect(stopPlayback = true)`: on a session whose receiver plays, it stops
the media, reads as ending, and sends `onReceiverStopping` to JS. `JellyfinCastStopReporter` reads
the server every 200 ms (`watchReceiverStop`) and answers `reportReceiverStopped` once the session
it saw playing plays the item no more; the port then closes the app, or after
`RECEIVER_STOP_WAIT_MS` (6 s) without an answer. The report of that end looks at the server at
once (`stopWaited`), and stops the session on the receiver's behalf only if it still plays.

The SDK's own Stop (the notification, its dialog), a switch to another TV and a stop while the
session is lost still close the app outright: on the Streamer only the phone's report reaches the
server for those, after `RECEIVER_CLOSED_STOP_GRACE_MS`, which keeps the Chromecast's own report
from reaching the server twice.
