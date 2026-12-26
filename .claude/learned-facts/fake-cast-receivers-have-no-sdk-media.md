# The fake Cast receivers have a fake TV, but no session nor media for the Cast SDK

**Date**: 2026-11-19, corrected 2026-12-09
**Category**: testing
**Key files**: `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/nativeplayer/remote/FakeRemoteEngine.kt`, `modules/mpv-player/ios/NativePlayer/Remote/FakeRemoteEngine.swift`, `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/cast/CastModule.kt`, `utils/remotePlayer/playOnRemote.ts`

## Detail

In a tier 1 build (`e2e/README.md`, "Fake Cast receivers") a connected fake receiver drives a
`FakeRemoteEngine` in place of the Cast engine. The fake TV plays, pauses and seeks, but only the
`RemotePlayback` holder hears it: the Cast SDK has no session for a fake receiver
(`getCurrentSession` reads the SDK's), so it has no media status either. Everything that reads them
is missing on the fake receivers:

- Play with the fake TV connected: `playOnRemote` waits for the Cast session of the TV
  (`castSessionFor`, `CAST_CONNECTED_SESSION_WAIT_MS`) and, with none, opens nothing and says
  "The connection failed". So no flow plays on a fake TV;
- the output sheet's Remote row and its Stop playback (`receiverPlaying`, `CastModule.kt`): the sheet
  offers Disconnect only;
- the SDK's media notification, which asks for the remote player through `RemotePlayerRequests`.

`openRemotePlayer` itself reads the holder and works on the fake TV, which the unit tests prove
(`openRemotePlayer.test.ts`, `FakeRemoteEngineTest` and `tests/native/FakeRemoteEngineTests.swift`),
with the fake TV's own clock: each item lasts `FAKE_REMOTE_ITEM_SEC` (120 s) from the position the
load asks for, and the load fails only for an item whose id is exactly `fake-fail`
(`FAKE_REMOTE_FAIL_ID`).

What the fake receivers still prove in a flow is the target: discovery, connection, the sheet's
connected panel and Disconnect (`e2e/suites/cast/flows/output-sheet-fake-receivers.yml`).

## Symptom pattern

On a tier 1 build, Play with "Bench TV" connected waits up to two seconds and shows "The connection
failed", with nothing opened. Or a flow waits for "Remote" in the output sheet while a fake TV is
connected, and the sheet shows only Disconnect.
