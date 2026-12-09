# Audio engine vectors

Shared test vectors for the audio core of `modules/mpv-player` (`audio/AudioCore.kt` on
Android, `Audio/AudioCore.swift` on iOS). The core knows neither mpv nor the platform: it
takes commands from the app and signals from the player, calls a player port, and emits
events. Both twins replay the same files, so the rules below cannot drift apart between
the platforms.

| File | What it pins | Readers |
| --- | --- | --- |
| `core.json` | Loading, playing, pausing, buffering, the advance to the next track, the end, seeks, remote commands, interruptions, errors, stop | JUnit (`AudioCoreVectorsTest.kt`), the Swift check (`tests/native/AudioCoreTests.swift`) |
| `sleep-timer.json` | The sleep timer (played time only, its fade) and the stop at a position (the end of a chapter) | JUnit, the Swift check |

## The rules they hold

1. Playing means play was asked and the track is neither over nor failed. Loading or
   waiting for the network is never a pause: `playWhenReady` stays true.
2. The end is its own event, sent once, wherever the last position sits against the
   announced duration. After the end, play starts the track again from 0, or from where a
   seek after the end put it.
3. A seek is done only when the player says so (`seekDone`). No position from before it
   goes out after it, and several seeks in a row give one `seeked`, at the last target. A
   seek asked while the file loads is sent once it has loaded. A seek asked while a track
   hands over to the next is dropped, and the advance ends a seek still in flight: both
   belonged to the track that ended.
4. Lock screen and headset commands are carried out at once (pause, play, seek, skips),
   and told to the app through the cause of the event. Next and previous are asked of the
   app (`remoteRequest`). A play after a pause longer than `setAskPlayAfterPausedMs` is
   asked of the app too, so it can rewind first; the engine measures the pause, the core
   reads no clock.
5. The sleep timer counts played time only, through the native one second `tick`, and
   lowers the volume over its last `fadeMs`. The stop at a position pauses when playback
   crosses it, never when a seek jumps past it, and ends with its track: a load or an
   advance clears it.
6. Opening the track again (play after an end, an error or a stop) replaces the player's
   list, so the next track armed by then is sent to the player again.

## Format

```json
{ "version": 1, "tracks": [], "cases": [{ "name": "...", "input": {}, "expected": {} }] }
```

`tracks` lists the tracks the cases use, by `id`, with an optional `durationSeconds` and
`volume` (1 by default). `input.steps` runs in order. A step is either a command, `{ "call": ... }`,
or a signal from the player, `{ "signal": ... }`:

| Step | Fields |
| --- | --- |
| `call: load` | `track`, `start` (0), `play` (true), `rate` (1) |
| `call: setNext` | `track`, null clears it |
| `call: play`, `call: pause`, `call: stop` | `cause` (`app`) |
| `call: seekTo`, `call: seekBy` | `seconds`, `cause` (`app`) |
| `call: setRate`, `call: setVolume` | `rate`, `volume` |
| `call: setStopAt` | `seconds`, null clears it |
| `call: setSleepTimer` | `durationMs`, null cancels it, `fadeMs` (0) |
| `call: setAskPlayAfterPausedMs` | `ms`, null never asks |
| `call: remote` | `command` (`play`, `pause`, `toggle`, `next`, `previous`, `seek`, `skipForward`, `skipBack`), `value`, `pausedForMs` (0) |
| `call: interruption` | `began`, `shouldResume` (false) |
| `signal: fileStarted` | `track` |
| `signal: fileLoaded` | `track`, `duration` |
| `signal: position` | `seconds` |
| `signal: buffering` | `on` |
| `signal: seekDone`, `signal: idle` | none |
| `signal: endFile` | `eof`, `message` (an error when `eof` is false) |
| `signal: tick` | `ms` |

`expected.events` lists every event in order. An expected event names its `type` (`state`,
`progress`, `seeked`, `advanced`, `ended`, `remoteRequest`, `sleepTimer`, `error`) and only
the fields the case is about: a field it leaves out is not compared. The fields are
`trackId`, `state`, `playWhenReady`, `position`, `duration`, `cause` (`app`, `remote`,
`interruption`), `from`, `fromPosition`, `to`, `request`, `reason` and `message`. When
`expected.only` lists event types, the other events are left out before comparing.

`expected.port` lists every call to the player, in order, as short strings:
`"load a 0 playing"`, `"load a 42 paused"`, `"next b"`, `"next -"`, `"paused true"`,
`"seek 60"`, `"speed 1.5"`, `"volume 0.5"`, `"stop"`. A whole number prints without a
decimal point.

`expected.final` reads the core after the last step: `state`, `trackId`, `nextTrackId`,
`position`, `playWhenReady`, `sleepTimerRemainingMs`.

The state event goes out whenever the track, the state or `playWhenReady` changes, before
the event that explains it (`ended`, `error`, `sleepTimer`). A state change caused by a
player signal carries the cause `app`.
