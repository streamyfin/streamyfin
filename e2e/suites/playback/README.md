# Playback suite

Plays one film in the app on an Android TV or a phone, and proves that it played. Tier 1: an emulator,
a release build and the SyncPlay suite's throwaway server.

```sh
bun run e2e:setup
adb -s emulator-5554 reverse tcp:18096 tcp:18096
python3 e2e/suites/playback/run.py --device emulator-5554 --kind tv --engine mpv --controls classic
python3 e2e/suites/playback/run.py --device emulator-5554 --kind tv --engine exoplayer --controls native --signed-in
adb -s emulator-5556 reverse tcp:18096 tcp:18096
python3 e2e/suites/playback/run.py --device emulator-5556 --kind phone
```

**A case erases the app's data before it signs in**, accounts and settings included. Run it on a device
you can lose, or pass `--signed-in`, which keeps the data of an app an earlier case signed in.

Android TV has four cases: MPV and ExoPlayer, each under the app's own controls (`classic`) and under
the native player's (`native`). A phone plays with MPV: ExoPlayer ships for Android TV only.
`--window` is the time watched, 30 s unless given. FFmpeg has to be installed, as `e2e:setup` already asks.

## What a case does

`run.py` marks the film as never played, since a TV asks whether to resume one that has a position. It
then signs in, picks the engine and the controls in Settings, whatever they were on, clears logcat, opens
the film from its library, whose order never changes, and presses Play. Once the player is up and its controls are gone, it watches the window, leaves the
player and waits for the server to close the session. A native case puts the controls back on
`classic`, even when it failed. A case that fails once the film may have started stops the app, so
nothing goes on playing, and still writes its report.

## What proves the playback

None of these is the app's own word, and each one is blind to something the others see.

| Signal | Read from | Fails when |
| --- | --- | --- |
| The position moves by at least half the window | `/Sessions` | The player is paused, or reports the same position |
| The player reports, 15 s apart at most | `LastPlaybackCheckIn` in `/Sessions` | The player is frozen or gone |
| The picture is not black | A screenshot, through ffmpeg's `blackframe` | 98 % of its pixels or more are black |
| The picture moved | Two screenshots, one at each end of the window | Fewer than 1 % of the pixels changed |
| The engine asked for ran, and no other | The lines of the players in logcat | Another engine ran, or none is recognized |
| The controls asked for are up, and not the others | The id of the player's root view | The setting was not followed |

The picture is judged over the film alone, a 16:9 band across the middle of an upright phone: the clock of the
player's controls, under it, would otherwise pass for a film that moves.

**The server moves the position by itself**, once a second, for any session that plays. A player
frozen after its first report "advances" for minutes, so the position alone proves nothing: only a
client's report changes `LastPlaybackCheckIn`.

The play method is written in the report and not asserted.

## The contract with the native players

`bench/engines.py` knows an engine by what it writes to logcat:

- MPV: `MPVLayerRenderer: MPV renderer started`, the same line under both sets of controls.
- ExoPlayer: any line of `ExoPlayerView` under the classic controls, `ExoPlayerEngine: ExoPlayer engine
  started` under the native ones.

The player's root view tells the controls: `player-view-mpv` and `player-view-exoplayer`
(`components/video-player/VideoPlayerView.tsx`), `native-player-mpv` and `native-player-exoplayer`
(`TvPlayerScreen.kt`). Rewording a line or an id is done with the bench, in the same change: the
bench's own tests read those sources and fail otherwise.

## The remote

A TV flow never taps. It says where it wants the focus, through the four flows of `suites/tv/flows`:

```yaml
- runFlow:
    file: ../../tv/flows/focus-down.yml
    env:
      TARGET: setting-videoPlayer
- pressKey: Remote Dpad Center
```

Each one presses one direction until the element `TARGET` has the focus, 30 times at most, then
asserts it. So the `testID` goes on the element that takes the focus, not on a view inside it.

Reaching the target costs about six seconds, the time Maestro waits before it believes the element
is there to stay. Where the app places the focus by itself (the bar at launch, Play on a film's page),
the flow waits for it with `extendedWaitUntil` and `focused: true` instead, which costs nothing.

In a form the focus lands on a field's frame or on the field in it, by where it comes from. `TVInput`
names both, the second with `-input` at the end, and the flow targets `tv-login-username.*`.

Reports go to `e2e/reports/<date>/`, with the two screenshots beside each one.
