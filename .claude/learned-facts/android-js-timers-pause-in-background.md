# Android Pauses JS Timers While the App Is in the Background

**Date**: 2026-09-16
**Category**: platform
**Key files**: `utils/cast/reportOrphanedReceiverStop.ts`, `node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/core/JavaTimerManager.kt`

## Detail

On Android, `setTimeout` / `setInterval` with a delay above zero do not fire
while the host activity is paused. `JavaTimerManager.onHostPause` drops the
Choreographer frame callback that drives them, and they only run again once
the app is resumed. A zero-delay timeout is the exception: `createTimer` calls
it straight away, which is why `fetch` (whose polyfill resolves through
`setTimeout(fn, 0)`) and native events keep working in the background.

"Background" includes more than the home screen: a native activity opened on
top of ours pauses it too. The Cast SDK's expanded controls did, until the
app's remote player, a view inside `MainActivity`, replaced them; a system
dialog still does.

So work triggered by a native event that may arrive while the app is paused
(a Cast session ending from the notification, a cast stopped just before the
user leaves) must not await a delayed timer.
The cast stop report did, and sat frozen until the app was reopened.

One exception is taken knowingly (15/12/2026): the stop report of a closed
receiver waits `RECEIVER_CLOSED_STOP_GRACE_MS` before it looks, because
Streamyfin's receiver on the Chromecast reports its own stop a few seconds
after the app closes it, and a look before that stopped the session twice. On
the Google TV Streamer that receiver reports nothing as its app closes, so a
stop from the notification reaches the server once the app is back.

The output sheet's Stop keeps clear of both: it stops the media first and closes
the receiver app on a native timer (`RECEIVER_STOP_WAIT_MS`, main looper), which
runs while the app is away, and the report of that end skips the grace
(`stopWaited`). Its JS watch of the server does use timers: frozen in the
background, it only shortens the native wait while the app is on screen.

## Symptom pattern

Something works when tested with the app on screen and "gets stuck" when the
user leaves the app right after triggering it, then completes by itself as
soon as the app is opened again.
