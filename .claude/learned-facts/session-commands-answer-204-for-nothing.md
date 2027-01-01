# The Sessions API Answers 204 Whatever the Device Does, and Its Silence Has Two Meanings

**Date**: 2026-12-27
**Category**: state-and-data
**Key files**: `services/playOn/controller.ts`, `services/playOn/session.ts`, `constants/PlayOn.ts`

## Detail

Controlling another Jellyfin client goes through the server (`/Sessions/{id}/Playing`, `/Command`, `/Message`), which forwards and answers `204` without waiting for the client. Measured on Jellyfin 12.4.0 and 10.10.7:

- A client on its login page, or one that hangs, plays nothing and the answer is still `204`. Only the session showing the item as `NowPlayingItem` says a play started, and for an item the client was playing already not even that: it has to show the position or the tracks asked. A command missing from `SupportedCommands` is forwarded all the same.
- The server moves `PlayState.PositionTicks` on each second by itself while the client says it plays, so the position goes on for a client that hangs. `LastPlaybackCheckIn` stands still then, and is the only sign: 12.4 drops such a session after about a minute, 10.10 still lists it after five.
- The `SessionsStart` subscription answers with `Sessions` frames. 12.4 sends them on changes: about one a second while something plays, none while the devices are idle, hardly any while one is paused. 10.10 sends one a second to an administrator and ignores the subscription of anyone else, without an error. The two silences look alike, so a quiet socket says neither that the device plays nothing nor that frames will come.
- The frames of a user who is not an administrator list that user's own sessions only, also when the user may control others' devices. A frame without the device therefore says nothing of it; only `GET /Sessions?controllableByUserId=<me>` can say that it is gone.
- `GET /Sessions?controllableByUserId=<me>` lists every client with an open control connection, this one included. With `activeWithinSeconds` an idle client drops out of it after that time while its connection holds.
- A client that dies leaves the list at once, and one that reconnects comes back under a new session id with the same `DeviceId`.
- The server forgets the whole `PlayState` with the item: between two items `RepeatMode` reads `RepeatNone` whatever the device repeats, so what is needed after an item is kept while it plays.
- `NowPlayingQueue` is empty while 12.4 plays, so the queue is only known for a list this app sent.

## Symptom pattern

"Play on" a device reports success and nothing plays; the remote's position runs on over a frozen picture; the remote never updates for an ordinary user on 10.10, or loses another user's device after a few seconds on 12.4.
