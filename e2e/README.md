# End-to-end bench

Everything under `e2e/` runs against a real Jellyfin server and real playback targets.
Unit tests prove the code in isolation; this bench proves the system: the app, the
server log, the session the server records, the receiver on the TV.

## Layout

| Path | Holds |
| --- | --- |
| `bench/` | Shared tooling: configuration, Jellyfin client, sessions observer, device inventory, Cast sender, Maestro runner, reports |
| `fixtures/` | Shared test data: receiver protocol vectors (replayed by Jest and the Python sender, later by JUnit and XCTest), media cases for the playback matrix |
| `suites/<name>/` | One folder per feature under test (`syncplay`, `cast`, `login`, `playback`; `tv` holds the flows the others share on a TV), each with its own README |
| `reports/` | Local run output, ignored by git |

## Tiers

- **Tier 0, unit.** Jest (`bun run test:unit`, which includes the shared protocol
  vectors), the bench's own tests (`bun run e2e:bench:test`, that is
  `python3 -m unittest discover -s e2e -t e2e`), and the native module tests
  (`./gradlew :<module>:testDebugUnitTest` in a prebuilt `android/`, for each module with
  tests under `android/src/test`; in CI, `.github/workflows/native-tests.yml` on changes
  under `modules/`).
- **Tier 1, simulators and emulators.** Maestro flows against a build that embeds the JS
  bundle, which on Android is the release APK: `bun run build:android:local` only assembles
  it, so install it with
  `adb install -r android/app/build/outputs/apk/release/app-release.apk`. A debug build is an
  Expo dev client waiting for Metro. Then run `bun run e2e:smoke`, or
  `python3 e2e/bench/maestro.py --flow <flow> --device <id>`. Without `--device`, a flow runs on
  the one emulator or simulator running and never on a phone: the smoke flow clears the app's
  data. In CI every night on `develop`, on pull requests into `develop` labeled `e2e`, and on demand
  (`.github/workflows/e2e-tier1-android.yml`), one job on a phone and one on an Android TV, which
  both play `e2e/suites/tier1-android.sh`. The phone: the smoke flow, the output sheet on the fake
  receivers, signed in to a throwaway server (`e2e/suites/cast/README.md`), the login through the
  server's web page (`e2e/suites/login/README.md`), then a film. The TV: the smoke flow, then a film
  on both engines, under both sets of controls (`e2e/suites/playback/README.md`). For local browsing flows, seed the optional throwaway catalog
  with `bun run e2e:seed` after the SyncPlay server setup (see `suites/syncplay/README.md`), pass
  `--syncplay` to the bench to hand the flow its sign-in, and remove it with `bun run e2e:down`.
  On iOS under Xcode 27.2, Maestro 2.8.0's driver takes over 30 minutes to come up: the runner
  plays six internal tests before the one that serves Maestro, and each waits 300 s for the
  crash reporter, past the startup timeout. Start the runner yourself, from the driver packed in
  `~/.maestro/lib/maestro-ios-driver.jar` under `driver-iPhoneSimulator/` (the two apps are
  zipped there) with `SwipeRouteHandlerV2ClassificationTests` added to the `SkipTestIdentifiers`
  of its `.xctestrun`:
  `TEST_RUNNER_PORT=22087 xcodebuild test-without-building -xctestrun <file> -destination id=<udid>`.
  Then run Maestro itself, as the bench runner does not pass the port:
  `USE_XCODE_TEST_RUNNER=1 maestro --device <udid> test --driver-host-port 22087 <flow>`.
- **Tier 2, real devices.** Driven from a developer machine against the test server:
  Chromecast, Google TV, Apple TV, phones and tablets. The Python sender talks to the
  Streamyfin receiver directly, so the receiver and the server can be tested without the
  app, and the sessions observer reads what the server recorded.

## Playback

`python3 e2e/suites/playback/run.py` plays a film on an Android TV or a phone, on the engine and under the controls
asked for, and proves that it played (`e2e/suites/playback/README.md`). The trap to know: Jellyfin
moves the position of a playing session by itself, once a second, so a position that advances proves
nothing. The bench also wants the player's own reports, a picture that moves and the engine's line in
logcat.

## Maestro flows

Flows under `e2e/suites/*/flows/` must select UI elements by `id:` (mapped to a `testID` prop in
`app/` or `components/`) or by an unambiguous visible label. Add a `testID` to the component
instead of using percentage-based or coordinate `point:` taps: coordinate taps break silently
across screen sizes, safe areas, and layout changes. Reserve `point:` taps only for native OS or
third-party SDK surfaces whose views cannot receive a `testID`.

On Android TV a flow uses the remote alone: no `tapOn`, no `point:`. It moves the focus with the flows
of `e2e/suites/tv/flows`, which press a direction until the element named has the focus, then presses
`Remote Dpad Center`. Set the `testID` on the element that takes the focus.

Do not rename or remove a `testID` used by a flow without updating that flow in the same change.

## Fake Cast receivers

Tier 1 has no Chromecast, so a build can ask for two fake receivers in place of the Cast SDK's:
"Bench TV" and "Bench Speaker". They list on discovery, connect 600 ms after a request and end
300 ms after a disconnection (`RemoteTargetConstants`), and a switch ends one session before
the next starts. The target the module publishes (`getRemoteTarget`, `connectToDevice`,
`onRemoteTargetChanged`) and the output sheet, which reads it, go through them, and a connected
one drives a fake TV (`FakeRemoteEngine`) in place of the Cast engine. The Cast SDK has no
session for a fake receiver and sees no media: the sheet's end action reads Disconnect and
offers no Remote, and Play does not reach the fake TV, since the remote player's play waits
for the Cast session of the TV and says "The connection failed" without one. The remote player
on the fake TV is proven by the unit tests (`openRemotePlayer.test.ts`, `FakeRemoteEngineTest`
and its Swift twin), not by a flow (`.claude/learned-facts/fake-cast-receivers-have-no-sdk-media.md`).

- **Android**: `./gradlew … -PstreamyfinFakeCastDevices=true`, or the variable as a prefix of
  one command, for example
  `ORG_GRADLE_PROJECT_streamyfinFakeCastDevices=true bun run build:android:local`. It sets
  `BuildConfig.FAKE_CAST_DEVICES` in the mpv-player module, in every variant. Do not export it.
- **iOS**: `STREAMYFIN_FAKE_CAST_DEVICES=1 pod install --project-directory=ios` from the
  repository root (the Podfile is the one `expo prebuild` writes in `ios/`), and the same prefix
  on `expo run:ios`, which may install the pods again, adds `FAKE_CAST_DEVICES` to the module's
  Swift conditions. Run `pod install --project-directory=ios` again without it before any other
  build.

A store profile refuses both: with `EAS_BUILD_PROFILE` starting with `production`, Gradle and
the podspec stop the build. On iOS the define stays in the Pods configuration until the next
`pod install`, so a tier 1 install also stops any archive, whatever its profile, on the build
phase `Refuse fake Cast receivers in an archive`: tier 1 runs on simulators, which never archive. A build that has them logs
`Fake Cast receivers in place of the Cast SDK's: this is a tier 1 build` when the module
starts. In a debug build, the remote target probe (`e2e/suites/cast/README.md`) shows which
receivers it has: `--es device "'Bench TV'"` connects in a fake build, and ends with
`failed: no device named "Bench TV"` in any other.

## Audio engine probe

Debug builds carry a probe for the audio engine of the native module (`modules/mpv-player`, the
`StreamyfinAudio` module), so what mpv does between two tracks is read from the device log rather
than inferred. It needs no sign-in in the app: it takes two stream URLs and one header, runs a
fixed script on an engine of its own, and logs what the engine did. Nothing it logs carries a URL
or a header.

The script: track 1 loads paused, then plays from 20 s before its end with track 2 set as next;
after the advance, `pause` (5 s), `play` (8 s), `seek-30` (12 s), `seek-end-5s` (16 s); after the
end, `play-after-end` (2 s, from the start), then `stop` once `playSeconds` have played (6 s
unless given), and `done`. The whole run plays at `rate` (1 unless given), which the first
load of a fresh engine sets: at 1.5, the positions move 1.5 s per second from the first line.
Give a track 2 of a minute or more: the script seeks it to 30 s twelve seconds after the advance,
and a shorter track ends before its steps run, logging `done` with seeks left unplayed.

The URLs are the server's static streams, `<server>/Audio/<item id>/stream?static=true`, and the
header carries a token of a bench account (`X-Emby-Token: <token>`). Sign that account out after
the run: the token is what the probe streams with.

**Android.** Bring the app to the foreground first: from the background, Android refuses the
engine its playback service and the audio focus, and the probe pauses at once
(`Audio focus refused — pausing`). Then clear the log, arm the probe, read the log:

```sh
adb shell monkey -p com.fredrikburmester.streamyfin -c android.intent.category.LAUNCHER 1
```


```sh
adb logcat -c
adb shell am broadcast -n com.fredrikburmester.streamyfin/expo.modules.mpvplayer.audio.AudioEngineProbeReceiver -a expo.modules.mpvplayer.AUDIO_ENGINE_PROBE --es url1 "'<url 1>'" --es url2 "'<url 2>'" --es header "'X-Emby-Token: <token>'"
adb logcat -v time -s AudioEngineProbe:I AudioEngine:I
```

Each option goes at the end of the broadcast: `--es playSeconds 600`, `--es rate 1.5`,
`--es mpvLog on`. The broadcast needs the `DUMP` permission, which `adb shell` has. By default the probe leaves
mpv's log as the app has it (none reaches logcat) and logs `aoReinit=unknown`; that is the run to
read logcat for headers, and `adb logcat -d | grep -c http-header-fields` must give 0.
`mpvLog on` raises mpv's log to info to see an audio output reopen (`aoReinit=yes|no`); libmpv
then prints mpv's info lines to logcat, the stream URL among them (never a header), so use it
against a test server only. One run at a time: a broadcast
during a run logs `already running`, and a run that stalls keeps the probe until
`adb shell am force-stop com.fredrikburmester.streamyfin`.

**iOS.** Pass the URLs and the header as launch arguments, on a simulator with
`xcrun simctl launch --console-pty --terminate-running-process <simulator> com.fredrikburmester.streamyfin
-AudioEngineProbe YES -AudioEngineProbeUrl1 '<url 1>' -AudioEngineProbeUrl2 '<url 2>'
-AudioEngineProbeHeader 'X-Emby-Token: <token>'`, and read the `[AudioEngineProbe]` lines on the
console. The URLs stay in quotes: a `?` or a `&` in them is the shell's otherwise. Each option goes
at the end: `-AudioEngineProbePlaySeconds 600`, `-AudioEngineProbeRate 1.5`. The module, and the probe with it, starts with the
app's JavaScript, so a debug build needs Metro running: without it the development client
stays on its server list and nothing is logged. tvOS builds have no probe: the engine is not
exposed there.

The log then reads:

- `armed, playSeconds=<s> rate=<rate>`, then `state loading 0.0` and `state paused 0.0` for track 1, and
  `step start-20s`.
- `state playing <s>` every second while it plays, `seeked <s> cause=app` after each seek.
- `advanced gapMs=<n> aoReinit=<yes|no>` once track 2 plays: the wall time between the last
  position of track 1 and the first of track 2, less the audio both say was played. Under 100 ms
  with `aoReinit=no` is a gapless advance (Android says `unknown` without `mpvLog on`); `aoReinit=yes` means mpv reopened the audio output
  between the tracks (its `AO:` line is logged as `mpv[<module>] AO: …`).
- One `ended <s>` at the end of track 2, then `state playing` from 0 after `play-after-end`.
- `cpu <percent>` every 10 s: the process's CPU time over that wall time.
- `done` after the stop.

## Configuration

The bench reads one private JSON file, never committed:

```sh
cp e2e/bench/config.example.json e2e/bench/config.local.json
# or point E2E_BENCH_CONFIG at the file
```

`E2E_BENCH_CONFIG` may point outside the checkout, or at any `e2e/bench/<name>.local.json`,
which git ignores: the bench refuses a file of the checkout that the next `git add` would
commit.

It holds the test server addresses, one account per profile (the `syncplay-host` and
`syncplay-guest` profiles are what the SyncPlay suite signs in with), and the cast targets
by address. `redact` lists the hosts that reports must mask. Keep real passwords only in
that file. Never paste its content into an issue, a pull request or a report.

## Python dependencies

The bench needs Python 3.11 or later, which PyChromecast 14 requires. Only the Cast sender
and the device inventory need a package outside the standard library:

```sh
python3 -m venv e2e/.venv
e2e/.venv/bin/pip install -r e2e/requirements.txt
```

## Tools

```sh
e2e/.venv/bin/python e2e/bench/devices.py                     # what can be driven right now
python3 e2e/bench/sessions.py --server beta13 --device "Living room" --expect-paused false
e2e/.venv/bin/python e2e/bench/sender.py --server beta13 --target "Living room" play-now --item V01 --watch 20
e2e/.venv/bin/python e2e/suites/cast/matrix.py --server beta13 --target "Living room" --cases V01,V03 --keep projet-0
```

Each bench client signs in with its own device id and signs out when it is done, so runs
never log each other out and leave no device behind on the server. The one exception is the
token the sender hands a receiver: the receiver keeps using it for its progress reports and
its stream, so it is kept in `e2e/bench/receiver-tokens.local.json` (ignored by git and Biome)
per server, profile and target with the receiver app it was handed to, reused by the next
command to that receiver, and revoked by `stop`, by a later run that finds the receiver idle,
or once that app no longer runs on the device. Idle means the receiver answered so: a
status request left unanswered keeps the token, and a `stop` the receiver does not obey within
10 s exits with 1. A token whose sign-out fails waits in the same file, as an orphan, for the
next run to retry it. One run at a time drives a receiver: a second one, the matrix
included, exits with 2 instead of handing it a token of its own. The bitrate cap of the
session is kept with the token: `play-now` sets it, uncapped without `--max-bitrate`, and every
later command states it again, since the receiver applies the cap of each message to the loads
after it. A later command given `--max-bitrate` changes it for the rest of the session. A
session whose cap is unknown, one the bench did not start or one kept with no cap on record,
needs `--max-bitrate` on every command but `stop` and `status`. Only `play-now` starts the
receiver; the other actions leave whatever the TV shows alone. Both tools drive the Streamyfin
stable receiver (`RECEIVER_APP_ID` in `bench/sender.py`) unless `--app-id` names another Cast
receiver app, eight hexadecimal digits given before the sender's action: a receiver build under
test, on a device registered for it.

## Where results go

Each run writes a JSON file and a redacted Markdown file under `e2e/reports/<date>/`, named
after the tool, the time to the second and a short suffix, so two runs never share a file. A
run worth keeping as evidence is copied to the `keep_dir` of the configuration with
`--keep <subject>`, under a name that starts with its date; the Markdown copy is the one that
can be quoted in an issue. The sessions observer only puts in it the sessions of the bench's
own accounts, or of the devices named with `--device`, never the other users of the server.
