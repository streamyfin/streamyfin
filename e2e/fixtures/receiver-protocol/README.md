# Receiver protocol vectors

Shared test vectors for the messages exchanged with the Streamyfin Cast receiver (namespace
`urn:x-cast:com.connectsdk`), a fork of the Jellyfin one that keeps its protocol. Where the two
differ, the vectors describe the Streamyfin receiver: it takes `receiverId` as its DeviceId, sends
one `connectionerror` for a failed PlaybackInfo or a server it cannot reach (the Jellyfin one adds a
NoCompatibleStream `playbackerror`, or says nothing), answers a command it does not know with an
`error`, and Identify during playback with a `playbackstart` (the Jellyfin one, a `playbackstop`).
One file per concern, one format:

```json
{ "version": 1, "cases": [{ "name": "...", "input": {}, "expected": {} }] }
```

Every implementation of the protocol replays the same files, so the TypeScript sender,
the Python bench sender and the native engines cannot drift apart:

| File | What it pins | Readers |
| --- | --- | --- |
| `play-now.json` | The message envelope (`command`, `serverAddress`, `accessToken`, `userId`, optional `receiverName` and `receiverId` (the Cast device's own id, which the receiver takes as its DeviceId; left out when the device gives none), `maxBitrate` on every message, `options`), the item slimming, the program-to-channel translation, Seek in whole seconds, and the refusal of a container | Jest (`utils/cast/receiverProtocolVectors.test.ts`) for everything; Python (`e2e/bench/tests/test_sender.py`) for the envelope, the options of a plain command and the refusal, it sends PlayNow options as given |
| `receiver-name.json` | The name handed to the receiver and the receiver's own cleanup of it, whitespace being what JavaScript's `\s` matches | Jest, Python |
| `queue-window.json` | Which part of a long queue goes into one PlayNow | Jest |
| `bus-messages.json` | How raw channel messages are parsed: a status message carries `data` as a nested object, the position under `data.PlayState.PositionTicks`; an error carries a `message`; the answer to Identify during playback is a `playbackstart` | Jest, Python |
| `media-status-custom-data.json` | The fields read off the receiver's media `customData`, the same 11 keys on every load | Jest |
| `media-position.json` | The position in the item, from the media status `currentTime` and the `customData` | Jest |
| `load-outcomes.json` | How a sequence of receiver events settles a load: `loaded`, `failed`, `timed_out`, `superseded`; a failure comes as one message. The top-level `request` is sent unless a case has its own; a container is refused whatever the receiver reports, never loaded through one of its children | Jest |
| `phases.json` | The phase the remote player shows (`none`, `loading`, `playing`, `paused`, `between`, `stopped`, `ended`), from the media status (player state and idle reason in the Cast mapping's names, whether it still carries media) and what the engine holds (a load or reload on its way, the wait for the next item after an end, a list it cast) | JUnit, Swift |
| `capabilities.json` | What our receiver says it can do: the `GetCapabilities` request, its `capabilities` answer on the bus (`version`, `protocol`, one key of `features` per function), and what a sender reads off it. An answer from a receiver that does not know the command, or no answer within `timeoutMs`, means no feature | Jest, Python; the receiver (`streamyfin/streamyfin-cast`) replays the answers it sends from its copy in `src/__tests__/fixtures/` |
| `queue-edit.json` | The queue our receiver publishes (`queue`: its `version`, the `index` of the item that plays, one `{ id }` per item) after every change and in answer to `GetQueue`; its three edits, `QueueInsertNext`, `QueueRemove` and `QueueMove`, each sent with the `baseVersion` it was computed on; and their refusal (`queueRejected`, `stale` or `range`), always followed by the queue as it is | Jest, Python; the receiver replays it from its copy in `src/__tests__/fixtures/` |
| `sleep-timer.json` | The sleep timer our receiver keeps itself: `SetSleepTimer` in its four forms (`duration` with its `seconds`, `endOfItem`, `position` with its `positionSeconds`, `off`), what the TV does with it over the steps of a case, the `sleepTimer` messages it sends (`mode`, `remainingSeconds`, `expired`), where it stops the item as Stop does, and whether the end of an item loads the next one | Jest, Python; the receiver replays it from its copy in `src/__tests__/fixtures/` |
| `playback-rate.json` | The playback speed on our receiver: `SetPlaybackRate` with its `rate`, the `playbackRate` the media status then carries, clamped to the range the receiver announces; and the `playbackRate` feature with that range (`min`, `max`), left out for a media whose speed cannot change | Jest, Python; the receiver replays it from its copy in `src/__tests__/fixtures/` |

A container is an item whose `Type` is `Playlist`, `MusicArtist` or `MusicGenre`, or any
item with `IsFolder` true. Handed one first, the receiver plays children it picks itself
and drops the other items, so no item id tells that load from the media the TV already
plays; one further down the queue goes to its PlaybackInfo as it is, and fails there. A
sender refuses a request holding a container anywhere, with an error of its own, before
anything is sent: a case that expects `{ "refused": "container" }` checks that refusal,
and that nothing reached the receiver.

In `bus-messages.json`, an object `input` is the message as the receiver builds it, and a
reader serializes it the way the wire and the native bridges deliver it; a string `input`
is a payload as received. Status messages show the keys a sender reads: the receiver puts
more of the item in `NowPlayingItem`.

In `capabilities.json`, an `input` is what the receiver sends back on the bus, and a null
`input` is no answer at all. Its `version` stands for the one the receiver reports to the
server, so the receiver replays a case under its own. A Streamyfin receiver from before
`GetCapabilities` answers it with `Unknown command: GetCapabilities`. The Jellyfin receiver
would play it as a PlayNow: the app no longer casts to it.

In `queue-edit.json`, a case gives the queue the receiver holds (as it publishes it), the
request a sender sends, and every message the receiver sends back, in order. The version counts
changes of the items, not of the index: the next item playing is published under the same
version, so an edit computed before it still applies. An edit only touches what it names, the
item that plays stays the one that plays, and every refusal is followed by the queue, for the
sender to follow it. `PlayNext` and `PlayLast` keep their meaning: both append, and both change
the version.

In `sleep-timer.json`, every case starts with the first of `items` loaded at 0, paused. A step
`play` or `pause` lets that many seconds go by, playing or not; `end` takes the item playing to its
end; `request` is another command a sender sends. The time a duration counts is time played: a
pause or the load of the next item stops the clock, and the timer goes on over the next item. A
`position` stops the item playing when it was set as its position reaches it, and ends with that
item. The receiver sends `sleepTimer` to every sender on every change, at the end with `expired`
true, and after each answer to `GetCapabilities` while a timer runs; `messages` lists those, in
order, and leaves the `capabilities` answer out. `stop` is where the receiver stops the item as
Stop does (a stop report at the position, then rest), null when it does not; `next` says whether
the end of the item loads the next one, null in a case where no item ends. `remainingSeconds` is
null for every mode but `duration`.

In `playback-rate.json`, `media` is what the TV plays when the request comes: the item, its
media source and how the receiver plays it (`playMethod`). `playbackRate` is the rate the media
status carries after the request, and `feature` the `playbackRate` entry of `features` in the
answer to `GetCapabilities`, null when the answer leaves it out. A rate outside the range is
clamped to it; a request without a positive `rate` changes nothing. The app clamps the rate it
sends to that range itself: the Jest and Python replays pin that clamp to the receiver's. The
receiver holds the rate over the next items of its queue and goes back to 1 on a command that
starts a new queue (`PlayNow`, `Shuffle`, `InstantMix`), so a sender sends `SetPlaybackRate`
after its `PlayNow`.
A media whose speed cannot change, a live stream, plays at 1 and takes the feature out of the
answer, which the receiver sends again after the load that changes it.

An `error` whose message starts with `Unknown command: ` is the receiver's answer to a
command it does not know. It never fails a load, as every receiver knows PlayNow: a
receiver older than a command answers it so while the load sent after it is on its way
(`load-outcomes.json`). Every reader of a load holds that rule, the native ones included.

The Android Cast engine replays `load-outcomes.json` and `media-position.json` through its
own timer, media channel and receiver bus (`CastEngineVectorsTest.kt`, next to
`CastEngine.kt`), so the engine settles a load and reads a position as the readers do.

The native readers replay every case of every file but `capabilities.json`,
`queue-edit.json`, `sleep-timer.json` and `playback-rate.json`, which only the senders
read: JUnit
(`modules/mpv-player/android/src/test/java/expo/modules/mpvplayer/cast/receiver/ReceiverProtocolVectorsTest.kt`,
on Kotlin's `ReceiverProtocol`) and the Swift check (`scripts/ios/test-receiver-protocol.sh`,
on `modules/mpv-player/ios/Cast/ReceiverProtocol.swift`).

Add a case here first, then make every reader pass it. A reader that cannot express a
case skips it by name and says so in its own test.
